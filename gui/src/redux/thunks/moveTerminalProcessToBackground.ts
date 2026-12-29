// Modified in the "Continue非公式日本語版" fork (© Schwarzemona) - see FORK_CHANGES.md
import { createAsyncThunk } from "@reduxjs/toolkit";
import type { ContextItem } from "core";
import {
  abortStream,
  acceptToolCall,
  updateToolCallOutput,
} from "../slices/sessionSlice";
import type { ThunkApiType } from "../store";
import { findToolCallById } from "../util";
import { streamResponseAfterToolCall } from "./streamResponseAfterToolCall";

/**
 * This thunk is used to move a terminal command to the background
 * when the user clicks the "Move to background" link in the UI
 *
 * Marks the command as visually complete while the process keeps streaming
 * output to the card (the same behaviour as waitForCompletion: false)
 */
export const moveTerminalProcessToBackground = createAsyncThunk<
  void,
  { toolCallId: string },
  ThunkApiType
>(
  "chat/moveTerminalProcessToBackground",
  async ({ toolCallId }, { dispatch, getState, extra }) => {
    // Find the current tool call using utility function
    const state = getState();
    const toolCall = findToolCallById(state.session.history, toolCallId);

    if (!toolCall) {
      console.error("Could not find tool call with ID:", toolCallId);
      return;
    }

    // GUI からの移行時も、LLM へ返すツール応答の本文は ID のみにする
    const status = "コマンドをバックグラウンドへ移動しました。";

    const contextItems: ContextItem[] = [
      {
        name: "端末",
        description: "端末コマンド出力",
        content: toolCallId,
        status,
      },
    ];

    // Abort any existing stream for this tool call
    dispatch(abortStream());

    // Update the tool call output
    dispatch(
      updateToolCallOutput({
        toolCallId,
        contextItems,
      }),
    );

    // core 側を出力保持へ切り替える（UI への配信は続く）
    await extra.ideMessenger.request("process/markAsBackgrounded", {
      toolCallId,
    });

    // Mark the tool call as "done" in the UI
    // This will set isRunning to false in RunTerminalCommand.tsx
    // resolvedOutput を明示するのは、上の await 中にストリーミング partial output へ
    // output が上書きされる競合があるため（LLM へ返す本文は ID+移動 status に固定）
    dispatch(acceptToolCall({ toolCallId, resolvedOutput: contextItems }));

    // Trigger an LLM response about the command being moved to background
    dispatch(updateToolCallOutput({ toolCallId, contextItems }));
    void dispatch(
      streamResponseAfterToolCall({
        toolCallId,
      }),
    );
  },
);
