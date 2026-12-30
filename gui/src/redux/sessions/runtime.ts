/**
 * A session's runtime: the part of the `session` slice that belongs to one
 * conversation and moves with it when it is parked or shown, as opposed to
 * the part that belongs to the window and stays in the `session` slot
 * (plans/design/session-runtime.md, section 3.1).
 *
 * Imports: this module takes only types from `sessionSlice.ts`, and
 * `sessionSlice.ts` imports `addRuntimeCases` from here, so there is no
 * import cycle at run time.
 */
import type {
  Action,
  ActionReducerMapBuilder,
  CaseReducer,
} from "@reduxjs/toolkit";
import type { SessionState } from "../slices/sessionSlice";

/** Run control: survives park and unpark; never persisted */
export interface RunControl {
  /** Pause asked for; honoured at the next boundary */
  pauseRequested?: boolean;
  /** The boundary was reached: nothing runs until Resume */
  pausedAt?: number;
  /** When the pause was asked for: decision timers stand still from here */
  heldSince?: number;
  /**
   * What Resume sends on: "after-tools" runs the step that follows the
   * recorded tool results, "request" sends the next model request, "retry" lets
   * the turn that waits in `streamThunkWrapper` send its request again. Absent:
   * the turn was complete, so Resume only lifts the hold
   */
  resumeAs?: "after-tools" | "request" | "retry";
  /** Waiting for a request slot */
  waitingForSlotSince?: number;
  /** The slot is one of this model server's, not one of the window's */
  waitingForServer?: string;
  /** Last time anything in this runtime changed, for eviction and the row */
  lastActivityAt?: number;
}

export type FieldScope = "window" | "runtime";

/**
 * Every field of `SessionState`, as the window's or the session's. A field
 * added to `SessionState` fails the type check here until it is classified.
 */
export const SESSION_FIELD_SCOPE = {
  // window: stays in the `session` slot on a switch
  lastSessionId: "window",
  lastSessionIdByWorkspace: "window",
  loadingSessionId: "window",
  sessionLoadNotice: "window",
  isSessionMetadataLoading: "window",
  allSessionMetadata: "window",
  // runtime: travels with the session
  // The open session's own folder (set from the loaded session's
  // `workspaceDirectory` by `newSession`), persisted beside `id`
  sessionWorkspaceDirectory: "runtime",
  history: "runtime",
  isStreaming: "runtime",
  title: "runtime",
  id: "runtime",
  streamAborter: "runtime",
  mainEditorContentTrigger: "runtime",
  symbols: "runtime",
  mode: "runtime",
  isInEdit: "runtime",
  codeBlockApplyStates: "runtime",
  newestToolbarPreviewForInput: "runtime",
  hasReasoningEnabled: "runtime",
  promptCache: "runtime",
  toolDialectNotices: "runtime",
  promptProgress: "runtime",
  recoveryHold: "runtime",
  retryNotice: "runtime",
  preparing: "runtime",
  pendingWaits: "runtime",
  streamActivity: "runtime",
  answeredRoute: "runtime",
  isPruned: "runtime",
  contextPercentage: "runtime",
  contextRemovalUndo: "runtime",
  editUndo: "runtime",
  sentToolList: "runtime",
  thinkingCutAt: "runtime",
  applyToolChangesNext: "runtime",
  toolChangeChoiceMade: "runtime",
  usage: "runtime",
  inlineErrorMessage: "runtime",
  compactionLoading: "runtime",
  compactionPlan: "runtime",
  preparedCompaction: "runtime",
  compactionHold: "runtime",
  compactionHoldContinued: "runtime",
  prewarmOffNoted: "runtime",
  checkpoints: "runtime",
  taskPlan: "runtime",
  planFile: "runtime",
  environment: "runtime",
  environmentOff: "runtime",
  loop: "runtime",
  loopRequested: "runtime",
  forkedFrom: "runtime",
  modeAfterLoop: "runtime",
  queuedMessages: "runtime",
  isQueuePaused: "runtime",
  isQueueSendRequested: "runtime",
  run: "runtime",
  modelTitle: "runtime",
} as const satisfies Record<keyof SessionState, FieldScope>;

type Scopes = typeof SESSION_FIELD_SCOPE;

export type WindowField = {
  [K in keyof Scopes]: Scopes[K] extends "window" ? K : never;
}[keyof Scopes];

export type RuntimeField = Exclude<keyof SessionState, WindowField>;

/** The part of `SessionState` that belongs to one session */
export type SessionRuntime = Omit<SessionState, WindowField>;

/** The part of `SessionState` that belongs to the window */
export type WindowSessionFields = Pick<SessionState, WindowField>;

const FIELDS = Object.keys(SESSION_FIELD_SCOPE) as (keyof SessionState)[];

