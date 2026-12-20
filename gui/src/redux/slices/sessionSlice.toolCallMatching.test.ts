import { ChatMessage, ToolCallState } from "core";
import {
  ChatHistoryItemWithMessageId,
  handleStreamingToolCallUpdates,
} from "./sessionSlice";

function toolCallState(id: string, index: number): ToolCallState {
  return {
    status: "generating",
    toolCallId: id,
    toolCallIndex: index,
    toolCall: {
      id,
      type: "function",
      function: { name: "read_file", arguments: "" },
    },
    parsedArgs: {},
  };
}

describe("handleStreamingToolCallUpdates", () => {
  it("should append argument fragments to the tool call with the matching index", () => {
    const lastItem: ChatHistoryItemWithMessageId = {
      message: {
        role: "assistant",
        content: "",
        id: "assistant-1",
      } as ChatMessage & { id: string },
      contextItems: [],
      toolCallStates: [toolCallState("call_a", 0), toolCallState("call_b", 1)],
    };

    handleStreamingToolCallUpdates(
      {
        role: "assistant",
        content: "",
        toolCalls: [{ index: 0, function: { arguments: '{"path":"a.txt"}' } }],
      } as ChatMessage,
      lastItem,
    );

    expect(lastItem.toolCallStates?.[0].toolCall.function.arguments).toBe(
      '{"path":"a.txt"}',
    );
    expect(lastItem.toolCallStates?.[1].toolCall.function.arguments).toBe("");
  });
});
