import { shortChatTitle } from "core/util/attention";
import { useCallback } from "react";
import { useStore } from "react-redux";
import { useAppDispatch } from "../../redux/hooks";
import { withSession } from "../../redux/sessions/scope";
import { selectSessionControls } from "../../redux/sessions/sessionView";
import { stopSession } from "../../redux/sessions/stopSession";
import { setDialogMessage, setShowDialog } from "../../redux/slices/uiSlice";
import type { RootState } from "../../redux/store";
import ConfirmationDialog from "../dialogs/ConfirmationDialog";

/**
 * Archives a chat, which hides it. One that works, waits for the person or is
 * paused without being on screen is stopped first, after a question: its tab
 * goes and its History row is folded away, so nobody would see it go on.
 */
export function useStopBeforeArchive() {
  const dispatch = useAppDispatch();
  const store = useStore<RootState>();
  return useCallback(
    (sessionId: string, title: string, archive: () => Promise<void>) => {
      const goesOn = () =>
        !!store.getState().runtimes.parked[sessionId] &&
        selectSessionControls(store.getState(), sessionId).stop;
      if (!goesOn()) {
        void archive();
        return;
      }
      const stopAndArchive = async () => {
        if (goesOn()) await dispatch(withSession(sessionId, stopSession()));
        await archive();
      };
      dispatch(
        setDialogMessage(
          <ConfirmationDialog
            title="Stop and archive this chat?"
            text={`“${shortChatTitle(title)}” is still working, waiting for you or paused. Archiving stops it. What it did so far is kept, and Resume carries on after you restore it.`}
            confirmText="Stop and archive"
            onConfirm={() => void stopAndArchive()}
          />,
        ),
      );
      dispatch(setShowDialog(true));
    },
    [dispatch, store],
  );
}
