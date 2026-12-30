/**
 * The root reducer wrapper that routes a session action to the runtime it
 * names (plans/design/session-runtime.md, section 3.2), and applies
 * `switchSession`.
 *
 * An action is stamped by a session scope (`scope.ts`) with
 * `meta.sessionId`. Stamped, it goes to:
 *   - the `session` slot when that id is shown (the ordinary reducers run);
 *   - the parked runtime with that id, advanced by the same session reducer;
 *   - nowhere, when the session is closed or was never here: the action is
 *     dropped. It is never applied to the session on screen.
 * An action without a stamp is not touched.
 */
import type { Action, Reducer, UnknownAction } from "@reduxjs/toolkit";
import { sessionSlice, type SessionState } from "../slices/sessionSlice";
import type { RootState } from "../store";
import {
  currentWorkspaceDirs,
  rememberLastSession,
  workspaceKey,
} from "../../util/sessionWorkspace";
import {
  extractRuntime,
  installRuntime,
  windowFieldsOf,
  type SessionRuntime,
} from "./runtime";
import {
  isWorthParking,
  rememberClosed,
  runtimeFromSession,
  switchSession,
  type RuntimesState,
} from "./runtimesSlice";

/**
 * State the reducers build by hand is frozen the way the state `immer`
 * returns is. An unfrozen object is walked by the development-only
 * immutability check, which then reads the abort of a stream's controller
 * (a part of the state, aborted inside the reducer) as a mutation.
 */
function frozen<T extends object>(value: T): T {
  return Object.freeze(value);
}

/** The session id a scope stamped on an action, if any */
export function stampedSessionId(action: Action): string | undefined {
  const id = (action as { meta?: { sessionId?: unknown } }).meta?.sessionId;
  return typeof id === "string" ? id : undefined;
}

/**
 * Actions of the session slice that are about the window, not one session:
 * a scope never stamps them. `newSession` is one of them: it replaces what
 * is on screen, and it is not a way to replace a parked session.
 */
export const WINDOW_ACTION_TYPES: ReadonlySet<string> = new Set(
  [
    "newSession",
    "setLoadingSessionId",
    "setSessionLoadNotice",
    "setIsSessionMetadataLoading",
    "setAllSessionMetadata",
    "addSessionMetadata",
    "updateSessionMetadata",
    "deleteSessionMetadata",
    // Spelled out, not read from `sessionSlice.name`: this line runs when the
    // module loads, and the module can load while `sessionSlice` is still being
    // loaded (a toolbar's hook reaches here through the thunks that `sessionSlice`
    // imports)
  ].map((name) => `session/${name}`),
);

/** Whether a scope stamps this action with its session id */
export function isSessionAction(action: Action): boolean {
  return (
    typeof action.type === "string" &&
    action.type.startsWith(`${sessionSlice.name}/`) &&
    !WINDOW_ACTION_TYPES.has(action.type)
  );
}

/**
 * Applies a session action to a parked runtime. The reducer sees the runtime
 * under the window's fields, and only the runtime's own fields are kept, so
 * a stray write to a window field cannot reach a parked session.
 */
export function reduceParked(
  shown: SessionState,
  parked: SessionRuntime,
  action: UnknownAction,
): SessionRuntime {
  const overlay = installRuntime(shown, parked) as SessionState;
  const next = sessionSlice.reducer(overlay, action);
  return next === overlay ? parked : frozen(extractRuntime(next));
}

/** `switchSession`: the shown runtime parks, the target takes its place */
export function applySwitch(
  state: RootState,
  { to, load }: ReturnType<typeof switchSession>["payload"],
): RootState {
  const shown = state.session;
  if (to === shown.id) return state;

  const parked = { ...state.runtimes.parked };
  let closed = state.runtimes.closed;
  const leaving = extractRuntime(shown);
  if (isWorthParking(leaving)) {
    parked[shown.id] = frozen(leaving);
    closed = closed.filter((id) => id !== shown.id);
  } else {
    closed = rememberClosed(closed, shown.id);
  }

  const window = windowFieldsOf(shown);
  const target = parked[to] ?? frozen(runtimeFromSession(window, load, to));
  delete parked[to];
  closed = closed.filter((id) => id !== to);

  // What `newSession` keeps of the session it leaves, for the window
  const session: SessionState = {
    ...installRuntime(shown, target),
    lastSessionId: shown.id,
    loadingSessionId: undefined,
    sessionLoadNotice: undefined,
  };
  if (leaving.history.length > 0) {
    session.lastSessionIdByWorkspace = rememberLastSession(
      shown.lastSessionIdByWorkspace,
      workspaceKey(currentWorkspaceDirs()),
      shown.id,
    );
  }
  const runtimes: RuntimesState = frozen({ parked: frozen(parked), closed });
  return { ...state, session: frozen(session), runtimes };
}

export function withRuntimes(
  combined: Reducer<RootState, UnknownAction>,
): Reducer<RootState, UnknownAction> {
  return (state, action) => {
    if (state && switchSession.match(action)) {
      return applySwitch(state, action.payload);
    }
    const id = stampedSessionId(action);
    if (state && id && isSessionAction(action) && id !== state.session.id) {
      const parked = state.runtimes.parked[id];
      // Closed, or never here: dropped, not applied to the shown session
      if (!parked) return state;
      const next = reduceParked(state.session, parked, action);
      return next === parked
        ? state
        : {
            ...state,
            runtimes: frozen({
              ...state.runtimes,
              parked: frozen({ ...state.runtimes.parked, [id]: next }),
            }),
          };
    }
    return combined(state, action);
  };
}
