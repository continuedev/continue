import type { ModelDescription, PromptProgress, ToolCallState } from "core";
import { formatNoData, outputStatus } from "core/llm/outputRate";
import { STALL_MS } from "core/llm/requestTiming";
import { describeSilence } from "core/llm/streamDeadline";
import {
  maskArgsForDisplay,
  maskCommandForDisplay,
} from "core/tools/permissions/displayMask";
import type {
  ChatHistoryItemWithMessageId,
  RetryNoticeState,
  StreamActivityState,
} from "../redux/slices/sessionSlice";
import type { RootState } from "../redux/store";
import { formatPromptProgress, RECOVERY_HOLD_TEXT } from "./promptProgress";
import { readArgumentArrival } from "./toolCallArguments";
import {
  ACTION_TEXT,
  actionKind,
  actionLabel,
  formatElapsed,
  SHOW_SECONDS_AFTER_MS,
} from "core/tools/actionText";

export { formatElapsed, SHOW_SECONDS_AFTER_MS };

/**
 * The activity line above the input while the agent works: which phase the
 * turn is in, derived from what the stream has delivered to redux and a
 * clock. Every number on it is measured (a count of what arrived, or this
 * client's clock); a phase with nothing measured says only its name. The one
 * number that can be an estimate is the output rate, and then it says
 * "about" (core/llm/outputRate.ts): tokens per second over the last three
 * seconds, from the provider's running count when it streams one, else from
 * the characters that arrived. It falls and goes when the stream is quiet,
 * and a silence past the threshold below is said in its place.
 *
 * The thresholds:
 *
 * - Seconds show from 3 s on (SHOW_SECONDS_AFTER_MS): a quick reply would
 *   otherwise flash "0 s, 1 s, 2 s".
 * - Silence becomes a hint after core's STALL_MS (15 s), the point where the
 *   request's own timing record (core/llm/requestTiming.ts) marks a stall. A
 *   streaming model sends something several times a second, so 15 s without
 *   a byte is far outside its normal pace, and the hint comes well before the
 *   stream deadline ends the turn (2 minutes, 5 on a local server). It is a
 *   hint, not an error: a provider that sends a tool call only when it is
 *   complete (Ollama, Gemini) is silent for as long as the call takes.
 */
export const SILENCE_HINT_MS = STALL_MS;
/** A held reply looks like any short pause until then (as before). */
export const HOLD_SECONDS_AFTER_MS = 10_000;

export type ActivityPhase =
  | "preparing"
  | "generating"
  | "waiting"
  | "retrying"
  | "reading"
  | "held"
  | "thinking"
  | "writing"
  | "tool-call"
  | "checking"
  | "running"
  | "compacting";

/** What the activity line reads from the session; see selectActivityInput. */
export interface ActivityInput {
  /** The request's clock; absent for a stream that did not set one */
  stream?: StreamActivityState;
  promptProgress?: PromptProgress;
  recoveryHold?: boolean;
  /** Core waits before trying the request again (core/llm/retryNotice.ts) */
  retryNotice?: RetryNoticeState;
  compacting?: boolean;
  /** The request is not sent yet (SessionState.preparing) */
  preparing?: boolean;
  /** The item the stream is writing into (the last one) */
  last?: ChatHistoryItemWithMessageId;
  /** Calls of the current turn that are running */
  running: ToolCallState[];
  /** Calls of the current turn that are written and wait to be checked or run */
  generated: number;
  /** Calls of the current turn that have finished */
  done: number;
}

export interface ToolCallProgress {
  name: string;
  /** The file, directory or command's first line, once its value is whole */
  target?: string;
  /** Lines of the growing content (file text, edit, command), when it has any */
  lines?: number;
  /** Characters of the growing content, or of the raw arguments */
  chars: number;
  /** The arguments are a whole JSON value */
  complete: boolean;
}

