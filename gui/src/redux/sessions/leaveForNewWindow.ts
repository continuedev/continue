import {
  confirmSessionSwitch,
  openQuestion,
  selectRunningWork,
} from "../thunks/interruptConfirm";
import { stopResponseThunk } from "../thunks/paletteCommands";
import type { RootState } from "../store";
import { closeRuntime } from "./runtimesSlice";
import { withSession } from "./scope";
import { selectSessionControls } from "./sessionView";
import { stopSession } from "./stopSession";
import { isCompacting, saveAndClose } from "./switch";
import type { AppThunk } from "./thunkType";

/** The chats not on screen that work, wait for the person or are paused */
export function selectBackgroundWork(state: RootState): string[] {
  return Object.values(state.runtimes.parked)
    .filter(
      (runtime) =>
        selectSessionControls(state, runtime.id).stop ||
        // A message held until the person decides about compaction
        !!runtime.compactionHold,
    )
    .map((runtime) => runtime.id);
}

/**
 * "Open in new window" while chats are parked here. The new window takes the
 * extension's messages, so nothing can go on in this panel: the chats that work
 * are named in one question, with the one on screen, and stopped. All of them
 * are saved and closed, because the new window reads them from disk and a copy
 * kept here would be out of date. Resolves false when the person stays.
 */
export const endBackgroundChats =
  (): AppThunk<Promise<boolean>> => async (dispatch, getState) => {
    const state = getState();
    if (selectBackgroundWork(state).length === 0) {
      if (!(await dispatch(confirmSessionSwitch("newSession")).unwrap())) {
        return false;
      }
    } else {
      if (state.ui.interruptConfirm) return false;
      if (!(await openQuestion(dispatch, "newWindow", state.session.id))) {
        return false;
      }
      if (selectRunningWork(getState())) await dispatch(stopResponseThunk());
    }
    const working = new Set(selectBackgroundWork(getState()));
    await Promise.all(
      Object.values(getState().runtimes.parked).map(async (runtime) => {
        const { id } = runtime;
        if (isCompacting(runtime)) {
          // Core is writing the summary into its file: a save would undo it
          dispatch(closeRuntime(id, "The chat moved to a new window"));
          return;
        }
        if (working.has(id)) await dispatch(withSession(id, stopSession()));
        await dispatch(saveAndClose(id, () => true));
      }),
    );
    return true;
  };
