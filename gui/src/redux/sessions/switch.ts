/**
 * Leaving one session for another (plans/design/session-runtime.md, section 4).
 *
 * Every path that changes the session on screen goes through `switchTo`: the
 * tabs, a History row, New Session, Ctrl+L, the editor's own commands. What
 * happens to the session that is left is the person's `ui.sessionsOnSwitch`:
 *   - `stop` (the default) replaces the conversation in place, after the
 *     question that was always asked, exactly as before this setting existed;
 *   - `keep` and `pause` park it (`switchSession`), running or held;
 *   - `ask` asks when it is working.
 *
 * A session in Edit mode is never parked: Edit's state belongs to the window.
 * Compaction, entering and leaving Edit, and a load into an empty chat do not
 * come through here: they replace the conversation in place.
 *
 * The part that only shows a parked session, or drops the one that is left,
 * is `showParked` in `runtimesSlice.ts`, which `thunks/session.ts` uses too.
 */
import type { SessionSwitch } from "core/util/sessionSwitch";
import { resolveSessionSwitch } from "core/util/sessionSwitch";
import type { InterruptAction } from "../slices/uiSlice";
import { newSession } from "../slices/sessionSlice";
import type { RootState } from "../store";
import {
  askHowToLeave,
  confirmSessionSwitch,
  selectRunningWork,
} from "../thunks/interruptConfirm";
import {
  checkpointSession,
  loadSession,
  refreshSessionMetadata,
  saveCurrentSession,
} from "../thunks/session";
import { pendingSavesSettled } from "../util/pendingSaves";
import { pinChatModel } from "./modelPin";
import { pauseSession } from "./runControl";
import type { SessionRuntime } from "./runtime";
import { closeRuntime, isWorthParking, switchSession } from "./runtimesSlice";
import { selectScopedRoot, withSession } from "./scope";
import { deriveStatus, liveFlagsOf } from "./status";
import type { AppThunk } from "./thunkType";

/** What to do with the session that is left */
export type Leave = Exclude<SessionSwitch, "ask">;

/** The kinds of switch, which word the question */
export type SwitchAction = Exclude<
  InterruptAction,
  "stop" | "stopRunning" | "newWindow"
>;

/** How many idle sessions stay in memory; the least recently used go first */
export const MAX_IDLE_PARKED = 5;

/** The setting in effect for leaving the session on screen */
export function selectSessionSwitch(state: RootState): SessionSwitch {
  return state.session.isInEdit
    ? "stop"
    : resolveSessionSwitch(state.config.config.ui);
}

/**
 * Decides what happens to the session on screen, asking when there is
 * something to ask. "stay": the person chose not to leave. When the answer is
 * "stop", its work has been stopped by the time this resolves.
 *
 * `stopsUnasked`: this path has always stopped running work without a
 * question, and `stop` keeps it so.
 */
export const decideLeave =
  (
    action: SwitchAction,
    { stopsUnasked = false }: { stopsUnasked?: boolean } = {},
  ): AppThunk<Promise<Leave | "stay">> =>
  async (dispatch, getState) => {
    const setting = selectSessionSwitch(getState());
    switch (setting) {
      case "keep":
      case "pause":
        return setting;
      case "ask":
        return dispatch(askHowToLeave(action)).unwrap();
      case "stop":
        if (stopsUnasked) return "stop";
        return (await dispatch(confirmSessionSwitch(action)).unwrap())
          ? "stop"
          : "stay";
    }
  };

export interface SwitchRequest {
  /** The session to show; absent: a new one */
  to?: string;
  action: SwitchAction;
  /** Already decided (`decideLeave`): nothing is asked again */
  leave?: Leave;
  /** See `decideLeave` */
  stopsUnasked?: boolean;
  /** `stop` only: false leaves the session without the usual save */
  save?: boolean;
  generateTitle?: boolean;
  /** Take a new session even when the one on screen is empty (a new tab) */
  freshTab?: boolean;
  /** Runs once it is settled that the session is left, before it is */
  beforeSwitch?: () => void | Promise<void>;
  /** Runs in the same tick as a new session is shown */
  onShown?: () => void;
}

/**
 * Shows another session, or a new one, and does with the one on screen what
 * the person's setting says. Resolves "stayed" when they chose not to leave.
 */
export const switchTo =
  (request: SwitchRequest): AppThunk<Promise<"switched" | "stayed">> =>
  async (dispatch, getState) => {
    const leave =
      request.leave ??
      (await dispatch(
        decideLeave(request.action, { stopsUnasked: request.stopsUnasked }),
      ));
    if (leave === "stay") return "stayed";
    await request.beforeSwitch?.();
    if (leave === "stop") {
      await dispatch(replaceInPlace(request));
      return "switched";
    }

    const { to, freshTab, onShown, generateTitle = true } = request;
    const left = getState().session.id;
    if (to === undefined) {
      // An empty chat is a new session already
      if (!freshTab && !isWorthParking(getState().session)) return "switched";
      // A new chat starts on the model in use, as it does with one session
      const { modelTitle } = getState().session;
      dispatch(switchSession({}));
      if (modelTitle) dispatch(pinChatModel({ title: modelTitle }));
      onShown?.();
    } else if (to !== left) {
      await dispatch(
        loadSession({ sessionId: to, saveCurrentSession: false, park: true }),
      );
    }
    dispatch(afterParking(left, leave, generateTitle));
    return "switched";
  };