export const RUNTIME_FIELDS = FIELDS.filter(
  (k) => SESSION_FIELD_SCOPE[k] === "runtime",
) as RuntimeField[];

export const WINDOW_FIELDS = FIELDS.filter(
  (k) => SESSION_FIELD_SCOPE[k] === "window",
) as WindowField[];

/** Copies the named fields that `from` has; absent ones stay absent */
function pick<T extends object, K extends keyof T>(
  from: T,
  keys: readonly K[],
): Pick<T, K> {
  const out = {} as Pick<T, K>;
  for (const k of keys) {
    if (Object.prototype.hasOwnProperty.call(from, k)) out[k] = from[k];
  }
  return out;
}

/** The window's fields of a `session` slot */
export function windowFieldsOf(state: SessionState): WindowSessionFields {
  return pick(state, WINDOW_FIELDS);
}

/**
 * The session's own fields, by reference. The runtime owns its
 * `streamAborter`: the same controller goes with it, never a copy, because a
 * stream in flight holds that controller's signal and Stop on the parked
 * session must reach it.
 */
export function extractRuntime(state: SessionState): SessionRuntime {
  return pick(state, RUNTIME_FIELDS);
}

/**
 * `state`'s window fields with `runtime`'s session fields. Nothing of the
 * session that was in `state` is kept: a field `runtime` lacks is absent from
 * the result. Pure: neither argument is changed.
 *
 * Aborter rule: the slot's `streamAborter` is never an aborted one (the
 * slice replaces it as soon as it aborts it). A runtime whose controller has
 * already fired, such as one that was closed, is installed with a fresh
 * controller; a live controller is installed as it is.
 */
export function installRuntime(
  state: SessionState,
  runtime: SessionRuntime,
): SessionState {
  const next = {
    ...windowFieldsOf(state),
    ...pick(runtime, RUNTIME_FIELDS),
  } as SessionState;
  if (!next.streamAborter || next.streamAborter.signal.aborted) {
    next.streamAborter = new AbortController();
  }
  return next;
}

/* ------------------------------------------------------------------------ */
/* Reducer cases added from outside sessionSlice.ts                           */
/* ------------------------------------------------------------------------ */

const runtimeCases = new Map<string, CaseReducer<SessionState, Action>[]>();

/**
 * Adds a case to the session reducer without editing `sessionSlice.ts`. The
 * case runs for the session on screen and for parked runtimes alike, after
 * the slice's own case for the same type, if it has one.
 *
 * Several modules may register a case for one action type (pause and the
 * model pin both clear their state on `newSession`). They run in the order
 * they were registered, each on the draft the one before left. Write cases
 * that touch only their own fields, so the order between them does not
 * matter. Registering the same function for the same type again adds
 * nothing, so code that registers on every call of a setup function is
 * harmless. (A module evaluated a second time makes new functions; those are
 * new cases, and `remove` is how a test takes its own back.)
 *
 * Registration may happen before or after the store is built. Returns a
 * function that removes this case and leaves the others.
 *
 * Throws only when there is no action type: the creator passed in was read
 * before its module finished loading, which is what an import cycle through
 * `sessionSlice.ts` does. Name the type as a string there instead, as
 * `runControl.ts` and `modelPin.ts` do (`sessionActionTypes.test.ts` checks
 * each such string against the real creator).
 */
export function registerRuntimeCase<A extends Action>(
  actionCreator: { type: string; match: (action: unknown) => action is A },
  reducer: CaseReducer<SessionState, A>,
): () => void {
  const type = actionCreator?.type;
  if (typeof type !== "string" || type.length === 0) {
    throw new Error(
      "registerRuntimeCase was given no action type: the action creator was " +
        "read before its module finished loading (an import cycle). Pass " +
        '{ type: "session/<name>", match } with the type spelled out instead.',
    );
  }
  const entry = reducer as CaseReducer<SessionState, Action>;
  const cases = runtimeCases.get(type) ?? [];
  if (!cases.includes(entry)) runtimeCases.set(type, [...cases, entry]);
  return () => {
    const now = runtimeCases.get(type);
    if (!now?.includes(entry)) return;
    const rest = now.filter((c) => c !== entry);
    if (rest.length > 0) runtimeCases.set(type, rest);
    else runtimeCases.delete(type);
  };
}

/**
 * Called once by `sessionSlice`'s `extraReducers`, after its own cases: the
 * builder takes no `addCase` after a matcher. Cases are looked up when an
 * action arrives, so ones registered after the reducer was built still run.
 */
export function addRuntimeCases(
  builder: ActionReducerMapBuilder<SessionState>,
): void {
  builder.addMatcher(
    (action: Action): action is Action => runtimeCases.has(action.type),
    (state, action) => {
      // A copy: a case that registers or removes one does not change this run
      for (const run of [...(runtimeCases.get(action.type) ?? [])]) {
        run(state, action);
      }
    },
  );
}
