import { BuiltInToolNames } from "core/tools/builtIn";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createMockStore, getEmptyRootState } from "../../util/test/mockStore";
import { RootState } from "../store";

const streamAfter = vi.hoisted(() =>
  vi.fn(() => ({ type: "mock/streamAfter" })),
);
vi.mock("./streamResponseAfterToolCall", () => ({
  streamResponseAfterToolCall: streamAfter,
}));

import { moveTerminalProcessToBackground } from "./moveTerminalProcessToBackground";

function storeWithRunningTerminal() {
  const state = getEmptyRootState();
  state.session.isStreaming = true;
  state.session.history = [
    {
      message: { id: "u1", role: "user", content: "run it" },
      contextItems: [],
    },
    {
      message: { id: "a1", role: "assistant", content: "" },
      contextItems: [],
      toolCallStates: [
        {
          toolCallId: "t1",
          status: "calling",
          parsedArgs: { command: "npm run dev" },
          toolCall: {
            id: "t1",
            type: "function",
            function: {
              name: BuiltInToolNames.RunTerminalCommand,
              arguments: '{"command":"npm run dev"}',
            },
          },
          output: [
            {
              name: "Terminal",
              description: "Terminal command output",
              content: "ready on :3000\n",
              status: "",
              commandOutput: { id: "cmd-1" },
            },
          ],
        },
      ],
    },
  ] as never;
  return createMockStore(state);
}

const call = (store: { getState: () => unknown }) =>
  (store.getState() as RootState).session.history[1].toolCallStates![0];

describe("moveTerminalProcessToBackground", () => {
  beforeEach(() => {
    streamAfter.mockClear();
  });

  it("does not abort the stream or start a second one", async () => {
    const store = storeWithRunningTerminal();
    const request = vi.spyOn(store.mockIdeMessenger, "request");
    store.mockIdeMessenger.responseHandlers["process/markAsBackgrounded"] =
      async () => undefined as never;

    await store.dispatch(
      moveTerminalProcessToBackground({ toolCallId: "t1" }) as never,
    );

    expect(request).toHaveBeenCalledWith("process/markAsBackgrounded", {
      toolCallId: "t1",
    });
    expect(call(store).status).toBe("done");
    expect(call(store).output?.[0].content).toContain("ready on :3000");
    expect(call(store).output?.[0].status).toMatch(/moved to background/);

    const types = store
      .getActions()
      .map((action: { type: string }) => action.type);
    expect(types).not.toContain("session/abortStream");
    expect(streamAfter).not.toHaveBeenCalled();
    expect(
      types.some((type: string) =>
        type.includes("streamResponseAfterToolCall"),
      ),
    ).toBe(false);
  });
});
