/**
 * A session's status, derived from its runtime
 * (plans/design/session-runtime.md, section 5).
 *
 * `deriveStatus` is pure and reads only the runtime and two flags the caller
 * supplies about work that lives outside the store, so it works for a
 * session that is parked or not on screen. The rows are checked in the order
 * of the note's table; the first that matches wins.
 *
 * Fields the note's table names that are not in the runtime today:
 *   - Undecided decisions of the plan file (`useOpenQuestions`) need the
 *     plan file, which is read through the IDE. Only the part the runtime
 *     holds is derived: a presented plan that awaits Build, which the
 *     decisions belong to. The Questions level that hides decisions
 *     (`questionsNeverAsk`) is config, not runtime, and is not applied.
 *   - Live subagent runs and Loop workers are module state, so the caller
 *     passes them in (`liveFlagsOf` reads them for a runtime).
 *
 * One addition to the table: `queued` also covers the person's messages
 * that wait to be sent as the next turn (the turn ended and asked for the
 * queue, and the queue driver has not taken it yet; with no driver mounted it
 * stays so). It is checked after `working`, so a message typed while the
 * agent works leaves the session `working`, and never under a pause, which
 * holds the queue and reads `paused`.
 */
import type { ToolCallState } from "core";
import { findAllCurToolCalls } from "../util";
import { liveLoopWorkers } from "../../util/subagents/loopWorkers";
import { isSubagentRunLive } from "../../util/subagents/registry";
import type { SessionRuntime } from "./runtime";

export type SessionStatus =
  | "working"
  | "needs-you"
  | "queued"
  | "paused"
  | "failed"
  | "stopped"
  | "done"
  | "new";

/** What lives outside the runtime but keeps a session busy */
export interface LiveFlags {
  subagentsLive: boolean;
  loopWorkersLive: boolean;
}

export const NO_LIVE_WORK: LiveFlags = {
  subagentsLive: false,
  loopWorkersLive: false,
};

/**
 * The live flags of a runtime, read from the subagent registry and the Loop
 * worker registry. A subagent run is keyed by its tool call, so it counts for
 * this session when one of its own calls names a live run.
 */
export function liveFlagsOf(runtime: SessionRuntime): LiveFlags {
  const subagentsLive = runtime.history.some((item) =>
    item.toolCallStates?.some(
      (call) => !!call.subagent && isSubagentRunLive(call.toolCallId),
    ),
  );
  return {
    subagentsLive,
    loopWorkersLive: liveLoopWorkers(runtime.id).length > 0,
  };
}

/**
 * The present_plan call the person can still decide on: the same test as
 * `selectPlanCallToDecide`, run on a runtime.
 */
function planAwaitingBuild(rt: SessionRuntime): ToolCallState | undefined {
  const { history, isStreaming, loop } = rt;
  for (let i = history.length - 1; i >= 0; i--) {
    const call = history[i].toolCallStates?.find(
      (tc) => tc.toolCall.function?.name === "present_plan",
    );
    if (!call) continue;
    if (call.status !== "done") return undefined;
    if (call.output?.[0]?.uri?.type !== "file") return undefined;
    const awaitingLoop = loop?.status === "awaiting_plan";
    const loopActive = !!loop && loop.status !== "stopped";
    const answered = history
      .slice(i + 1)
      .some((item) => item.message.role === "user");
    const actionable =
      (!answered && !isStreaming && !loopActive) || awaitingLoop;
    return actionable ? call : undefined;
  }
  return undefined;
}

/** What a session waits for the person with */
export interface SessionWait {
  /** `hold`: a message held until the person decides about compaction */
  kind: "approval" | "question" | "plan" | "loop" | "hold";
  /** Tells this wait apart from the next one of its kind */
  id: string;
}

/**
 * The first thing the person is wanted for in a session. The status, the
 * notices and the row actions all read this, so they cannot disagree.
 */
export function waitOf(
  rt: SessionRuntime,
  calls: ToolCallState[] = findAllCurToolCalls(rt.history),
): SessionWait | undefined {
  const approval = calls.find((c) => c.status === "generated");
  if (approval) return { kind: "approval", id: approval.toolCallId };
  // A stopped loop keeps its questions for a resume, but waits for nobody
  const question =
    rt.loop && rt.loop.status !== "stopped"
      ? (rt.loop.questions ?? []).find((q) => !q.answerId && !q.decidedAlone)
      : undefined;
  if (question) return { kind: "question", id: question.id };
  const plan = planAwaitingBuild(rt);
  if (plan) return { kind: "plan", id: plan.toolCallId };
  if (rt.loop?.status === "waiting") {
    return { kind: "loop", id: rt.loop.waitingSince ?? "" };
  }
  return rt.compactionHold
    ? { kind: "hold", id: rt.compactionHold.id }
    : undefined;
}

/**
 * The turn waits, by itself, to send an overloaded request again. Not when a
 * pause holds it after that wait: it then waits for Resume.
 */
export function countsDownToRetry(
  rt: Pick<SessionRuntime, "retryNotice" | "run">,
): boolean {
  return !!rt.retryNotice?.local && rt.run?.resumeAs !== "retry";
}

function isWorking(
  rt: SessionRuntime,
  calls: ToolCallState[],
  live: LiveFlags,
): boolean {
  if (rt.isStreaming) return true;
  // A turn under way with nothing streaming: the request is being prepared,
  // or waits to be sent again (selectTurnBusy, thunks/turnWaits.ts)
  if (rt.preparing || countsDownToRetry(rt)) return true;
  if (calls.some((c) => c.status === "generating" || c.status === "calling")) {
    return true;
  }
  // A loop keeps its status while a pause holds it, but takes no step then
  if (
    rt.run?.pausedAt === undefined &&
    (rt.loop?.status === "running" || rt.loop?.status === "replanning")
  ) {
    return true;
  }
  if (live.subagentsLive || live.loopWorkersLive) return true;
  // "Pausing": asked for, boundary not reached yet
  return !!rt.run?.pauseRequested && rt.run.pausedAt === undefined;
}

/** The person's queued messages wait to start the next turn */
function queueWaiting(rt: SessionRuntime): boolean {
  const paused = !!rt.run?.pauseRequested || rt.run?.pausedAt !== undefined;
  return rt.isQueueSendRequested && !rt.isQueuePaused && !paused;
}

export function deriveStatus(
  rt: SessionRuntime,
  live: LiveFlags = NO_LIVE_WORK,
): SessionStatus {
  const calls = findAllCurToolCalls(rt.history);
  if (waitOf(rt, calls)) return "needs-you";
  if (rt.run?.waitingForSlotSince !== undefined) return "queued";
  if (isWorking(rt, calls, live)) return "working";
  if (queueWaiting(rt)) return "queued";
  if (rt.run?.pausedAt !== undefined) return "paused";
  const last = rt.history[rt.history.length - 1];
  if (last?.interrupted === "failed" || rt.inlineErrorMessage) return "failed";
  if (last?.interrupted === "stopped" || last?.interrupted === "reloaded") {
    return "stopped";
  }
  return rt.history.length > 0 ? "done" : "new";
}
