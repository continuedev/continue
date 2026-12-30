import { shallowEqual } from "react-redux";
import { useEffect } from "react";
import FeedbackDialog from "../components/dialogs/FeedbackDialog";
import { useParkedToolTimers } from "../components/mainInput/Lump/LumpToolbar/useToolTimers";
import { useAppDispatch, useAppSelector } from "../redux/hooks";
import { mayStartRequest } from "../redux/sessions/runControl";
import { selectLiveRuntimeIds, selectRuntime } from "../redux/sessions/scope";
import { setDialogMessage, setShowDialog } from "../redux/slices/uiSlice";
import type { AppDispatch } from "../redux/store";
import { sendQueuedSessionMessages } from "../redux/thunks/sendSessionInput";
import { getLocalStorage, setLocalStorage } from "../util/localStorage";
import { useLoopDriver } from "./useLoopDriver";

/**
 * Counts one message the person sent, and asks for feedback at the 300th. The
 * count is kept per install, not per session.
 */
export function countMainTextEntry(dispatch: AppDispatch) {
  const currentCount = getLocalStorage("mainTextEntryCounter");
  if (currentCount) {
    setLocalStorage("mainTextEntryCounter", currentCount + 1);
    if (currentCount === 300) {
      dispatch(setDialogMessage(<FeedbackDialog />));
      dispatch(setShowDialog(true));
    }
  } else {
    setLocalStorage("mainTextEntryCounter", 1);
  }
}

/**
 * Sends the messages queued in a session at the end of its turn. The turn end
 * asks for it (`requestQueuedMessagesSend`); this is what answers, and it
 * answers for the session whose turn ended, shown or not.
 */
function useQueueDriver(sessionId: string, onNoModel?: () => void) {
  const dispatch = useAppDispatch();
  const isQueueSendRequested = useAppSelector(
    (state) => !!selectRuntime(state, sessionId)?.isQueueSendRequested,
  );
  const isStreaming = useAppSelector(
    (state) => !!selectRuntime(state, sessionId)?.isStreaming,
  );
  // Paused (runControl.ts): the queue waits for Resume, which asks again
  const paused = useAppSelector((state) => {
    const runtime = selectRuntime(state, sessionId);
    return !!runtime && !mayStartRequest(runtime);
  });

  useEffect(() => {
    if (!isQueueSendRequested || isStreaming || paused) return;
    const outcome = dispatch(sendQueuedSessionMessages(sessionId));
    if (outcome === "no-model") onNoModel?.();
    else if (outcome === "sent" || outcome === "edit-sent") {
      countMainTextEntry(dispatch);
    }
  }, [
    isQueueSendRequested,
    isStreaming,
    paused,
    sessionId,
    dispatch,
    onNoModel,
  ]);
}

/**
 * Everything that has to go on for one session without anyone looking at it:
 * the queue sends at the turn end, the Loop takes its next step, a decision
 * timer on a waiting ask runs out. Each of them used to be an effect of the
 * screen that shows the session, so a session that was not on screen stopped.
 */
export function useRuntimeDriver(
  sessionId: string,
  { shown, onNoModel }: { shown: boolean; onNoModel?: () => void },
) {
  useQueueDriver(sessionId, shown ? onNoModel : undefined);
  useLoopDriver(sessionId);
  // The toolbar runs the timers of the session that is shown
  useParkedToolTimers(sessionId, !shown);
}

function RuntimeDriver(props: {
  sessionId: string;
  shown: boolean;
  onNoModel?: () => void;
}) {
  useRuntimeDriver(props.sessionId, props);
  return null;
}

/**
 * One driver for each live session: the one on screen and every parked one.
 * A driver is keyed by its session, so it keeps its state when the session
 * goes from shown to parked and back, and is dropped when the session closes.
 *
 * Mounted once at a time: by the chat page for every live session, and by the
 * layout for the `parkedOnly` ones on every other page. There the session that
 * the chat would show waits for the chat page, as it always did. `onNoModel` is
 * told when a queued message of the shown session found no model to send to.
 */
export function RuntimeDrivers({
  onNoModel,
  parkedOnly = false,
}: {
  onNoModel?: () => void;
  parkedOnly?: boolean;
}) {
  const live = useAppSelector(selectLiveRuntimeIds, shallowEqual);
  const shownId = useAppSelector((state) => state.session.id);
  const ids = parkedOnly ? live.filter((id) => id !== shownId) : live;
  return (
    <>
      {ids.map((id) => (
        <RuntimeDriver
          key={id}
          sessionId={id}
          shown={id === shownId}
          onNoModel={onNoModel}
        />
      ))}
    </>
  );
}
