import { stripAnsi } from "./ansi";
import {
  type EndedCommand,
  type EndKind,
  TAIL_LINES_ALONE,
} from "./backgroundNotice";
import { fullText, RunawayReason, runawayMessage } from "./commandOutputBuffer";
import {
  type CommandRecord,
  commandsOf,
  owedCommandsOf,
} from "./commandOutputStore";
import { scrubForDisk } from "./secretScan/scrubForDisk";

/**
 * A command record as the webview and the end notice need it: the command
 * text and the output lines are stripped of colour codes (as
 * read_command_output does) and scrubbed of secrets, and the output is cut to
 * the last lines. The webview never sees a record, a process or a path.
 */

const COMMAND_CHARS = 300;
const LINE_CHARS = 300;

/** One row of the running commands list. */
export interface CommandSummary {
  id: string;
  toolCallId: string;
  command: string;
  /** `running`, or how it ended (an `EndKind`). */
  state: "running" | EndKind;
  exitCode?: number | null;
  startedAt: number;
  endedAt?: number;
  /** The last non-empty line of output, plain and scrubbed. */
  lastLine: string;
  background: boolean;
  /** The agent has not been told it ended (it would get a notice). */
  untold: boolean;
}

function clean(text: string, max: number): string {
  const plain = scrubForDisk(stripAnsi(text));
  return plain.length > max ? `${plain.slice(0, max)}...` : plain;
}

function outputText(record: CommandRecord): string {
  return fullText(record.capture) ?? record.capture.tail;
}

/** The last `count` non-empty lines of the output. */
function lastLines(record: CommandRecord, count: number): string[] {
  const lines = clean(outputText(record), 1_000_000)
    .split(/\r?\n/)
    .map((l) => l.replace(/\s+$/, ""))
    .filter((l) => l.length > 0);
  return lines.slice(-count).map((l) => clean(l, LINE_CHARS));
}

export function endKindOf(record: CommandRecord): EndKind {
  if (record.stoppedFor === "stopped") {
    return record.stoppedBy === "person"
      ? "stopped-by-person"
      : "stopped-by-agent";
  }
  if (record.stoppedFor) return "runaway";
  if (record.startError) return "failed-to-start";
  if (record.timedOut) return "timed-out";
  if (
    record.signal &&
    (record.exitCode === null || record.exitCode === undefined)
  )
    return "signal";
  return "exited";
}

export function summaryOf(record: CommandRecord, _now: number): CommandSummary {
  const ended = record.endedAt !== undefined;
  const last = lastLines(record, 1)[0] ?? "";
  return {
    id: record.id,
    toolCallId: record.toolCallId,
    command: clean(record.command, COMMAND_CHARS),
    state: ended ? endKindOf(record) : "running",
    ...(ended ? { exitCode: record.exitCode } : {}),
    startedAt: record.startedAt,
    ...(ended ? { endedAt: record.endedAt } : {}),
    lastLine: last,
    background: record.background,
    untold: ended && record.background && !record.seenByAgent,
  };
}

export function endedCommandOf(record: CommandRecord): EndedCommand {
  const kind = endKindOf(record);
  const tail = lastLines(record, TAIL_LINES_ALONE);
  const reason =
    record.stoppedFor && record.stoppedFor !== "stopped"
      ? runawayMessage(
          record.stoppedFor as RunawayReason,
          record.capture,
          record.limits,
        )
      : undefined;
  return {
    key: record.toolCallId,
    id: record.id,
    command: clean(record.command, COMMAND_CHARS),
    kind,
    exitCode: record.exitCode,
    ...(record.signal ? { signal: record.signal } : {}),
    ...(reason
      ? { message: reason }
      : record.startError
        ? { message: clean(record.startError, 200) }
        : {}),
    ranMs: Math.max(0, (record.endedAt ?? Date.now()) - record.startedAt),
    tail,
    // A dropped record has no more to read
    moreLines: record.dropped
      ? 0
      : Math.max(0, record.capture.lines - tail.length),
    readWith: "read_command_output",
  };
}

/**
 * The background commands of one session (its tool call ids) that ended and
 * that the agent has not been told of. Oldest first.
 */
export function endedCommands(
  toolCallIds: ReadonlySet<string>,
  sessionId: string | undefined,
): EndedCommand[] {
  // A provider may reuse a tool call id: only its newest command is the call's
  const newest = new Map(
    [...owedCommandsOf(sessionId), ...commandsOf(sessionId)].map((r) => [
      r.toolCallId,
      r,
    ]),
  );
  return [...newest.values()]
    .filter(
      (r) =>
        r.background &&
        r.endedAt !== undefined &&
        !r.seenByAgent &&
        toolCallIds.has(r.toolCallId),
    )
    .sort((a, b) => (a.endedAt ?? 0) - (b.endedAt ?? 0))
    .map(endedCommandOf);
}

/** One session's commands as list rows. */
export function listSummaries(
  sessionId: string | undefined,
  now: number = Date.now(),
): CommandSummary[] {
  return commandsOf(sessionId).map((r) => summaryOf(r, now));
}