export interface StreamActivity {
  phase: ActivityPhase;
  /** The line, measured numbers included */
  text: string;
  /** Silence: a short hint shown after the line, and its explanation */
  hint?: string;
  hintDetail?: string;
  /**
   * The phase in words without numbers, for a screen reader: it changes only
   * when the phase does. Empty when another announcer already says it.
   */
  announcement: string;
}

/**
 * Providers whose stream adapter in core hands over a native tool call only
 * once it is whole: Ollama's chat API (core/llm/llms/Ollama.ts) and Gemini's
 * `functionCall` parts (Gemini.ts, and VertexAI.ts for Gemini models). Every
 * other path streams the arguments as deltas.
 */
export function toolCallsArriveWhole(
  model: Pick<ModelDescription, "provider" | "model"> | null | undefined,
): boolean {
  const provider = model?.provider?.toLowerCase() ?? "";
  if (provider === "ollama" || provider === "gemini") return true;
  return provider === "vertexai" && /gemini/i.test(model?.model ?? "");
}

/** "900", "1.2k", "34k", "1.2M": a count read at a glance. */
export function formatCount(n: number): string {
  if (n < 1000) return `${n}`;
  if (n < 10_000) return `${(n / 1000).toFixed(1).replace(/\.0$/, "")}k`;
  if (n < 1_000_000) return `${Math.round(n / 1000)}k`;
  return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
}

/** A wait in seconds as the tool takes it: "60 s", "5 min". */
export function formatWait(seconds: number): string {
  return seconds < 120
    ? `${Math.round(seconds)} s`
    : formatElapsed(seconds * 1000);
}

function plural(n: number, one: string, many: string): string {
  return `${formatCount(n)} ${n === 1 ? one : many}`;
}

const TARGET_KEYS = [
  "filepath",
  "filePath",
  "path",
  "dirPath",
  "dirpath",
  "command",
  "url",
  "query",
  "pattern",
];

/** The argument that grows while a call streams, per built-in tool. */
function contentOf(name: string, args: Record<string, unknown>): string {
  const str = (v: unknown) => (typeof v === "string" ? v : "");
  switch (name) {
    case "create_new_file": {
      const c = args.contents;
      if (typeof c === "string") return c;
      return c && typeof c === "object" ? JSON.stringify(c, null, 2) : "";
    }
    case "edit_existing_file":
      return str(args.changes);
    case "single_find_and_replace":
      return str(args.new_string);
    case "multi_edit":
      return Array.isArray(args.edits)
        ? args.edits
            .map((e) => str((e as Record<string, unknown> | null)?.new_string))
            .join("\n")
        : "";
    case "run_terminal_command":
      return str(args.command);
    default:
      return "";
  }
}

function countLines(text: string): number {
  let n = 1;
  for (let i = text.indexOf("\n"); i !== -1; i = text.indexOf("\n", i + 1)) {
    n++;
  }
  return n;
}

/**
 * What is known of a call while its arguments stream: its name, its target
 * once that value has closed in the raw JSON (a path is not shown half
 * written), and the size of what has arrived. Masked as the card's title is.
 */
export function toolCallProgress(
  state: Pick<ToolCallState, "toolCall" | "parsedArgs">,
): ToolCallProgress {
  const name = state.toolCall.function?.name ?? "";
  const raw = state.toolCall.function?.arguments ?? "";
  const args: Record<string, unknown> =
    state.parsedArgs && typeof state.parsedArgs === "object"
      ? state.parsedArgs
      : {};
  // One reading of the raw text, shared with the card's Arguments view
  const { complete, arrivingKey } = readArgumentArrival(raw);

  let target: string | undefined;
  for (const key of TARGET_KEYS) {
    const value = args[key];
    if (typeof value !== "string" || !value.trim()) continue;
    // Partial JSON gives a string cut anywhere; the value is whole once its
    // closing quote has arrived
    if (key === arrivingKey) break;
    // Masked whole, then cut: a quoted secret may close on a later line
    const shown =
      key === "command"
        ? maskCommandForDisplay(value.trim())
        : maskArgsForDisplay(value.trim());
    const masked = shown.split("\n")[0];
    target = masked.length > 80 ? `${masked.slice(0, 79)}…` : masked;
    break;
  }

  const content = contentOf(name, args);
  const lines = content ? countLines(content) : undefined;
  return {
    name,
    target,
    lines: lines && lines > 1 ? lines : undefined,
    chars: content ? content.length : raw.length,
    complete,
  };
}

