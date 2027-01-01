import type {
  StuckReport,
  StuckSignal,
  StuckSignalKind,
} from "./stuckSignals.js";

/**
 * L1 of the stuck ladder (plans/stuck-detection.md): a one-line note appended
 * to the tool result of the call that tripped a signal. It is appended to the
 * newest result only, so the system prompt and every earlier message stay as
 * they were and the prompt cache holds.
 */

/** Marks the note, so a host can take it back out before reading a history. */
export const STUCK_NOTE_MARK = "\n\n[Stuck check] ";

/**
 * Signals that never get a note here. `repeat-call` is the repeat guard,
 * which already writes on that result; `monologue` has no tool result to write on.
 */
const NO_NOTE = new Set<StuckSignalKind>(["repeat-call", "monologue"]);

const STOP =
  "Do not send that call or a small rewrite of it again. Tell the person if the work cannot continue.";

const WORDING: Record<
  Exclude<StuckSignalKind, "repeat-call" | "monologue">,
  (s: StuckSignal) => string
> = {
  "near-repeat": (s) =>
    `this is the ${ordinal(s.count)} call that differs from the others only in spacing, case, numbers or flag order. ${STOP}`,
  "repeat-error": (s) =>
    `${s.count} different calls have failed with the same error. ${STOP}`,
  "ping-pong": (s) =>
    `you have alternated between the same two calls for ${s.count} cycles. Do not send either call or a small rewrite of them again. Tell the person if the work cannot continue.`,
  "edit-revert": (s) =>
    `a file has gone back to content it already had (${s.count} ${s.count === 1 ? "time" : "times"}). Do not send that edit or a small rewrite of it again. Tell the person if the work cannot continue.`,
  "no-progress": (s) =>
    `${s.count} steps in a row have changed no file, read no new file and hit no new error. Do not send the same call or a small rewrite of it again. Tell the person if the work cannot continue.`,
  "retry-after-fail": (s) =>
    `this is the ${ordinal(s.count)} failed attempt of the same command since the last file change. Do not send that command or a small rewrite of it again. Tell the person if the work cannot continue.`,
  "repeated-block": (s) =>
    `${s.count} calls have been refused or held for the person with the same answer. Do not send those calls or a small rewrite of them again. Tell the person if the work cannot continue.`,
  "persistent-failure": (s) =>
    `the same command has failed the same way ${s.count} times across your edits. Do not send that command or a small rewrite of it again. Tell the person if the work cannot continue.`,
};

function ordinal(n: number): string {
  const suffix =
    n % 100 >= 11 && n % 100 <= 13
      ? "th"
      : (({ 1: "st", 2: "nd", 3: "rd" } as Record<number, string>)[n % 10] ??
        "th");
  return `${n}${suffix}`;
}

/**
 * The signal that gets the note, or undefined when none that has a note is
 * active. One note per call: a signal that names the cause (repeated-block,
 * persistent-failure) wins, then the most severe, then the first.
 */
function pickSignal(report: StuckReport): StuckSignal | undefined {
  const candidates = report.signals.filter((s) => !NO_NOTE.has(s.kind));
  // A signal that names the cause outranks the generic repeat-error and
  // retry-after-fail it fires beside (a refused call is also a repeated error)
  const specific = candidates.filter(
    (s) => s.kind === "repeated-block" || s.kind === "persistent-failure",
  );
  const pool = specific.length > 0 ? specific : candidates;
  return (
    pool.find((s) => s.level === "stuck") ??
    pool.find((s) => s.level === "note")
  );
}

/** The note for a report, or undefined when no signal that has a note is active. */
export function stuckNote(report: StuckReport): string | undefined {
  const pick = pickSignal(report);
  if (!pick) return undefined;
  const say = WORDING[pick.kind as keyof typeof WORDING];
  return `${STUCK_NOTE_MARK}${say(pick)}`;
}

const AGENT_PHRASE: Record<
  Exclude<StuckSignalKind, "repeat-call" | "monologue">,
  string
> = {
  "near-repeat": "repeating a call with small changes",
  "repeat-error": "hitting the same error with different calls",
  "ping-pong": "alternating between the same two calls",
  "edit-revert": "putting a file back to content it already had",
  "no-progress": "taking steps that change and learn nothing",
  "retry-after-fail": "retrying a failing command with no change in between",
  "repeated-block": "retrying calls that were refused or held",
  "persistent-failure": "failing the same command the same way across edits",
};

/**
 * The note for an agent that is not the main one (S7): which agent repeats,
 * said of it and not of the reader, since the main agent cannot change what a
 * subagent or a Loop worker does with its own calls. `who` is the agent's
 * label (role and id, masked by the caller). Same choice of signal as
 * `stuckNote`.
 */
export function stuckAgentNote(
  who: string,
  report: StuckReport,
): string | undefined {
  const pick = pickSignal(report);
  if (!pick) return undefined;
  const phrase = AGENT_PHRASE[pick.kind as keyof typeof AGENT_PHRASE];
  return `${STUCK_NOTE_MARK}Agent ${who} (not the main agent) is ${phrase} (${pick.count}). Stop it, or tell the person if the work cannot continue.`;
}

/** A tool result without the note a host appended to it. */
export function stripStuckNote(text: string): string {
  const at = text.indexOf(STUCK_NOTE_MARK);
  return at < 0 ? text : text.slice(0, at);
}
