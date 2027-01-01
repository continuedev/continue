import { callText, sameCall } from "core/tools/permissions/repeatGuard.js";
import { callKey } from "core/util/stuckSignals.js";

import { TASK_LIST_TOOL_NAME } from "../tools/taskList.js";

/**
 * Repeated tool calls in the current turn. Nothing in the stream loop used to
 * stop a model that issued the same call with the same arguments again and
 * again: GPT-OSS sent 24 and 67 identical TaskList calls, Nova Pro 107 in one
 * turn, Qwen3 Coder Next 42 rounds of the same two failing Reads, and Qwen3
 * 32B re-sent a call whose arguments failed validation 317 times
 * (research-bedrock-families.md item 3, research-qwen-harness.md). Only the
 * wall clock and the bill ended them.
 *
 * Two counts, both per turn and both with the refusal cap's shape
 * (refusalCap.ts): a call identical to the ones before it (same tool, same
 * arguments as canonical JSON) is refused without running from the third
 * repeat, and the turn ends at the sixth. A search whose query, pattern or
 * path was rewritten a little counts as that same call, matching core's
 * rewrite guard: empty results name the query, so a small rewrite would
 * otherwise look like a new call and run again. A round of calls that fail
 * argument validation counts the same way, whatever the arguments, because a
 * model whose tool input arrives truncated sends a different broken call each
 * time.
 * A different call resets the run of identical ones; a round with a valid call
 * resets the run of invalid ones. A file edit that failed is refused from its
 * second identical call, until a call that may change a file runs
 * (`failedEdit` below).
 */
export const REPEAT_GUARD = { refuseAt: 3, endTurnAt: 6 } as const;

interface CallLike {
  name: string;
  arguments: Record<string, unknown> | undefined;
}

interface Repeat {
  /** Identical calls in a row, counting this one. */
  count: number;
  /** Every earlier identical call errored (or was not run). */
  errored: boolean;
  tool: string;
  text: string;
}

/** The calls of the round before this one, by key. */
let previousRound = new Map<string, Repeat>();
/** The calls of the current round, by key. */
let currentRound = new Map<string, Repeat>();
/** Rounds in a row with a call that failed argument validation. */
let invalidRoundsInARow = 0;

/**
 * A file edit that failed, until something that may change a file runs. An
 * edit meets the same file text until then, so the identical edit fails the
 * same way: it is refused from the second time, not the third (25 of 394
 * failed edits in the owner's sessions were followed by the identical call).
 */
let failedEdit: { key: string; count: number } | undefined;

/** The CLI's file-writing tools. */
const FILE_EDIT_TOOLS = new Set(["Edit", "MultiEdit", "Write"]);

/** Tools that change no file: a call to one between two edits changes nothing. */
const READ_ONLY_TOOLS = new Set([
  "Read",
  "List",
  "Search",
  "Fetch",
  "Diff",
  "CheckBackgroundJob",
  "AskQuestion",
  "Skills",
  TASK_LIST_TOOL_NAME,
]);

/**
 * A failure that the calls in between can cure: "read the file first" is
 * cured by the Read that follows it, so the same edit after it is no repeat.
 */
const CURED_BY_A_READ =
  /You must use the \S+ tool to read .* before editing it/;

export function resetRepeatGuard(): void {
  previousRound = new Map();
  currentRound = new Map();
  invalidRoundsInARow = 0;
  failedEdit = undefined;
}

/**
 * Starts a round (the tool calls of one model response). Only calls that
 * were also in the round before count on, so a call that comes back after
 * other work is a fresh call.
 */
export function startRepeatRound(): void {
  previousRound = currentRound;
  currentRound = new Map();
}

export interface RepeatVerdict {
  /** The tool result to return instead of running the call. */
  refusal?: string;
  /** The turn ends after this round. */
  endTurn: boolean;
}

function repeatKey(call: CallLike): string {
  return callKey({ tool: call.name, args: call.arguments });
}

function storedCall(
  call: CallLike,
  repeat: Omit<Repeat, "tool" | "text">,
): Repeat {
  return {
    ...repeat,
    tool: call.name,
    text: callText(call.name, call.arguments),
  };
}

/**
 * The earlier call this one continues: the same canonical arguments, or a
 * search rewritten a little (core's sameCall). Looks at this round and the
 * one before it, and keeps the highest count among matches.
 */
function earlierRepeat(call: CallLike): Repeat | undefined {
  const key = repeatKey(call);
  const exact = currentRound.get(key) ?? previousRound.get(key);
  if (exact) return exact;
  const text = callText(call.name, call.arguments);
  let best: Repeat | undefined;
  for (const stored of [...currentRound.values(), ...previousRound.values()]) {
    if (
      sameCall(call.name, stored.text, text, stored.tool) &&
      (!best || stored.count > best.count)
    ) {
      best = stored;
    }
  }
  return best;
}

