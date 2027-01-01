import { createAsyncThunk } from "@reduxjs/toolkit";
import { selectCurrentToolCalls } from "../selectors/selectToolCalls";
import { setInterruptConfirm, type InterruptAction } from "../slices/uiSlice";
import type { AppThunkDispatch, RootState, ThunkApiType } from "../store";
import { findBackgroundedTerminalCalls } from "../../util/backgroundedTerminals";
import { stopResponseThunk } from "./paletteCommands";
import { selectTurnBusy } from "./turnWaits";

/*
 * No single key stops running work (NI1, NI8; the owner's rule): Esc on an
 * empty input, Ctrl+L, the palette's Stop Response, New Session, opening a
 * session from History and switching tabs ask first while the agent works.
 * The question (components/InterruptConfirm) confirms with Enter and keeps
 * going with Esc, so the key that opened it, held or pressed again, cannot
 * answer yes. Nothing is asked when nothing runs, and there is no "don't ask
 * again": a switch with nothing running asks nothing, and the unsent draft
 * goes with the input (NI5), so the only remaining case is running work.
 */

/** What the agent is doing now, or undefined when it is idle. */
export interface RunningWork {
  streaming: boolean;
  /** Tool calls waiting for the person's approval */
  awaitingApproval: number;
  /** Tool calls running now, a terminal command for one */
  running: number;
  /** A loop is running (between items too) */
  loop: boolean;
}

export function selectRunningWork(state: RootState): RunningWork | undefined {
  const calls = selectCurrentToolCalls(state);
  const work: RunningWork = {
    streaming: selectTurnBusy(state),
    awaitingApproval: calls.filter((c) => c.status === "generated").length,
    running: calls.filter((c) => c.status === "calling").length,
    loop: state.session.loop?.status === "running",
  };
  return work.streaming || work.awaitingApproval || work.running || work.loop
    ? work
    : undefined;
}

/** Tool calls running now. */
export function selectRunningToolCount(state: RootState): number {
  return selectCurrentToolCalls(state).filter((c) => c.status === "calling")
    .length;
}

/** Whether Stop has something to act on: a reply, a running tool, or a backgrounded command. */
export function selectCanStop(state: RootState): boolean {
  return (
    selectTurnBusy(state) ||
    selectRunningToolCount(state) > 0 ||
    findBackgroundedTerminalCalls(state.session.history).length > 0
  );
}

/** Whether the question for `action` still has a reason to be open. */
export function isInterruptStillNeeded(
  state: RootState,
  action: InterruptAction,
): boolean {
  return action === "stop" || action === "stopRunning"
    ? selectCanStop(state)
    : !!selectRunningWork(state);
}

/** The answers of the question a switch asks when the setting is "ask" */
export type LeaveAnswer = "keep" | "pause" | "stop";

/** The open question's answer, by its id; settled once. */
const waiting = new Map<number, (confirmed: boolean) => void>();
let lastId = 0;
/**
 * The last answer was "stop the reply, let the running tool finish". Read
 * right after the question resolves; only one question is open at a time.
 */
let lastLeaveRunning = false;
/** The last answer to "ask" (`ui.sessionsOnSwitch`), read the same way */
let lastLeave: LeaveAnswer | undefined;

/**
 * Asks before `action` stops running work, and resolves to the answer; true
 * at once when nothing runs. While a question is open another one is not
 * asked and resolves false: the open one decides, so pressing the key that
 * opened it again (or holding it) does nothing.
 */
export const confirmInterrupt = createAsyncThunk<
  boolean,
  InterruptAction,
  ThunkApiType
>("interrupt/confirm", async (action, { dispatch, getState }) => {
  const state = getState();
  if (!isInterruptStillNeeded(state, action)) return true;
  if (state.ui.interruptConfirm) return false;
  return openQuestion(dispatch, action, state.session.id);
});