/** `stop`: the steps each path took before there was a choice */
const replaceInPlace =
  ({
    to,
    save = true,
    generateTitle = true,
    freshTab,
    onShown,
  }: SwitchRequest): AppThunk<Promise<void>> =>
  async (dispatch, getState) => {
    if (to !== undefined) {
      await dispatch(loadSession({ sessionId: to, saveCurrentSession: save }));
      return;
    }
    if (save && !freshTab) {
      await dispatch(
        saveCurrentSession({ openNewSession: true, generateTitle }),
      );
      return;
    }
    if (save && getState().session.history.length > 0) {
      await dispatch(
        saveCurrentSession({ openNewSession: false, generateTitle }),
      );
    }
    dispatch(newSession());
    onShown?.();
  };

/**
 * What follows once `left` has been parked: it is held when that was asked,
 * saved, and idle sessions beyond the limit are closed. Does nothing when it
 * was not parked (it was empty, or the other session could not be loaded).
 */
export const afterParking =
  (left: string, leave: Leave, generateTitle = true): AppThunk =>
  (dispatch, getState, extra) => {
    const state = getState();
    const runtime = state.runtimes.parked[left];
    if (!runtime) return;
    const scoped = selectScopedRoot(state, left);
    const work = selectRunningWork(scoped);
    const queueGoesNext =
      runtime.isQueueSendRequested && !runtime.isQueuePaused;
    if (leave === "pause" && (work || queueGoesNext)) {
      dispatch(withSession(left, (d) => void d(pauseSession())));
    }
    if (isCompacting(runtime)) {
      // Core is writing the summary into its file: a save now would undo it.
      // The conversation was saved when its last turn ended.
    } else if (work?.streaming || work?.running) {
      // Marked as cut off until its turn ends, so a window that closes before
      // that reopens it with Resume
      void checkpointSession(
        () => selectScopedRoot(getState(), left),
        extra.ideMessenger,
      ).then(() => dispatch(refreshSessionMetadata({})));
    } else {
      void dispatch(
        withSession(left, (d) =>
          d(saveCurrentSession({ openNewSession: false, generateTitle })),
        ),
      );
    }
    void dispatch(evictIdleRuntimes());
  };

/* ------------------------------------------------------------------------ */
/* Idle sessions                                                              */
/* ------------------------------------------------------------------------ */

export function isCompacting(runtime: SessionRuntime): boolean {
  return Object.keys(runtime.compactionLoading ?? {}).length > 0;
}

/** Nothing runs, nothing waits for the person and nothing is held for later */
export function isIdleRuntime(runtime: SessionRuntime): boolean {
  const status = deriveStatus(runtime, liveFlagsOf(runtime));
  return (
    (status === "done" ||
      status === "stopped" ||
      status === "failed" ||
      status === "new") &&
    !runtime.queuedMessages?.length &&
    !isCompacting(runtime) &&
    // An edit shown in the editor still waits for Accept or Reject
    !runtime.codeBlockApplyStates.states.some((s) => s.status !== "closed")
  );
}

/** The parked idle sessions beyond the limit, least recently used first */
export function selectIdleToEvict(state: RootState): string[] {
  const parked = Object.values(state.runtimes.parked);
  if (parked.length <= MAX_IDLE_PARKED) return [];
  const idle = parked
    .filter(isIdleRuntime)
    .sort(
      (a, b) => (a.run?.lastActivityAt ?? 0) - (b.run?.lastActivityAt ?? 0),
    );
  return idle
    .slice(0, Math.max(0, idle.length - MAX_IDLE_PARKED))
    .map((r) => r.id);
}

/**
 * Closes a parked session that is idle, after it is saved. `still` is asked
 * again then: it may have been opened, or given work, meanwhile. One that
 * cannot be saved is kept.
 */
export const saveAndClose =
  (id: string, still: (state: RootState) => boolean): AppThunk<Promise<void>> =>
  async (dispatch, getState) => {
    // The save made when it was left may still be writing its title
    await pendingSavesSettled(id);
    if (!getState().runtimes.parked[id]) return;
    try {
      await dispatch(
        withSession(id, (d) =>
          d(
            saveCurrentSession({
              openNewSession: false,
              generateTitle: false,
            }),
          ).unwrap(),
        ),
      );
    } catch (error) {
      console.error(`Session ${id} was not saved, so it stays open`, error);
      return;
    }
    if (still(getState())) dispatch(closeRuntime(id, "The session was idle"));
  };

/**
 * Closes the idle sessions beyond the limit. Opening one again loads it from
 * disk.
 */
export const evictIdleRuntimes =
  (): AppThunk<Promise<void>> => async (dispatch, getState) => {
    for (const id of selectIdleToEvict(getState())) {
      await dispatch(
        saveAndClose(id, (s) => selectIdleToEvict(s).includes(id)),
      );
    }
  };

/**
 * The person closed the tab of a session that is not on screen: it is closed
 * when nothing goes on in it. One that works, waits or is paused goes on.
 */
export const closeIfIdle =
  (id: string): AppThunk<Promise<void>> =>
  async (dispatch, getState) => {
    const idle = (state: RootState) => {
      const runtime = state.runtimes.parked[id];
      return !!runtime && isIdleRuntime(runtime);
    };
    if (idle(getState())) await dispatch(saveAndClose(id, idle));
  };
