/**
 * The sessions that are alive in this window but not on screen
 * (plans/design/session-runtime.md, section 3.2).
 *
 * `state.session` stays the session the chat shows. A session that is not
 * shown is a `SessionRuntime` in `runtimes.parked`, advanced by the same
 * `sessionSlice` reducer (see `middleware.ts`). Nothing here is persisted:
 * `store.ts` blacklists the key, because a parked runtime holds an
 * `AbortController` and whole histories.
 *
 * `switch.ts` decides whether the session that is left is parked. With the
 * default setting it is not: `newSession` replaces it in place.
 */
import { createAction, createSlice, PayloadAction } from "@reduxjs/toolkit";
import type { Session } from "core";
import { v4 as uuidv4 } from "uuid";
import { forgetSessionDelta } from "../util/sessionDelta";
import { abortLoopWorkers } from "../../util/subagents/loopWorkers";
import {
  INITIAL_SESSION_STATE,
  abortStream,
  deleteSessionMetadata,
  newSession,
  sessionSlice,
  updateSessionMetadata,
  type SessionState,
} from "../slices/sessionSlice";
import type { StoppedChat } from "./backgroundRecord";
import type { AppThunk } from "./thunkType";
import {
  extractRuntime,
  windowFieldsOf,
  type SessionRuntime,
  type WindowSessionFields,
} from "./runtime";

/** How many closed ids are remembered, so a late action can be told apart */
export const MAX_CLOSED_SESSIONS = 50;

export interface RuntimesState {
  /** Sessions alive in this window but not on screen. Not persisted. */
  parked: Record<string, SessionRuntime>;
  /**
   * Sessions closed in this window, newest last. A late action for one of
   * these is dropped; it is never applied to the session on screen.
   */
  closed: string[];
  /**
   * The chats that went on off screen when an earlier page of this window
   * ended, until each is resumed, opened or dismissed (`restore.ts`). They are
   * not alive.
   */
  stopped?: StoppedChat[];
}

export const INITIAL_RUNTIMES_STATE: RuntimesState = { parked: {}, closed: [] };

export interface SwitchSessionPayload {
  /** The session to show: a parked one, `load`'s, or a new one */
  to: string;
  /** The saved session to show when `to` is not parked */
  load?: Session;
  /** When, for the order in which idle sessions are closed */
  at: number;
}

/**
 * Parks the session on screen and shows `to`: the parked runtime with that
 * id, else `load`, else a new empty one. It neither aborts nor saves.
 * Handled by `withRuntimes` in `middleware.ts`, because it moves a session
 * between the `session` slot and `runtimes.parked` in one step.
 */
export const switchSession = createAction(
  "runtimes/switchSession",
  (p: { to?: string; load?: Session }) => ({
    payload: {
      to: p.to ?? p.load?.sessionId ?? uuidv4(),
      ...(p.load && { load: p.load }),
      at: Date.now(),
    } satisfies SwitchSessionPayload,
  }),
);

/**
 * A parked session's file was changed by core (compaction): the runtime takes
 * the conversation from it and stays parked. Handled by `withRuntimes`.
 */
export const reloadParkedSession = createAction<{ load: Session }>(
  "runtimes/reloadParkedSession",
);

/**
 * Puts a saved session that is not alive in this window behind the one on
 * screen, which stays as it is. Handled by `withRuntimes`.
 */
export const parkSavedSession = createAction<{ load: Session; at: number }>(
  "runtimes/parkSavedSession",
);

/** A parked runtime was closed (see `closeRuntime`): drop it and remember it */
export const runtimeClosed = createAction<{ sessionId: string }>(
  "runtimes/runtimeClosed",
);

