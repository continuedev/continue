import { createAsyncThunk } from "@reduxjs/toolkit";

import { endWait, startWait, type PendingWait } from "../slices/sessionSlice";
import type { AppThunkDispatch, RootState, ThunkApiType } from "../store";
import { OTHER_BOUND_MS } from "./toolCheck";

/** The turn was stopped while this was awaited */
export const STOPPED = Symbol("stopped");

/**
 * `work`'s result, or STOPPED as soon as the turn's signal aborts (Stop, a
 * new session). The work itself goes on; what it returns later is not used.
 */
export function untilStopped<T>(
  signal: AbortSignal,
  work: Promise<T>,
): Promise<T | typeof STOPPED> {
  return new Promise((resolve, reject) => {
    const stop = () => resolve(STOPPED);
    if (signal.aborted) stop();
    else signal.addEventListener("abort", stop, { once: true });
    work.then(resolve, reject).finally(() => {
      signal.removeEventListener("abort", stop);
    });
  });
}

/**
 * Records that the turn waits on `work`, so that after the bound the person
 * is told and can choose (OverdueWaits). Nothing is ever given up here.
 */
export async function noteWait<T>(
  dispatch: AppThunkDispatch,
  id: string,
  kind: PendingWait["kind"],
  work: PromiseLike<T>,
): Promise<T> {
  dispatch(startWait({ id, kind, askAt: Date.now() + OTHER_BOUND_MS[kind] }));
  try {
    return await work;
  } finally {
    dispatch(endWait(id));
  }
}

/** By session: ends that session's retry wait now */
const retryWakers = new Map<string, () => void>();

/**
 * The wait before an overloaded request is sent again. Resolves "send" when
 * the time is up or the person chose "Retry now", "stopped" on Stop.
 */
export async function waitToRetry(
  sessionId: string,
  signal: AbortSignal,
  delayMs: number,
): Promise<"send" | "stopped"> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const due = new Promise<"send">((resolve) => {
    timer = setTimeout(resolve, delayMs, "send");
    retryWakers.set(sessionId, () => resolve("send"));
  });
  const result = await untilStopped(signal, due);
  clearTimeout(timer);
  retryWakers.delete(sessionId);
  return result === STOPPED ? "stopped" : result;
}

/** By session: lets the turn that a pause holds before a retry go on */
const resumeWakers = new Map<string, () => void>();

/**
 * After the wait above, while the session is paused: until Resume ("send") or
 * Stop ("stopped").
 */
export async function waitForResume(
  sessionId: string,
  signal: AbortSignal,
): Promise<"send" | "stopped"> {
  const resumed = new Promise<"send">((resolve) => {
    resumeWakers.set(sessionId, () => resolve("send"));
  });
  const result = await untilStopped(signal, resumed);
  resumeWakers.delete(sessionId);
  return result === STOPPED ? "stopped" : result;
}

/** The pause of a session was lifted */
export function wakeHeldRetry(sessionId: string): void {
  resumeWakers.get(sessionId)?.();
}

export const retryNow = createAsyncThunk<void, undefined, ThunkApiType>(
  "chat/retryNow",
  async (_, { getState }) => {
    retryWakers.get(getState().session.id)?.();
  },
);

/**
 * A turn is under way: a reply streams, the request is being prepared, or the
 * webview waits to send it again. After a tool result the continuation sets
 * streaming before the next request, so Stop still sees a busy turn in that
 * gap. A message typed now is queued.
 */
export function selectTurnBusy(state: RootState): boolean {
  const { isStreaming, preparing, retryNotice, history } = state.session;
  if (isStreaming || !!preparing || !!retryNotice?.local) return true;
  // After approval the reply is no longer streaming while a tool runs.
  // Stop must still abort that turn. A call waiting for approval is not
  // busy: the Accept toolbar has to show.
  return history.some((item) =>
    item.toolCallStates?.some((call) => call.status === "calling"),
  );
}
