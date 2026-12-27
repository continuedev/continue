// Modified in the "Continue非公式日本語版" fork (© Schwarzemona) - see FORK_CHANGES.md
import { createAsyncThunk } from "@reduxjs/toolkit";

import { releaseEditToolLock } from "../../util/clientTools/editToolQueue";
import {
  cancelToolCall as cancelToolCallAction,
  updateToolCallOutput,
} from "../slices/sessionSlice";
import type { ThunkApiType } from "../store";

import { streamResponseAfterToolCall } from "./streamResponseAfterToolCall";

const DEFAULT_USER_REJECTION_MESSAGE = `ユーザーがツール呼び出しをスキップしました。`;

export const cancelToolCallThunk = createAsyncThunk<
  void,
  { toolCallId: string },
  ThunkApiType
>("chat/cancelToolCall", ({ toolCallId }, { dispatch, getState }) => {
  const state = getState();
  const continueAfterToolRejection =
    state.config.config.ui?.continueAfterToolRejection;

  if (continueAfterToolRejection) {
    // Update tool call output with rejection message
    dispatch(
      updateToolCallOutput({
        toolCallId,
        contextItems: [
          {
            icon: "problems",
            name: "ツール呼び出し拒否",
            description: "ユーザーがツール呼び出しをスキップしました",
            content: DEFAULT_USER_REJECTION_MESSAGE,
            hidden: true,
          },
        ],
      }),
    );
  }

  // Dispatch the actual cancel action
  dispatch(cancelToolCallAction({ toolCallId }));

  // Release the serialized edit tool lock if the call was canceled before or
  // during its apply lifecycle, so queued edit tool calls can proceed
  releaseEditToolLock(toolCallId);

  void dispatch(streamResponseAfterToolCall({ toolCallId }));
});
