import { createAsyncThunk } from "@reduxjs/toolkit";
import { noteStreamCancelled } from "../../util/chatDebugLog";
import {
  abortStream,
  clearDanglingMessages,
  endRetryWait,
  setInactive,
  setQueuePaused,
  setSteeredMessages,
} from "../slices/sessionSlice";
import { interruptLoop, stopLoop } from "core/util/loopMode";
import { abortLoopWorkers } from "../../util/subagents/loopWorkers";
import { ThunkApiType } from "../store";
import { commitLoop } from "../util/loopCommit";

/**
 * What this cancel means for Loop mode. Without options it is the person's
 * Stop. keep: the request is being retried, or the run was ended on purpose,
 * so the loop carries on. error: the request failed for good.
 */
export interface CancelStreamOptions {
  loop?: "keep" | "error";
  detail?: string;
  /** The history is left as it is: a retry drops the reply when it sends */
  keepMessages?: boolean;
}

export const cancelStream = createAsyncThunk<
  void,
  CancelStreamOptions | undefined,
  ThunkApiType
>("chat/cancelStream", async (options, { dispatch, extra, getState }) => {
  noteStreamCancelled(
    options?.loop === "keep"
      ? "retry"
      : options?.loop === "error"
        ? "error"
        : "stopped",
  );
  // Stopped before the person's message was added: the history holds only
  // earlier turns, which this Stop must not mark or trim
  const { preparing } = getState().session;
  const nothingAdded = !!preparing && !preparing.messageAdded;
  dispatch(setInactive());
  if (getState().session.retryNotice?.local) dispatch(endRetryWait());
  dispatch(abortStream());
  // Whoever stopped the agent decides what to send next
  if (getState().session.queuedMessages?.length) {
    dispatch(setQueuePaused(true));
    dispatch(setSteeredMessages([]));
  }

  // Stop during Loop mode stops the loop too; the item goes back to pending.
  // A wave's workers are ended with it: this session's only.
  const { loop, id: sessionId } = getState().session;
  if (loop?.parallel?.length && options?.loop !== "keep") {
    abortLoopWorkers(undefined, sessionId);
  }
  if ((loop?.current || loop?.parallel?.length) && options?.loop !== "keep") {
    commitLoop(
      dispatch,
      getState,
      options?.loop === "error"
        ? stopLoop(
            loop,
            "error",
            `The model request failed: ${options.detail ?? "unknown error"}`,
          )
        : interruptLoop(loop),
    );
  }

  // Clear any dangling incomplete tool calls, thinking messages, etc. A retry
  // or a run ended on purpose carries on, so only Stop and a failure mark the
  // turn for Resume.
  if (options?.keepMessages || nothingAdded) return;
  dispatch(
    clearDanglingMessages(
      options?.loop === "keep"
        ? undefined
        : options?.loop === "error"
          ? "failed"
          : "stopped",
    ),
  );
});

/**
 * End the model's reply where it is, keeping what it already wrote, as Stop
 * does, but leave the queue alone: "Steer now" sends the next message itself.
 * The running stream thunk sees its aborter fired and returns.
 */
export const interruptStream = createAsyncThunk<void, undefined, ThunkApiType>(
  "chat/interruptStream",
  async (_, { dispatch }) => {
    noteStreamCancelled("steer");
    dispatch(setInactive());
    dispatch(abortStream());
    // "steered": the person's message and any thought stay, and nothing is
    // marked for Resume. A bare clearDanglingMessages() is a retry, which drops
    // the message so it can be sent again, and is wrong here.
    dispatch(clearDanglingMessages("steered"));
  },
);
