/**
 * Pause and Resume (plans/design/session-runtime.md, section 4.2).
 *
 * Pause means no new model request starts in the session. It does not cut
 * work already running: the stream in flight completes, a running tool call
 * finishes and its result is recorded. The session then stops at a
 * boundary, before the next request, keeping what Resume needs.
 *
 * The state is `SessionState.run` (`RunControl`). It is never persisted, so a
 * webview reload forgets it. The reducer cases are registered here, not in
 * `sessionSlice.ts`.
 *
 * What a driver outside this file must call: `mayStartRequest(state)` before
 * it starts a turn by itself (the queue send, a Loop step). The person's own
 * message is never blocked by it.
 *
 * Imports: `streamNormalInput.ts` and `streamResponseAfterToolCall.ts` import
 * this module and this module imports the thunks they are built from, so the
 * thunks used here are only touched inside functions.
 */
import { createAction, createAsyncThunk, type Action } from "@reduxjs/toolkit";
import { findAllCurToolCalls } from "../util";
import {
  requestQueuedMessagesSend,
  setActive,
  setInactive,
  type SessionState,
} from "../slices/sessionSlice";
import type {
  AppThunkDispatch,
  RootState,
  ThunkApiType,
  ThunkExtrasType,
} from "../store";
import { checkpointSession } from "../thunks/session";
import { streamNormalInput } from "../thunks/streamNormalInput";
import { continueAfterTools } from "../thunks/streamResponseAfterToolCall";
import { streamThunkWrapper } from "../thunks/streamThunkWrapper";
import { selectTurnBusy, wakeHeldRetry } from "../thunks/turnWaits";
import { registerRuntimeCase, type RunControl } from "./runtime";
import { countsDownToRetry } from "./status";

/* ------------------------------------------------------------------------ */
/* Predicates for drivers                                                     */
/* ------------------------------------------------------------------------ */

/**
 * A pause is in force: asked for and not yet reached, or reached. Takes the
 * session slice or a runtime, so a driver can ask about a parked session.
 */
export function isPaused(session: Pick<SessionState, "run">): boolean {
  const run = session.run;
  return !!run && (!!run.pauseRequested || run.pausedAt !== undefined);
}

/**
 * Whether code that starts a turn on its own (the queue driver, a Loop step)
 * may do so now. False while a pause is in force.
 */
export function mayStartRequest(session: Pick<SessionState, "run">): boolean {
  return !isPaused(session);
}

/**
 * The time the session's decision timers go by: `now`, or, while a pause is in
 * force, the moment it was asked for. Resume moves the timers on by the time
 * they stood still (`releaseTimers`).
 */
export function timerClock(
  session: Pick<SessionState, "run">,
  now: number,
): number {
  return isPaused(session) ? (session.run?.heldSince ?? now) : now;
}

/* ------------------------------------------------------------------------ */
/* Actions and reducer cases                                                  */
/* ------------------------------------------------------------------------ */

/** Pause asked for. A second one, or one while paused, changes nothing */
export const requestPause = createAction<{ at: number }>(
  "session/requestPause",
);
/** The boundary was reached: nothing runs until Resume */
export const reachPause = createAction<{
  at: number;
  resumeAs?: RunControl["resumeAs"];
}>("session/reachPause");
/** Resume, Stop and a replaced conversation lift the pause */
export const clearPause = createAction("session/clearPause");

/**
 * A reply is streaming, a tool call is generating or running, or an overloaded
 * request is about to be sent again
 */
function isWorking(state: SessionState): boolean {
  return (
    state.isStreaming ||
    countsDownToRetry(state) ||
    findAllCurToolCalls(state.history).some(
      (tc) => tc.status === "generating" || tc.status === "calling",
    )
  );
}

function dropPause(state: SessionState): void {
  if (!state.run) return;
  delete state.run.pauseRequested;
  delete state.run.pausedAt;
  delete state.run.resumeAs;
  delete state.run.heldSince;
}

/**
 * The decision timers go on from what was left of them when the pause began.
 * The wait of an unattended loop is one of them. What a loop waits less for
 * that is added to its waited time, so its time budget does not change.
 */
function releaseTimers(state: SessionState, now: number): void {
  const heldSince = state.run?.heldSince;
  if (heldSince === undefined) return;
  // A timer started under the pause stood still from its own start
  const stoodStill = (since: number) =>
    Math.max(0, now - Math.max(heldSince, since));
  for (const call of findAllCurToolCalls(state.history)) {
    if (call.status !== "generated" || !call.askTimer) continue;
    call.askTimer.startedAt += stoodStill(call.askTimer.startedAt);
  }
  const { loop } = state;
  const since = new Date(loop?.waitingSince ?? Number.NaN).getTime();
  if (loop && Number.isFinite(since)) {
    const held = stoodStill(since);
    loop.waitingSince = new Date(since + held).toISOString();
    if (held > 0) loop.waitedMs = (loop.waitedMs ?? 0) + held;
  }
}

function holdNow(state: SessionState, at: number): void {
  const run = { ...state.run };
  delete run.pauseRequested;
  run.pausedAt = run.pausedAt ?? at;
  run.heldSince = run.heldSince ?? at;
  run.lastActivityAt = at;
  state.run = run;
}

/**
 * The slice's own actions are named by type, not by their creators: this
 * module is loaded from inside the import cycle that `sessionSlice.ts` is
 * part of, where a creator may not exist yet when the module body runs.
 */
