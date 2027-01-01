import { describe, expect, it } from "vitest";
import {
  clearToolCallArguments,
  renameToolCall,
  sessionSlice,
} from "./sessionSlice";

const CUT = '{"filepath": "a.ts", "contents": "abc';

function withCall(raw: string) {
  const toolCall = {
    id: "c1",
    type: "function" as const,
    function: { name: "create_new_file", arguments: raw },
  };
  return {
    ...sessionSlice.getInitialState(),
    history: [
      {
        message: {
          id: "m1",
          role: "assistant" as const,
          content: "",
          toolCalls: [{ ...toolCall, function: { ...toolCall.function } }],
        },
        contextItems: [],
        toolCallStates: [
          {
            toolCallId: "c1",
            status: "generated" as const,
            toolCall,
            parsedArgs: { filepath: "a.ts", contents: "abc" },
          },
        ],
      },
    ],
  };
}

describe("what the model sent, kept for the Arguments view", () => {
  it("is kept when a cut-off call's arguments are emptied, and is not in the message that is sent back", () => {
    const state = sessionSlice.reducer(
      withCall(CUT) as any,
      clearToolCallArguments({ toolCallId: "c1" }),
    );
    const item = state.history[0];
    const call = item.toolCallStates![0];
    expect(call.toolCall.function.arguments).toBe("{}");
    expect(call.sentArguments).toBe(CUT);
    expect(JSON.stringify(item.message)).not.toContain("abc");
  });

  it("is kept when a call is bound to another tool with other arguments", () => {
    const sent = '{"file_path":"a.ts"}';
    const state = sessionSlice.reducer(
      withCall(sent) as any,
      renameToolCall({
        toolCallId: "c1",
        name: "read_file",
        args: { filepath: "a.ts" },
      }),
    );
    const call = state.history[0].toolCallStates![0];
    expect(call.toolCall.function.arguments).toBe('{"filepath":"a.ts"}');
    expect(call.sentArguments).toBe(sent);
  });

  it("is not set when the binding leaves the arguments as they were", () => {
    const sent = '{"filepath":"a.ts"}';
    const state = sessionSlice.reducer(
      withCall(sent) as any,
      renameToolCall({
        toolCallId: "c1",
        name: "read_file",
        args: { filepath: "a.ts" },
      }),
    );
    expect(state.history[0].toolCallStates![0].sentArguments).toBeUndefined();
  });
});