export const runtimesSlice = createSlice({
  name: "runtimes",
  initialState: INITIAL_RUNTIMES_STATE,
  reducers: {
    setStoppedChats: (state, { payload }: PayloadAction<StoppedChat[]>) => {
      state.stopped = payload;
    },
    /** Resumed, opened, dismissed, or gone: not offered any more */
    dropStoppedChats: (state, { payload }: PayloadAction<string[]>) => {
      dropStopped(state, payload);
    },
  },
  extraReducers: (builder) => {
    builder.addCase(
      runtimeClosed,
      (state, { payload }: PayloadAction<{ sessionId: string }>) => {
        delete state.parked[payload.sessionId];
        state.closed = rememberClosed(state.closed, payload.sessionId);
      },
    );
    builder.addCase(deleteSessionMetadata, (state, { payload }) => {
      dropStopped(state, [payload]);
    });
    builder.addCase(updateSessionMetadata, (state, { payload }) => {
      if (payload.archived) dropStopped(state, [payload.sessionId]);
    });
  },
});

export const { setStoppedChats, dropStoppedChats } = runtimesSlice.actions;

function dropStopped(state: RuntimesState, ids: string[]): void {
  if (!state.stopped?.some((chat) => ids.includes(chat.id))) return;
  state.stopped = state.stopped.filter((chat) => !ids.includes(chat.id));
}

export function rememberClosed(closed: string[], id: string): string[] {
  return [...closed.filter((c) => c !== id), id].slice(-MAX_CLOSED_SESSIONS);
}

/* ------------------------------------------------------------------------ */
/* Building runtimes                                                          */
/* ------------------------------------------------------------------------ */

/**
 * A runtime built the way `newSession` builds one, by running that reducer:
 * with a saved session it is that session's runtime, without one an empty
 * session named `id`. The reducer's own side effect on Loop workers is keyed
 * by the session id of the state it is given, which here is a throwaway.
 */
export function runtimeFromSession(
  window: WindowSessionFields,
  load: Session | undefined,
  id: string,
): SessionRuntime {
  const base: SessionState = {
    ...INITIAL_SESSION_STATE,
    ...window,
    id: `throwaway-${id}`,
    streamAborter: new AbortController(),
  };
  const next = sessionSlice.reducer(base, newSession(load));
  const runtime = extractRuntime(next);
  return load ? runtime : { ...runtime, id };
}

/** A new session with no messages, called `id` */
export function emptyRuntime(
  window: WindowSessionFields,
  id: string,
): SessionRuntime {
  return runtimeFromSession(window, undefined, id);
}

/**
 * Whether a session is worth keeping when it is left. An empty one that
 * nothing runs in is not saved by anyone and is not missed: it is dropped.
 */
export function isWorthParking(runtime: SessionRuntime): boolean {
  return (
    runtime.history.length > 0 ||
    runtime.isStreaming ||
    // The first message is on its way and not in the history yet
    !!runtime.preparing ||
    (runtime.queuedMessages?.length ?? 0) > 0
  );
}

/* ------------------------------------------------------------------------ */
/* Closing                                                                    */
/* ------------------------------------------------------------------------ */

/**
 * Closes a parked session: its stream is aborted, its Loop workers end, its
 * saved-delta base is forgotten and the runtime is dropped. A late action
 * for it is then dropped by `withRuntimes`.
 *
 * The session on screen is not closed by this: leave it with
 * `switchSession` first. Returns whether a runtime was closed.
 */
export const closeRuntime =
  (sessionId: string, reason: string): AppThunk<boolean> =>
  (dispatch, getState) => {
    const runtime = getState().runtimes.parked[sessionId];
    if (!runtime) return false;
    // Through the session reducer, as Stop does: the controller is part of
    // the state, and it is aborted inside a dispatch
    dispatch({ ...abortStream(), meta: { sessionId } });
    abortLoopWorkers(reason, sessionId);
    forgetSessionDelta(sessionId);
    dispatch(runtimeClosed({ sessionId }));
    return true;
  };

/**
 * Shows a session that is parked, as it is, without reading it from disk.
 * The one on screen is parked in its place, or closed when `park` is false
 * (its work must have been stopped and its save started before). Returns
 * false, changing nothing, when `sessionId` is not parked.
 */
export const showParked =
  (sessionId: string, { park }: { park: boolean }): AppThunk<boolean> =>
  (dispatch, getState) => {
    const state = getState();
    if (!state.runtimes.parked[sessionId]) return false;
    dispatch(switchSession({ to: sessionId }));
    if (!park) {
      dispatch(closeRuntime(state.session.id, "The session changed"));
    }
    return true;
  };

export default runtimesSlice.reducer;