/** "340 lines", "12k characters": the size of what arrived. */
export function formatToolCallSize(p: ToolCallProgress): string {
  return p.lines
    ? plural(p.lines, "line", "lines")
    : plural(p.chars, "character", "characters");
}

function lastGenerating(
  item: ChatHistoryItemWithMessageId | undefined,
): { call: ToolCallState; others: number } | undefined {
  const generating = (item?.toolCallStates ?? []).filter(
    (c) => c.status === "generating",
  );
  const call = generating.at(-1);
  return call ? { call, others: generating.length - 1 } : undefined;
}

/** The label for why a request is retried, as the line starts with it. */
const RETRY_REASON_TEXT: Record<RetryNoticeState["reason"], string> = {
  "rate limited": "Rate limited",
  "server overloaded": "Server overloaded",
  "server error": "Server error",
  "connection lost": "Connection lost",
};

/**
 * Which phase the turn is in. Cheap: it reads no argument text. `now` ends a
 * retry wait on time; without it a retry notice counts until core clears it.
 */
export function activityPhase(
  input: ActivityInput,
  now?: number,
): ActivityPhase {
  const { stream, last } = input;
  if (input.compacting) return "compacting";
  if (input.running.length > 0) return "running";
  if (
    input.retryNotice &&
    (now === undefined || now < input.retryNotice.deadline)
  ) {
    return "retrying";
  }
  if (input.promptProgress) return "reading";
  if (input.recoveryHold) return "held";
  if (input.preparing) return "preparing";
  if (!stream) return "generating";
  if (stream.endedAt !== undefined) return "checking";
  if (stream.lastDataAt === undefined) return "waiting";
  if (lastGenerating(last)) return "tool-call";
  if (last?.message.role === "thinking" || last?.reasoning?.active) {
    return "thinking";
  }
  const content = last?.message.content;
  if (last?.message.role === "assistant" && content && content.length > 0) {
    return "writing";
  }
  return "waiting";
}

/**
 * How many actions run, and for how long: from the `startedAt` of the one
 * that started first, set when it began to run. Which actions they are is on
 * the actions line (currentActions.ts). A wait for a command says how long it
 * may wait, from its own argument, since the tool sends nothing until the
 * command ends or the time is up.
 */
export function runningText(
  running: ToolCallState[],
  now: number,
  phaseSince: number = now,
): string {
  const since = (c: ToolCallState) => c.startedAt ?? phaseSince;
  const oldest = running.reduce((a, b) => (since(b) < since(a) ? b : a));
  const name = oldest.toolCall.function?.name;
  const more = running.length > 1 ? ` and ${running.length - 1} more` : "";
  const elapsed = seconds(now - since(oldest));
  const wait = Number(oldest.parsedArgs?.waitSeconds);
  if (name === "read_command_output" && Number.isFinite(wait) && wait > 0) {
    return `Waiting up to ${formatWait(wait)} for the command to finish${more}${elapsed}`;
  }
  // Which actions, and what they act on, are on the actions line below
  return `${ACTION_TEXT.activity.running(running.length)}${elapsed}`;
}

/**
 * A key that changes when the phase does, or the call being written or run
 * does: the line's "since" restarts and a screen reader may hear the change.
 */
