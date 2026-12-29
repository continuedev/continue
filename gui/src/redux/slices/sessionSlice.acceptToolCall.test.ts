// File name: sessionSlice.acceptToolCall.test.ts
// © 2026 Schwarzemona All rights reserved.
import type { AssistantChatMessage, ContextItem, ToolCallState } from "core";
import { describe, expect, test } from "vitest";
import {
  acceptToolCall,
  sessionSlice,
  updateToolCallOutput,
  type ChatHistoryItemWithMessageId,
} from "./sessionSlice";

const TOOL_CALL_ID = "terminal-call-1";

const terminalItem = (content: string, status?: string): ContextItem => ({
  name: "端末",
  description: "端末コマンド出力",
  content,
  ...(status !== undefined ? { status } : {}),
});

const createToolCallState = (output?: ContextItem[]): ToolCallState => ({
  toolCallId: TOOL_CALL_ID,
  toolCall: {
    id: TOOL_CALL_ID,
    type: "function",
    function: {
      name: "run_terminal_command",
      arguments: '{"command": "sleep 10", "waitForCompletion": false}',
    },
  },
  status: "calling",
  parsedArgs: {},
  output,
});

const createState = (toolCallState: ToolCallState) => {
  const initialState = sessionSlice.getInitialState();
  const assistantMessage: AssistantChatMessage & { id: string } = {
    role: "assistant",
    id: "assistant-message-1",
    content: "",
    toolCalls: [toolCallState.toolCall],
  };
  const history: ChatHistoryItemWithMessageId[] = [
    {
      message: assistantMessage,
      contextItems: [],
      toolCallStates: [toolCallState],
    },
  ];
  return {
    ...initialState,
    history,
  };
};

describe("sessionSlice acceptToolCall resolvedOutput snapshot", () => {
  test("resolve 時の output を resolvedOutput にスナップショットする", () => {
    const resolveResult = [terminalItem(TOOL_CALL_ID, "実行中")];
    let state = createState(createToolCallState(resolveResult));

    state = sessionSlice.reducer(
      state,
      acceptToolCall({ toolCallId: TOOL_CALL_ID }),
    );

    const tcs = state.history[0]?.toolCallStates?.[0];
    expect(tcs?.status).toBe("done");
    expect(tcs?.resolvedOutput).toEqual(resolveResult);
  });

  test("accept 後の partial output は output のみ更新し resolvedOutput は不変", () => {
    const resolveResult = [terminalItem(TOOL_CALL_ID, "実行中")];
    const streamed = [
      terminalItem("complete output", "\nバックグラウンド処理完了"),
    ];
    let state = createState(createToolCallState(resolveResult));

    state = sessionSlice.reducer(
      state,
      acceptToolCall({ toolCallId: TOOL_CALL_ID }),
    );
    state = sessionSlice.reducer(
      state,
      updateToolCallOutput({
        toolCallId: TOOL_CALL_ID,
        contextItems: streamed,
      }),
    );

    const tcs = state.history[0]?.toolCallStates?.[0];
    // UI 側 output は上書きされる
    expect(tcs?.output).toEqual(streamed);
    // LLM 用スナップショットは resolve 時のまま
    expect(tcs?.resolvedOutput).toEqual(resolveResult);
  });

  test("resolvedOutput 明示指定は現在の output より優先される", () => {
    const streamedOverwrite = [terminalItem("await 中に流れ込んだ出力")];
    const moveResponse = [
      terminalItem(TOOL_CALL_ID, "コマンドをバックグラウンドへ移動しました。"),
    ];
    let state = createState(createToolCallState(streamedOverwrite));

    state = sessionSlice.reducer(
      state,
      acceptToolCall({
        toolCallId: TOOL_CALL_ID,
        resolvedOutput: moveResponse,
      }),
    );

    const tcs = state.history[0]?.toolCallStates?.[0];
    expect(tcs?.resolvedOutput).toEqual(moveResponse);
  });

  test("2 回目の acceptToolCall は既存の resolvedOutput を上書きしない", () => {
    const first = [terminalItem(TOOL_CALL_ID, "実行中")];
    let state = createState(createToolCallState(first));

    state = sessionSlice.reducer(
      state,
      acceptToolCall({ toolCallId: TOOL_CALL_ID }),
    );
    state = sessionSlice.reducer(
      state,
      updateToolCallOutput({
        toolCallId: TOOL_CALL_ID,
        contextItems: [terminalItem("後続出力")],
      }),
    );
    state = sessionSlice.reducer(
      state,
      acceptToolCall({
        toolCallId: TOOL_CALL_ID,
        resolvedOutput: [terminalItem("再指定")],
      }),
    );

    const tcs = state.history[0]?.toolCallStates?.[0];
    expect(tcs?.resolvedOutput).toEqual(first);
  });
});