const slice = (name: string) => {
  const type = `session/${name}`;
  return {
    type,
    match: (action: unknown): action is Action =>
      (action as Action | undefined)?.type === type,
  };
};
const setInactiveCase = slice("setInactive");
const clearDanglingCase = slice("clearDanglingMessages");
const newSessionCase = slice("newSession");
const requestQueueSendCase = slice("requestQueuedMessagesSend");
const submitCase = slice("submitEditorAndInitAtIndex");

/** The slice's action types this module spells out, for the test that checks them */
export const SPELLED_SESSION_ACTION_TYPES = [
  setInactiveCase.type,
  clearDanglingCase.type,
  newSessionCase.type,
  requestQueueSendCase.type,
  submitCase.type,
];

registerRuntimeCase(requestPause, (state, { payload }) => {
  if (isPaused(state)) return;
  state.run = { ...state.run, pauseRequested: true, heldSince: payload.at };
  // Nothing in flight, or only a call waiting for approval: it takes effect
  // at once (section 4.2). The call stays pending; approving it runs it, and
  // the request after it waits for Resume.
  if (!isWorking(state)) holdNow(state, payload.at);
});

registerRuntimeCase(reachPause, (state, { payload }) => {
  holdNow(state, payload.at);
  if (payload.resumeAs) state.run!.resumeAs = payload.resumeAs;
});

registerRuntimeCase(clearPause, (state) => {
  releaseTimers(state, Date.now());
  dropPause(state);
});

// A turn that ends by itself (a reply without tool calls, or calls waiting for
// approval) is a boundary too: a pause asked for during it is reached here
registerRuntimeCase(setInactiveCase, (state) => {
  if (state.run?.pauseRequested && !isWorking(state)) {
    holdNow(state, Date.now());
  }
});

// Stop, and a failure, end the turn: there is nothing left to hold or resume
registerRuntimeCase(clearDanglingCase, (state, action) => {
  const payload = (action as Action & { payload?: unknown }).payload;
  if (payload === "stopped" || payload === "failed") dropPause(state);
});

// A replaced conversation starts without a pause
registerRuntimeCase(newSessionCase, (state) => {
  dropPause(state);
});

// The person's own message under the pause carries what was held. Its turn sets
// how to resume again if it stops at a boundary; if it ends, nothing is left.
registerRuntimeCase(submitCase, (state) => {
  if (state.run) delete state.run.resumeAs;
});

/**
 * Same case, same session: a send requested while paused is held, and
 * `resumeSession` asks again, so the queue goes once the pause is lifted.
 */
registerRuntimeCase(requestQueueSendCase, (state) => {
  if (isPaused(state)) state.isQueueSendRequested = false;
});

/* ------------------------------------------------------------------------ */
/* Boundary and thunks                                                        */
/* ------------------------------------------------------------------------ */

interface BoundaryDeps {
  dispatch: AppThunkDispatch;
  getState: () => RootState;
  extra: ThunkExtrasType;
}

/**
 * The boundary before a model request. Returns true when a pause is in force:
 * the session is marked paused (with how Resume continues), set inactive and
 * checkpointed, and the caller returns without sending. False: carry on.
 */
export async function holdAtBoundary(
  { dispatch, getState, extra }: BoundaryDeps,
  resumeAs: NonNullable<RunControl["resumeAs"]>,
): Promise<boolean> {
  if (!isPaused(getState().session)) return false;
  dispatch(reachPause({ at: Date.now(), resumeAs }));
  dispatch(setInactive());
  await checkpointSession(getState, extra.ideMessenger);
  return true;
}

/** Ask the session to pause; honoured at the next boundary */
export const pauseSession = () => requestPause({ at: Date.now() });

/**
 * Lift the pause and continue from exactly where it stopped, once. With no
 * pause in force it does nothing.
 */
export const resumeSession = createAsyncThunk<void, void, ThunkApiType>(
  "chat/resumeSession",
  async (_, { dispatch, getState, extra }) => {
    const session = getState().session;
    if (!isPaused(session)) return;
    const resumeAs = session.run?.resumeAs;
    // Not reached yet, or the person started something under the pause (a call
    // they approved, a message they sent): the work in flight simply goes on
    const reached =
      session.run?.pausedAt !== undefined &&
      !isWorking(session) &&
      !selectTurnBusy(getState());
    // The turn is busy before the pause lifts. A driver that reads the two
    // (the Loop driver, the queue send) must not see an idle session between
    // them and start a request of its own beside the continuation.
    if (reached && resumeAs) dispatch(setActive());
    dispatch(clearPause());
    // Held before a retry: that turn is still under way, and sends it itself
    wakeHeldRetry(session.id);
    if (!reached) return;

    if (resumeAs === "after-tools") {
      await dispatch(
        streamThunkWrapper(async () => {
          const history = getState().session.history;
          const assistantMessage = history.findLast(
            (item) =>
              item.message.role === "assistant" && item.toolCallStates?.length,
          );
          if (!assistantMessage) {
            dispatch(setInactive());
            return;
          }
          await continueAfterTools({
            dispatch,
            getState,
            extra,
            lastCallId: assistantMessage.toolCallStates?.at(-1)?.toolCallId,
            depth: 0,
          });
        }),
      ).unwrap();
    } else if (resumeAs === "request") {
      await dispatch(
        streamThunkWrapper(async () => {
          await dispatch(streamNormalInput({ depth: 0 })).unwrap();
        }),
      ).unwrap();
    } else if (
      !getState().session.isQueuePaused &&
      !findAllCurToolCalls(session.history).some(
        (tc) => tc.status === "generated",
      )
    ) {
      // The turn was complete: what was held back goes now. A call waiting for
      // approval is not an end, and a message sent then would cancel it.
      dispatch(requestQueuedMessagesSend());
    }
  },
);
