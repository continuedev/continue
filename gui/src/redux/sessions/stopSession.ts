import {
  selectCurrentToolCalls,
  selectPendingToolCalls,
} from "../selectors/selectToolCalls";
import {
  clearQueuedMessagesSendRequest,
  setQueuePaused,
} from "../slices/sessionSlice";
import { cancelStream } from "../thunks/cancelStream";
import { stopLoopThunk } from "../thunks/loop";
import { stopResponseThunk } from "../thunks/paletteCommands";
import { saveCurrentSession } from "../thunks/session";
import { selectTurnBusy } from "../thunks/turnWaits";
import { clearPause, isPaused } from "./runControl";
import type { AppThunk } from "./thunkType";

/**
 * Stop from a tab's or a row's menu, for the session it runs under
 * (`withSession`): everything that is going on or held in it ends. As the Stop
 * button does, the reply keeps what it wrote and Resume can carry on. Beyond
 * that button it ends what no reply is streaming for: a call that waits for
 * approval, a paused turn, a loop between steps, queued messages.
 */
export const stopSession =
  (): AppThunk<Promise<void>> => async (dispatch, getState) => {
    const wasBusy = selectTurnBusy(getState());
    const hadCalls = selectCurrentToolCalls(getState()).some(
      (c) => c.status === "calling",
    );
    await dispatch(stopResponseThunk());
    const heldTurn =
      isPaused(getState().session) && !!getState().session.run?.resumeAs;
    if (
      selectPendingToolCalls(getState()).length > 0 ||
      heldTurn ||
      // A tool that ended with Stop must not start the next request
      (hadCalls && !wasBusy)
    ) {
      await dispatch(cancelStream());
    }
    const { loop, queuedMessages, isInEdit, history } = getState().session;
    if (loop && loop.status !== "stopped") await dispatch(stopLoopThunk());
    dispatch(clearQueuedMessagesSendRequest());
    if (queuedMessages?.length) dispatch(setQueuePaused(true));
    dispatch(clearPause());
    if (!isInEdit && history.length > 0) {
      await dispatch(
        saveCurrentSession({ openNewSession: false, generateTitle: false }),
      );
    }
  };