export function activityKey(input: ActivityInput, now?: number): string {
  const phase = activityPhase(input, now);
  if (phase === "tool-call") {
    return `${phase}:${lastGenerating(input.last)?.call.toolCallId ?? ""}`;
  }
  if (phase === "running") {
    return `${phase}:${input.running.map((c) => c.toolCallId).join(",")}`;
  }
  if (phase === "retrying") return `${phase}:${input.retryNotice!.attempt}`;
  return phase;
}

function seconds(ms: number | undefined): string {
  return ms !== undefined && ms >= SHOW_SECONDS_AFTER_MS
    ? `, ${formatElapsed(ms)}`
    : "";
}

function silenceHint(
  input: ActivityInput,
  phase: ActivityPhase,
  now: number,
): Pick<StreamActivity, "hint" | "hintDetail"> & { said?: string } {
  const stream = input.stream;
  if (
    !stream?.lastDataAt ||
    stream.endedAt !== undefined ||
    !["thinking", "writing", "tool-call", "waiting"].includes(phase)
  ) {
    return {};
  }
  const silent = now - stream.lastDataAt;
  if (silent < SILENCE_HINT_MS) return {};
  const quiet = formatNoData(silent);
  if (stream.toolCallsArriveWhole && phase !== "tool-call") {
    return {
      hint: `${quiet}, ${ACTION_TEXT.activity.arriveWhole}`,
      hintDetail: ACTION_TEXT.activity.arriveWholeDetail,
      said: ACTION_TEXT.activity.arriveWholeSaid,
    };
  }
  const limit = stream.silenceLimitMs
    ? ` The reply ends on its own after ${describeSilence(stream.silenceLimitMs)} without data.`
    : "";
  return {
    hint: `${quiet}, the server may be stalled`,
    hintDetail: `Nothing has arrived since then: the server may be busy or stalled.${limit}`,
    said: "No new data. The server may be busy or stalled.",
  };
}

/**
 * Written calls after the stream ended. While the check runs (toolCheck.ts)
 * the line names its step and counts from when that step began, so a report
 * of a long wait says which one. Otherwise (a call left waiting while
 * nothing checks it) the general line counts from the end of the stream.
 */
function checkingText(
  generated: number,
  stream: StreamActivityState,
  now: number,
): string {
  const step = stream.checkStep;
  if (step) {
    const calls =
      generated === 1
        ? ACTION_TEXT.activity.theAction
        : ACTION_TEXT.activity.actions(formatCount(generated));
    return `${ACTION_TEXT.activity.checkStep[step.step](calls)}${seconds(now - step.since)}`;
  }
  const since = stream.endedAt ?? now;
  return `${ACTION_TEXT.activity.checkingBeforeRun(generated)}${seconds(now - since)}`;
}

/**
 * The line for the current state. `phaseSince` is when the line first saw
 * this phase (activityKey), for phases that carry no time of their own.
 */
