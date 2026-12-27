import type { ChatHistoryItem } from "core/index.js";
import { stripAnsi } from "core/util/ansi.js";
import {
  type EndedCommand,
  type EndKind,
  TAIL_LINES_ALONE,
  wasRunningAtClose,
} from "core/util/backgroundNotice.js";
import {
  atBoundary,
  commandReports,
  isBoundaryReport,
  reportMessage,
  toldKeys,
  untold,
} from "core/util/boundaryReports.js";
import { createHistoryItem } from "core/util/messageConversion.js";
import { scrubForDisk } from "core/util/secretScan/scrubForDisk.js";

import type { BackgroundJob } from "../services/BackgroundJobService.js";
import { services } from "../services/index.js";
import { logger } from "../util/logger.js";

/**
 * The terminal agent's end notice for a background job: the same words as the
 * editor's (core/util/backgroundNotice.ts), built from a BackgroundJob
 * instead of core's command record, and delivered the same way
 * (core/util/boundaryReports.ts): a new user message at the start of the next
 * request, once, never an edit of an earlier message.
 */

const COMMAND_CHARS = 300;
const LINE_CHARS = 300;

function clean(text: string, max: number): string {
  const plain = scrubForDisk(stripAnsi(text));
  return plain.length > max ? `${plain.slice(0, max)}...` : plain;
}

export function endKindOfJob(job: BackgroundJob): EndKind {
  if (job.status === "cancelled") return "stopped-by-person";
  if (job.startFailed) return "failed-to-start";
  if (job.signal && (job.exitCode === null || job.exitCode === undefined))
    return "signal";
  return "exited";
}

export function endedCommandOfJob(job: BackgroundJob): EndedCommand {
  const lines = clean(job.output, 1_000_000)
    .split(/\r?\n/)
    .map((l) => l.replace(/\s+$/, ""))
    .filter((l) => l.length > 0);
  const tail = lines.slice(-TAIL_LINES_ALONE).map((l) => clean(l, LINE_CHARS));
  const kind = endKindOfJob(job);
  return {
    key: job.id,
    generation: job.generation ?? 1,
    id: job.id,
    command: clean(job.command, COMMAND_CHARS),
    kind,
    exitCode: job.exitCode,
    ...(job.signal ? { signal: job.signal } : {}),
    ...(kind === "failed-to-start" && job.error
      ? { message: clean(job.error, 200) }
      : {}),
    ranMs: Math.max(
      0,
      (job.endTime?.getTime() ?? Date.now()) - job.startTime.getTime(),
    ),
    tail,
    moreLines: Math.max(0, lines.length - tail.length),
    readWith: "CheckBackgroundJob",
  };
}

export interface JobReportOptions {
  jobs: () => BackgroundJob[];
  sessionId?: string;
  /** Whether this process still has the job (one it does not was running when the session closed). */
  knows: (jobId: string) => boolean;
  /** The agent is idle: the report goes at the end, and a turn is started on it. */
  idle?: boolean;
}

/** Jobs that ended in this session and that the agent was not told of. */
export function endedJobs(options: JobReportOptions): BackgroundJob[] {
  return options
    .jobs()
    .filter(
      (j) =>
        j.endTime &&
        !j.seenByAgent &&
        (!j.sessionId ||
          !options.sessionId ||
          j.sessionId === options.sessionId),
    );
}

/**
 * core's `atBoundary` for this history, which has no `tool` items: a tool
 * round is the assistant item, with each result on its call's state, so it is
 * a boundary once every call has one.
 */
function atRequestBoundary(history: readonly ChatHistoryItem[]): boolean {
  // A `system` item is a notice for the person (a failed hook, say) that can follow a tool round. The model is not sent it, so it does not end the boundary.
  const sent = history.filter((i) => i.message.role !== "system");
  if (atBoundary(sent)) return true;
  const states = sent.at(-1)?.toolCallStates;
  return (
    !!states?.length &&
    states.every((s) => ["done", "errored", "canceled"].includes(s.status))
  );
}

/**
 * The history with one report added for the endings it has not told, or
 * undefined when there is nothing to tell (or this is not a boundary). The
 * report goes before the person's message that is about to be sent, else at
 * the end. A compaction summary is a user item too, but requests start at it
 * (sentHistory.ts), so a report before it would never be sent: after a
 * history that ends in one, the report goes at the end. The input is not
 * changed.
 */
export function withJobReports(
  history: readonly ChatHistoryItem[],
  options: JobReportOptions,
): ChatHistoryItem[] | undefined {
  if (!options.idle && !atRequestBoundary(history)) return undefined;
  const ended = endedJobs(options).map(endedCommandOfJob);
  const gone = wasRunningAtClose(
    history,
    options.knows,
    toldKeys(history),
    "id",
  );
  const reports = untold(commandReports([...gone, ...ended]), history);
  if (reports.length === 0) return undefined;
  const item = createHistoryItem(reportMessage(reports) as never, []);
  // A notice for the person after the last sent item does not change where the report goes.
  const lastSentIdx = history.findLastIndex((i) => i.message.role !== "system");
  const last = history[lastSentIdx];
  const at =
    last?.message.role === "user" &&
    !isBoundaryReport(last.message) &&
    last.conversationSummary === undefined
      ? lastSentIdx
      : history.length;
  return [...history.slice(0, at), item, ...history.slice(at)];
}

/**
 * The start of a request: the history with the report for jobs that ended
 * since the last one, saved to the session's history. The history it was
 * given when there is nothing to tell.
 */
export function deliverJobReports(
  history: ChatHistoryItem[],
  idle = false,
): ChatHistoryItem[] {
  try {
    const svc = services.chatHistory;
    const next = withJobReports(history, {
      jobs: () => services.backgroundJobs.getAllJobs(),
      sessionId: svc?.getSessionId?.(),
      knows: (id) => !!services.backgroundJobs.getJob(id),
      idle,
    });
    if (!next) return history;
    if (typeof svc?.isReady === "function" && svc.isReady()) {
      svc.setHistory(next);
      return svc.getHistory();
    }
    return next;
  } catch (error) {
    logger.debug("Background job report not added", { error });
    return history;
  }
}

/** The last non-empty line of a job's output, plain and scrubbed. */
export function lastLineOfJob(job: BackgroundJob): string {
  const lines = clean(job.output, 1_000_000)
    .split(/\r?\n/)
    .map((l) => l.replace(/\s+$/, ""))
    .filter((l) => l.length > 0);
  return clean(lines.at(-1) ?? "", LINE_CHARS);
}
