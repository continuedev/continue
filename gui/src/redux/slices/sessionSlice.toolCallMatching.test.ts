import type { ToolCallDelta } from "core";
import {
  type ChatHistoryItemWithMessageId,
  handleStreamingToolCallUpdates,
} from "./sessionSlice";

function stream(...deltas: ToolCallDelta[]) {
  const item: ChatHistoryItemWithMessageId = {
    message: { role: "assistant", content: "", id: "assistant-1" },
    contextItems: [],
  };
  for (const delta of deltas) {
    handleStreamingToolCallUpdates(
      { role: "assistant", content: "", toolCalls: [delta] },
      item,
    );
  }
  return item.toolCallStates;
}

describe("handleStreamingToolCallUpdates", () => {
  it("keeps interleaved argument fragments on their original calls", () => {
    const calls = stream(
      { id: "a", index: 0, function: { name: "read", arguments: '{"path":' } },
      { id: "b", index: 2, function: { name: "read", arguments: '{"path":' } },
      { index: 0, function: { arguments: '"a.txt"}' } },
      { index: 2, function: { arguments: '"b.txt"}' } },
    );

    expect(calls).toMatchObject([
      { toolCallId: "a", parsedArgs: { path: "a.txt" } },
      { toolCallId: "b", parsedArgs: { path: "b.txt" } },
    ]);
  });

  it("keeps a new index separate until its ID arrives", () => {
    const calls = stream(
      { id: "a", index: 0, function: { name: "read" } },
      { index: 1, function: { name: "read", arguments: '{"path":' } },
      { id: "b", index: 1, function: { arguments: '"b.txt"}' } },
    );

    expect(calls).toMatchObject([
      { toolCallId: "a", toolCallIndex: 0 },
      { toolCallId: "b", toolCallIndex: 1, parsedArgs: { path: "b.txt" } },
    ]);
  });

  it("falls back to the last call only if both ID and index are missing", () => {
    const calls = stream(
      { id: "a", index: 0 },
      { id: "b", index: 1 },
      { id: "a", function: { arguments: '{"n":1}' } },
      { function: { arguments: '{"n":2}' } },
    );

    expect(calls).toMatchObject([
      { toolCallId: "a", parsedArgs: { n: 1 } },
      { toolCallId: "b", parsedArgs: { n: 2 } },
    ]);
  });
});