export function describeActivity(
  input: ActivityInput,
  now: number,
  phaseSince: number = now,
): StreamActivity {
  const phase = activityPhase(input, now);
  const { stream, last } = input;
  const inPhase = now - phaseSince;
  let text: string;
  let announcement = "";
  // The phase is one in which output streams, so a rate can be stated
  let rated = false;

  switch (phase) {
    case "compacting":
      text = `Compacting the conversation${seconds(inPhase)}`;
      announcement = "Compacting the conversation";
      break;
    case "running": {
      text = runningText(input.running, now, phaseSince);
      // The tool call's own status change is announced (useChatAnnouncements)
      break;
    }
    case "retrying": {
      // Every number is core's: the try, the most it makes, and the wait it
      // computed, counted down from when the notice arrived
      const n = input.retryNotice!;
      const label = RETRY_REASON_TEXT[n.reason] ?? "Request failed";
      const left = Math.ceil((n.deadline - now) / 1000);
      text = `${label}: retrying in ${left} s (attempt ${n.attempt} of ${n.of})`;
      announcement = `${label}, retrying (attempt ${n.attempt} of ${n.of})`;
      break;
    }
    case "reading":
      text = formatPromptProgress(input.promptProgress!);
      break;
    case "held":
      text =
        inPhase >= HOLD_SECONDS_AFTER_MS
          ? `${RECOVERY_HOLD_TEXT} (${formatElapsed(inPhase)})`
          : RECOVERY_HOLD_TEXT;
      announcement = RECOVERY_HOLD_TEXT;
      break;
    case "preparing":
      text = `Preparing the request${seconds(inPhase)}`;
      announcement = "Preparing the request";
      break;
    case "generating":
      text = "Generating";
      break;
    case "checking":
      text =
        input.generated > 0
          ? checkingText(input.generated, stream!, now)
          : input.done > 0
            ? `Sending the results to the model${seconds(inPhase)}`
            : `Finishing the reply${seconds(inPhase)}`;
      break;
    case "waiting":
      text = `Waiting for the first token${seconds(now - stream!.sentAt)}`;
      break;
    case "thinking": {
      const since =
        last?.message.role === "thinking"
          ? (last.createdAt ?? phaseSince)
          : (last?.reasoning?.startAt ?? phaseSince);
      text = `Thinking${seconds(now - since)}`;
      announcement = "Thinking";
      rated = true;
      break;
    }
    case "writing": {
      const content = last!.message.content;
      const chars =
        typeof content === "string"
          ? content.length
          : content.reduce(
              (n, part) => n + (part.type === "text" ? part.text.length : 0),
              0,
            );
      text = `Writing a reply, ${plural(chars, "character", "characters")}`;
      rated = true;
      break;
    }
    case "tool-call": {
      // Which action, its target and its size are on the actions line below
      // (currentActions.ts); this line says the phase and for how long
      const { call, others } = lastGenerating(last)!;
      const { complete } = readArgumentArrival(
        call.toolCall.function?.arguments ?? "",
      );
      text = complete
        ? ACTION_TEXT.activity.received(others + 1)
        : `${ACTION_TEXT.activity.receiving(others + 1)}${seconds(inPhase)}`;
      const kind = actionKind(call);
      announcement = complete
        ? ""
        : ACTION_TEXT.activity.announceWriting(
            actionLabel(call, kind),
            ACTION_TEXT.kind[kind].composing,
          );
      // The rate shows while an action's arguments arrive
      rated = !complete;
      break;
    }
  }

  // Said once per silence: no number in it, so it does not change each tick
  const { said, ...hint } = silenceHint(input, phase, now);
  // The output rate while the model writes; a silence takes its place
  if (!hint.hint && rated) {
    const { rate } = outputStatus(stream?.output, now, stream?.lastDataAt);
    if (rate) text += `, ${rate}`;
  }
  return { phase, text, announcement: said ?? announcement, ...hint };
}

/** The current turn's items: after the person's last message. */
export function currentTurn(
  history: ChatHistoryItemWithMessageId[],
): ChatHistoryItemWithMessageId[] {
  let i = history.length - 1;
  while (i >= 0 && history[i].message.role !== "user") i--;
  return history.slice(i + 1);
}

export function selectActivityInput(state: RootState): ActivityInput {
  const session = state.session;
  const turn = currentTurn(session.history);
  const running: ToolCallState[] = [];
  let generated = 0;
  let done = 0;
  for (const item of turn) {
    for (const call of item.toolCallStates ?? []) {
      if (call.status === "calling") running.push(call);
      else if (call.status === "generated") generated++;
      else if (call.status !== "generating") done++;
    }
  }
  return {
    stream: session.streamActivity,
    promptProgress: session.promptProgress,
    recoveryHold: session.recoveryHold,
    retryNotice: session.retryNotice,
    compacting: Object.keys(session.compactionLoading).length > 0,
    preparing: !!session.preparing,
    last: turn.at(-1),
    running,
    generated,
    done,
  };
}