/**
 * Counts a call and says whether to refuse it. Call it for every call of a
 * round, in order, before anything runs.
 */
export function checkRepeatedCall(call: CallLike): RepeatVerdict {
  const key = repeatKey(call);
  if (failedEdit && FILE_EDIT_TOOLS.has(call.name) && failedEdit.key === key) {
    failedEdit = { key, count: failedEdit.count + 1 };
    currentRound.set(
      key,
      storedCall(call, { count: failedEdit.count, errored: true }),
    );
    return {
      refusal: repeatedEditRefusal(call.name, failedEdit.count),
      endTurn: failedEdit.count >= REPEAT_GUARD.endTurnAt,
    };
  }
  // A call that may have changed a file: the next edit meets new text
  if (failedEdit && failedEdit.key !== key && !READ_ONLY_TOOLS.has(call.name)) {
    failedEdit = undefined;
  }
  const earlier = earlierRepeat(call);
  const repeat = storedCall(call, {
    count: (earlier?.count ?? 0) + 1,
    errored: earlier?.errored ?? true,
  });
  currentRound.set(key, repeat);
  if (repeat.count < REPEAT_GUARD.refuseAt) {
    return { endTurn: false };
  }
  return {
    refusal: repeatedCallRefusal(call.name, repeat),
    endTurn: repeat.count >= REPEAT_GUARD.endTurnAt,
  };
}

/**
 * Records how a call of the current round went, so the refusal can say
 * whether the identical calls before it failed or succeeded.
 */
export function recordRepeatOutcome(
  call: CallLike,
  errored: boolean,
  result?: string,
): void {
  const key = repeatKey(call);
  const repeat = currentRound.get(key);
  if (repeat && !errored) {
    repeat.errored = false;
  }
  if (!FILE_EDIT_TOOLS.has(call.name)) return;
  if (!errored || (result !== undefined && CURED_BY_A_READ.test(result))) {
    failedEdit = undefined;
  } else if (failedEdit?.key !== key) {
    failedEdit = { key, count: 1 };
  }
}

/**
 * What the model reads in place of a run when it sends the file edit that
 * just failed, unchanged. It does not tell the model to send a rewrite.
 */
export function repeatedEditRefusal(toolName: string, count: number): string {
  const stop =
    "Do not send this call again, or a small rewrite of it. Tell the person which change you were trying to make and that the edit does not apply, if the work cannot continue.";
  if (count >= 3) {
    return `${toolName} was not run: this is the ${ordinal(count)} identical ${toolName} call in a row, and the ones before it failed the same way (the error is above). Stop sending it. ${stop}`;
  }
  return `${toolName} was not run: it is identical to the ${toolName} call just before it, which failed, and no file has changed since, so it would fail the same way. The error is above. ${stop}`;
}

/**
 * Records whether the round had a call that failed argument validation (a
 * missing required parameter, an unknown tool). Returns the verdict for the
 * round: a note to append to each such error from the third round in a row,
 * and whether the turn ends.
 */
export function recordInvalidCalls(anyInvalid: boolean): RepeatVerdict {
  if (!anyInvalid) {
    invalidRoundsInARow = 0;
    return { endTurn: false };
  }
  invalidRoundsInARow += 1;
  if (invalidRoundsInARow < REPEAT_GUARD.refuseAt) {
    return { endTurn: false };
  }
  return {
    refusal: `This is the ${ordinal(invalidRoundsInARow)} round in a row of tool calls with invalid arguments. The error is above. Do not send this call again, or a small rewrite of it. Tell the person if the work cannot continue.`,
    endTurn: invalidRoundsInARow >= REPEAT_GUARD.endTurnAt,
  };
}

function ordinal(n: number): string {
  const suffix =
    n % 100 >= 11 && n % 100 <= 13
      ? "th"
      : (({ 1: "st", 2: "nd", 3: "rd" } as Record<number, string>)[n % 10] ??
        "th");
  return `${n}${suffix}`;
}

/** What the model sees in place of a result when a call is refused for repeating. */
export function repeatedCallRefusal(toolName: string, repeat: Repeat): string {
  const earlier = repeat.count - 1;
  if (toolName === TASK_LIST_TOOL_NAME) {
    return `${toolName} was not run: the task list is already as you sent it, and it is sent to you with every request. Do not resend it unchanged. Call ${toolName} only to change an item's status or wording; otherwise go on with the work.`;
  }
  if (repeat.errored) {
    return `${toolName} was not run: this call already failed ${earlier} ${earlier === 1 ? "time" : "times"} with the same arguments, and the error is above. Do not send this call again, or a small rewrite of it. Tell the person what is in the way if the work cannot continue.`;
  }
  return `${toolName} was not run: it is identical to the last ${earlier} ${earlier === 1 ? "call" : "calls"}, whose result is above. Use that result. Do not send this call again, or a small rewrite of it. Tell the person what is in the way if the work cannot continue.`;
}
