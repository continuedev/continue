// Modified in the "Continue非公式日本語版" fork (© Schwarzemona) - see FORK_CHANGES.md
import { createAsyncThunk, unwrapResult } from "@reduxjs/toolkit";
import type { ContextItem, McpUiState } from "core";
import {
  CLIENT_TOOLS_IMPLS,
  INTERACTIVE_CLIENT_TOOLS,
  type BuiltInToolNames,
} from "core/tools/builtIn";
import { ContinueError, ContinueErrorReason } from "core/util/errors";

import { callClientTool } from "../../util/clientTools/callClientTool";
import {
  acquireEditToolLock,
  releaseEditToolLock,
} from "../../util/clientTools/editToolQueue";
import { selectSelectedChatModel } from "../slices/configSlice";
import {
  acceptToolCall,
  errorToolCall,
  setInactive,
  setToolCallCalling,
  updateToolCallOutput,
} from "../slices/sessionSlice";
import type { ThunkApiType } from "../store";
import { findToolCallById } from "../util";
import { streamResponseAfterToolCall } from "./streamResponseAfterToolCall";

export const callToolById = createAsyncThunk<
  void,
  { toolCallId: string; isAutoApproved?: boolean; depth?: number },
  ThunkApiType
>("chat/callTool", async (inputs, { dispatch, extra, getState }) => {
  const { toolCallId, depth = 0 } = inputs;

  const state = getState();
  const toolCallState = findToolCallById(state.session.history, toolCallId);
  if (!toolCallState) {
    console.warn(`Tool call with ID ${toolCallId} not found`);
    return;
  }

  if (toolCallState.status !== "generated") {
    return;
  }

  const selectedChatModel = selectSelectedChatModel(state);

  if (!selectedChatModel) {
    throw new Error("モデルが選択されていません");
  }

  dispatch(
    setToolCallCalling({
      toolCallId,
    }),
  );

  let output: ContextItem[] | undefined;
  let mcpUiState: McpUiState | undefined = undefined;
  let error: ContinueError | undefined;
  let streamResponse: boolean;

  // Serialize edit tools across concurrent tool calls so that each call reads
  // the file contents after the previous edit's apply lifecycle has fully
  // completed. The lock is released in handleApplyStateUpdate on "closed",
  // in cancelToolCallThunk, or here when the tool responds immediately.
  const isClientEditTool = CLIENT_TOOLS_IMPLS.some(
    (toolName) =>
      toolName ===
      // 組み込みツール名との比較は enum 同士に絞る（LLM 応答由来のツール名は string）。
      (toolCallState.toolCall.function.name as BuiltInToolNames),
  );
  // ask_question など、編集ロック対象にならないクライアントツールもクライアント側実行に含める。
  const isClientTool =
    isClientEditTool ||
    INTERACTIVE_CLIENT_TOOLS.includes(
      toolCallState.toolCall.function.name as BuiltInToolNames,
    );
  let editLockHeld = false;
  if (isClientEditTool) {
    await acquireEditToolLock(toolCallId);
    editLockHeld = true;
    const currentToolCallState = findToolCallById(
      getState().session.history,
      toolCallId,
    );
    if (currentToolCallState?.status !== "calling") {
      // The tool call was canceled while waiting in the queue
      releaseEditToolLock(toolCallId);
      return;
    }
  }

  // IMPORTANT:
  // Errors that occur while calling tool call implementations
  // Are caught and passed in output as context items
  // Errors that occur outside specifically calling the tool
  // Should not be caught here - should be handled as normal stream errors
  if (isClientTool) {
    // Tool is called on client side
    const {
      output: clientToolOutput,
      respondImmediately,
      error: clientToolError,
    } = await callClientTool(toolCallState, {
      dispatch,
      ideMessenger: extra.ideMessenger,
      getState,
    });
    output = clientToolOutput;
    error = clientToolError;
    streamResponse = respondImmediately;
  } else {
    // Tool is called on core side
    const result = await extra.ideMessenger.request("tools/call", {
      toolCall: toolCallState.toolCall,
    });
    if (result.status === "error") {
      throw new Error(result.error);
    } else {
      output = result.content.contextItems;
      mcpUiState = result.content.mcpUiState;
      error = result.content.errorMessage
        ? new ContinueError(
            result.content.errorReason || ContinueErrorReason.Unspecified,
            result.content.errorMessage,
          )
        : undefined;
    }
    streamResponse = true;
  }

  if (error) {
    dispatch(
      updateToolCallOutput({
        toolCallId,
        contextItems: [
          {
            icon: "problems",
            name: "ツール呼び出しエラー",
            description: "ツール呼び出しに失敗しました",
            content: `${toolCallState.toolCall.function.name}の呼び出しに失敗: ${error.message}`,
            hidden: false,
          },
        ],
      }),
    );
  } else if (output?.length) {
    dispatch(
      updateToolCallOutput({
        toolCallId,
        contextItems: output,
        mcpUiState,
      }),
    );
  }

  if (streamResponse) {
    if (editLockHeld) {
      releaseEditToolLock(toolCallId);
    }
    if (error) {
      dispatch(
        errorToolCall({
          toolCallId,
        }),
      );
    } else {
      dispatch(
        acceptToolCall({
          toolCallId,
        }),
      );
    }

    // Send to the LLM to continue the conversation
    const wrapped = await dispatch(
      streamResponseAfterToolCall({
        toolCallId,
        depth: depth + 1,
      }),
    );
    unwrapResult(wrapped);
  } else {
    dispatch(setInactive());
  }
});
