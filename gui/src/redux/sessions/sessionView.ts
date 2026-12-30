/**
 * What the tabs, the session list and the notices show of a live session, on
 * screen or not: its status, what it waits for, and what can be done to it.
 * All of it is derived from the runtime (`status.ts`).
 */
import { shortChatTitle } from "core/util/attention";
import type { RootState } from "../store";
import { findAllCurToolCalls } from "../util";
import { isPaused } from "./runControl";
import type { SessionRuntime } from "./runtime";
import { selectRuntime } from "./scope";
import {
  deriveStatus,
  liveFlagsOf,
  waitOf,
  type SessionStatus,
  type SessionWait,
} from "./status";

/** A pause that was asked for and waits for what is running has its own word */
export type ShownStatus = SessionStatus | "pausing";

/** The status of a session alive in this window, or undefined when it is not */
export function selectLiveStatus(
  state: RootState,
  sessionId: string | undefined,
): ShownStatus | undefined {
  const runtime = sessionId ? selectRuntime(state, sessionId) : undefined;
  if (!runtime) return undefined;
  const status = deriveStatus(runtime, liveFlagsOf(runtime));
  return status === "working" &&
    runtime.run?.pauseRequested &&
    runtime.run.pausedAt === undefined
    ? "pausing"
    : status;
}

export interface SessionControls {
  pause: boolean;
  resume: boolean;
  stop: boolean;
}

/** Which of Pause, Resume and Stop would do something in a live session */
export function selectSessionControls(
  state: RootState,
  sessionId: string,
): SessionControls {
  const runtime = selectRuntime(state, sessionId);
  if (!runtime) return { pause: false, resume: false, stop: false };
  const paused = isPaused(runtime);
  const status = deriveStatus(runtime, liveFlagsOf(runtime));
  const wait = waitOf(runtime)?.kind;
  // A plan or a held message is the end of a turn: nothing would go on
  const active =
    status === "working" ||
    status === "queued" ||
    (status === "needs-you" && wait !== "plan" && wait !== "hold");
  return { pause: active && !paused, resume: paused, stop: active || paused };
}

/**
 * What a session that is not on screen wants the person for, when it is worth
 * a notice. Not yet, while a reply streams: its calls are still being checked.
 * And not for a call that runs by itself when its countdown ends.
 */
export function noticeOf(runtime: SessionRuntime): SessionWait | undefined {
  const wait = waitOf(runtime);
  if (wait?.kind !== "approval") return wait;
  if (runtime.isStreaming) return undefined;
  const paused = isPaused(runtime);
  const call = findAllCurToolCalls(runtime.history).find(
    (c) =>
      c.status === "generated" &&
      (paused ||
        !c.askTimer ||
        c.askTimer.kept ||
        c.askTimer.proposed !== "allow"),
  );
  return call && { kind: "approval", id: call.toolCallId };
}

export interface HiddenWait extends SessionWait {
  sessionId: string;
  title: string;
}

/** The sessions not on screen that wait for the person */
export function selectHiddenWaits(state: RootState): HiddenWait[] {
  return Object.values(state.runtimes.parked).flatMap((runtime) => {
    const wait = noticeOf(runtime);
    return wait
      ? [
          {
            ...wait,
            sessionId: runtime.id,
            title: shortChatTitle(runtime.title),
          },
        ]
      : [];
  });
}
