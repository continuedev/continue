import { createAsyncThunk, unwrapResult } from "@reduxjs/toolkit";

import StreamErrorDialog from "../../pages/gui/StreamError";
import { noteProviderFailure } from "../../util/chatDebugLog";
import { analyzeError } from "../../util/errorAnalysis";
import { classifyRequestFailure } from "../../util/requestFailures";

const OVERLOADED_RETRIES = 3;
const OVERLOADED_DELAY_MS = 2000;

function isCompileChatError(error: unknown): boolean {
  return (
    error instanceof Error &&
    "compileChat" in error &&
    (error as Error & { compileChat?: boolean }).compileChat === true
  );
}

import { selectSelectedChatModel } from "../slices/configSlice";
import {
  clearDanglingMessages,
  endRetryWait,
  recordRequestFailure,
  setQueuePaused,
  setSteeredMessages,
  startRetryWait,
} from "../slices/sessionSlice";
import { setDialogMessage, setShowDialog } from "../slices/uiSlice";
import { isPaused, reachPause } from "../sessions/runControl";
import { ThunkApiType } from "../store";
import { cancelStream } from "./cancelStream";
import { recoverFromCapacityOverflow } from "./capacityRecovery";
import { saveCurrentSession } from "./session";
import { streamNormalInput } from "./streamNormalInput";
import { waitForResume, waitToRetry } from "./turnWaits";

export const streamThunkWrapper = createAsyncThunk<
  void,
  () => Promise<void>,
  ThunkApiType
>("chat/streamWrapper", async (firstRun, { dispatch, getState, extra }) => {
  let runStream = firstRun;
  for (let attempt = 0; attempt <= OVERLOADED_RETRIES; attempt++) {
    try {
      await runStream();
      const state = getState();
      if (!state.session.isInEdit) {
        await dispatch(
          saveCurrentSession({
            openNewSession: false,
            generateTitle: true,
          }),
        );
      }
      return;
    } catch (e) {
      // Get the selected model from the state for error analysis
      const state = getState();
      const selectedModel = selectSelectedChatModel(state);
      const { message, statusCode } = analyzeError(e, selectedModel);

      // Every failed attempt is noted for the session, including the ones
      // retried below. A request the user stopped is not a failure.
      const kind = classifyRequestFailure(message, statusCode);
      if (!isCompileChatError(e)) {
        noteProviderFailure(message);
      }
      // The server had no room for the conversation: it is compacted and
      // sent again, once per turn (capacityRecovery.ts)
      const capacity =
        kind === "capacity" && !isCompileChatError(e)
          ? await recoverFromCapacityOverflow({
              dispatch,
              getState,
              extra,
              message,
            })
          : undefined;
      if (kind && selectedModel) {
        dispatch(
          recordRequestFailure({
            at: Date.now(),
            mode: state.session.mode,
            provider: selectedModel.provider,
            model: selectedModel.model,
            kind,
            ...(statusCode !== undefined && { status: statusCode }),
            ...capacity?.failure,
          }),
        );
      }
      if (capacity?.kind === "retry") {
        // The compacted conversation goes out from the history as it now
        // stands. The caller's own steps (adding the message, the tool
        // result) already ran and must not run twice. Not counted against
        // the overload retries; capacityRecovery allows one per turn.
        runStream = async () => {
          unwrapResult(await dispatch(streamNormalInput({})));
        };
        attempt--;
        continue;
      }
      if (capacity?.kind === "stopped") {
        // Stop during the compaction ended the turn as Stop does
        if (!getState().session.isInEdit) {
          await dispatch(
            saveCurrentSession({ openNewSession: false, generateTitle: false }),
          );
        }
        return;
      }

      // The same reading of the error as the failure record above: the
      // status, the word "overloaded", or 529 standing alone. Digits that
      // only contain 529 (a token count, say) are not an overload.
      const shouldRetry = kind === "overloaded" && attempt < OVERLOADED_RETRIES;

      if (shouldRetry) {
        // cancelStream pauses the message queue as if the user stopped; a
        // retry is not a stop, so put the queue back as it was
        const wasQueuePaused = getState().session.isQueuePaused;
        const steeredIds = (getState().session.queuedMessages ?? [])
          .filter((m) => m.steer)
          .map((m) => m.id);
        // The message stays in the transcript while the wait is counted down
        await dispatch(cancelStream({ loop: "keep", keepMessages: true }));
        dispatch(setQueuePaused(wasQueuePaused));
        dispatch(setSteeredMessages(steeredIds));
        const delayMs = OVERLOADED_DELAY_MS * 2 ** attempt;
        dispatch(
          startRetryWait({
            attempt: attempt + 1,
            of: OVERLOADED_RETRIES,
            reason: "server overloaded",
            waitMs: delayMs,
          }),
        );
        const { id, streamAborter } = getState().session;
        const { signal } = streamAborter;
        let next = await waitToRetry(id, signal, delayMs);
        // A pause holds the request here and not at the boundary the others stop
        // at: `runStream` also adds the person's message. That stays in the
        // transcript meanwhile, as during the wait
        while (next === "send" && isPaused(getState().session)) {
          dispatch(reachPause({ at: Date.now(), resumeAs: "retry" }));
          next = await waitForResume(id, signal);
        }
        // Stop (or a new session) already ended the turn
        if (next === "stopped") {
          const after = getState().session;
          if (after.id === id && !after.isInEdit) {
            await dispatch(
              saveCurrentSession({
                openNewSession: false,
                generateTitle: false,
              }),
            );
          }
          return;
        }
        dispatch(endRetryWait());
        dispatch(clearDanglingMessages("retry"));
      } else {
        await dispatch(cancelStream({ loop: "error", detail: message }));
        dispatch(
          setDialogMessage(
            <StreamErrorDialog
              error={e}
              sessionId={getState().session.id}
              {...(capacity?.kind === "show" && { detail: capacity.detail })}
            />,
          ),
        );
        dispatch(setShowDialog(true));

        // A failed turn is saved too, so the request and whatever was
        // answered before the failure are on disk for Resume. Cheap now that
        // a session file holds no prompts (core/util/promptLogs).
        if (!getState().session.isInEdit) {
          await dispatch(
            saveCurrentSession({
              openNewSession: false,
              generateTitle: false,
            }),
          );
        }
        return;
      }
    }
  }
});