/** Opens the question about chat `sessionId`. None may be open already */
export function openQuestion(
  dispatch: AppThunkDispatch,
  action: InterruptAction,
  sessionId: string,
  options?: { chooseLeave: true },
): Promise<boolean> {
  const id = ++lastId;
  const answer = new Promise<boolean>((resolve) => waiting.set(id, resolve));
  dispatch(setInterruptConfirm({ id, action, sessionId, ...options }));
  return answer;
}

/** The person answered question `id` (or it closed: false). */
export const answerInterruptConfirm = createAsyncThunk<
  void,
  {
    id: number;
    confirmed: boolean;
    leaveRunning?: boolean;
    leave?: LeaveAnswer;
  },
  ThunkApiType
>(
  "interrupt/answer",
  async ({ id, confirmed, leaveRunning, leave }, { dispatch, getState }) => {
    if (getState().ui.interruptConfirm?.id === id) {
      dispatch(setInterruptConfirm(undefined));
    }
    lastLeaveRunning = confirmed && leaveRunning === true;
    lastLeave = confirmed ? leave : undefined;
    const resolve = waiting.get(id);
    waiting.delete(id);
    resolve?.(confirmed);
  },
);

/**
 * Stop from a key (Esc on an empty input, the Stop button reached with the
 * keyboard, the palette's Stop Response, or the Stop button while a tool
 * runs): asks, then stops as the button does. The reply keeps what it wrote
 * and is marked stopped for Resume; the input keeps its text. While a tool
 * runs the question has a third answer: stop the reply and let the tool
 * finish (its result is kept and goes with the next request). Resolves
 * whether it stopped.
 */
export const askToStopResponse = createAsyncThunk<
  boolean,
  undefined,
  ThunkApiType
>("interrupt/askToStop", async (_, { dispatch, getState }) => {
  const state = getState();
  if (!selectCanStop(state)) return false;
  const action = selectRunningToolCount(state) > 0 ? "stopRunning" : "stop";
  lastLeaveRunning = false;
  const confirmed = await dispatch(confirmInterrupt(action)).unwrap();
  if (!confirmed) return false;
  const leaveRunning = lastLeaveRunning;
  lastLeaveRunning = false;
  return dispatch(stopResponseThunk({ leaveRunning })).unwrap();
});

/**
 * Before a session switch (Ctrl+L, New Session, a History entry, a tab):
 * when work runs, asks, and on yes stops it the way Stop does, so the session
 * is saved with its reply marked stopped and Resume works when it is opened
 * again. Resolves whether the switch may go ahead.
 */
export const confirmSessionSwitch = createAsyncThunk<
  boolean,
  Exclude<InterruptAction, "stop">,
  ThunkApiType
>("interrupt/confirmSwitch", async (action, { dispatch, getState }) => {
  if (!selectRunningWork(getState())) return true;
  const confirmed = await dispatch(confirmInterrupt(action)).unwrap();
  if (!confirmed) return false;
  await dispatch(stopResponseThunk());
  return true;
});

/**
 * The question of a switch when the setting is "ask": keep the work running,
 * pause it, stop it, or stay. Nothing is asked when nothing runs: an idle
 * session is kept. Stop stops as `confirmSessionSwitch` does.
 */
export const askHowToLeave = createAsyncThunk<
  LeaveAnswer | "stay",
  Exclude<InterruptAction, "stop" | "stopRunning" | "newWindow">,
  ThunkApiType
>("interrupt/askHowToLeave", async (action, { dispatch, getState }) => {
  if (!selectRunningWork(getState())) return "keep";
  if (getState().ui.interruptConfirm) return "stay";
  lastLeave = undefined;
  const confirmed = await openQuestion(
    dispatch,
    action,
    getState().session.id,
    { chooseLeave: true },
  );
  // Set by the answer, which TypeScript cannot see
  const leave = (lastLeave as LeaveAnswer | undefined) ?? "stay";
  lastLeave = undefined;
  if (!confirmed) return "stay";
  if (leave === "stop") await dispatch(stopResponseThunk());
  return leave;
});
