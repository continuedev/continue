import type { SessionEnvironment } from "core";
import { BuiltInToolNames } from "core/tools/builtIn";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createMockStore, getEmptyRootState } from "../../util/test/mockStore";
import { enqueueMessage } from "../slices/sessionSlice";
import type { RootState } from "../store";
import { resetSessionEnvironmentFreeze } from "./sessionEnvironment";
import { stopResponseThunk } from "./paletteCommands";
import { streamResponseAfterToolCall } from "./streamResponseAfterToolCall";
import { selectTurnBusy } from "./turnWaits";

const ENV = {
  snapshot: { version: 1 },
  detail: "standard",
  strings: { systemLine: "S", toolSentence: "T", firstMessageBlock: "U" },
} as unknown as SessionEnvironment;

vi.mock("../util/getBaseSystemMessage", () => ({
  getBaseSystemMessage: vi.fn(() => "You are a helpful assistant."),
}));

const MODEL = {
  title: "Test model",
  model: "test-model",
  provider: "anthropic",
  underlyingProviderName: "anthropic",
};

function storeAfterTool({ terminal = false }: { terminal?: boolean } = {}) {
  const toolCall = {
    id: "t1",
    type: "function" as const,
    function: {
      name: terminal ? BuiltInToolNames.RunTerminalCommand : "read_file",
      arguments: "{}",
    },
  };
  const state = getEmptyRootState();
  state.session.id = terminal ? "s-stop-bg" : "s-stop-gap";
  state.session.isStreaming = false;
  state.config.config.selectedModelByRole.chat = MODEL;
  state.session.history = [
    {
      message: { id: "u0", role: "user", content: "Read it." },
      contextItems: [],
    },
    {
      message: {
        id: "a0",
        role: "assistant",
        content: "",
        toolCalls: [toolCall],
      },
      contextItems: [],
      toolCallStates: [
        {
          toolCallId: "t1",
          toolCall,
          status: "done",
          parsedArgs: {},
          output: terminal
            ? [
                {
                  name: "Terminal",
                  description: "Terminal command output",
                  content: "ready\n",
                  status: "Command moved to background. It keeps running.",
                },
              ]
            : [{ name: "Result", description: "", content: "ok" }],
        },
      ],
    },
  ] as any;
  return createMockStore(state);
}

function hangRequest(
  store: ReturnType<typeof storeAfterTool>,
  type: "environment/session" | "commands/endNotices",
) {
  let release: () => void = () => {};
  let started = false;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  store.mockIdeMessenger.responseHandlers[type] = (async () => {
    started = true;
    await held;
    return type === "commands/endNotices" ? { ended: [], known: [] } : ENV;
  }) as any;
  return {
    started: () => started,
    release: () => release(),
  };
}

beforeEach(() => {
  resetSessionEnvironmentFreeze();
});

afterEach(() => {
  resetSessionEnvironmentFreeze();
});

describe("Stop after a tool result, before the next request starts", () => {
  it("does not start the next request when Stop lands in that gap", async () => {
    const store = storeAfterTool();
    const env = hangRequest(store, "environment/session");
    const streamChat = vi.spyOn(store.mockIdeMessenger, "llmStreamChat");
    const compile = vi.spyOn(store.mockIdeMessenger, "request");

    const answering = store.dispatch(
      streamResponseAfterToolCall({ toolCallId: "t1" }) as any,
    );
    await vi.waitFor(() => expect(env.started()).toBe(true));

    // The continuation marks the turn busy before the next request starts
    expect((store.getState() as RootState).session.isStreaming).toBe(true);
    expect(selectTurnBusy(store.getState() as RootState)).toBe(true);

    const before = (store.getState() as RootState).session.streamAborter;
    await store.dispatch(stopResponseThunk() as any);
    // abortStream installs a fresh controller; the continuation must still
    // treat the turn as stopped
    expect(before.signal.aborted).toBe(true);
    expect((store.getState() as RootState).session.streamAborter).not.toBe(
      before,
    );
    expect(
      (store.getState() as RootState).session.streamAborter.signal.aborted,
    ).toBe(false);

    env.release();
    await answering;

    expect(streamChat).not.toHaveBeenCalled();
    expect(
      compile.mock.calls.some(([type]) => type === "llm/compileChat"),
    ).toBe(false);
    expect((store.getState() as RootState).session.isStreaming).toBe(false);
  });

  it("pauses the queue and leaves the chips when Stop lands in that gap", async () => {
    const store = storeAfterTool();
    store.dispatch(
      enqueueMessage({
        editorState: {
          type: "doc",
          content: [
            { type: "paragraph", content: [{ type: "text", text: "later" }] },
          ],
        },
        modifiers: { useCodebase: false, noContext: true },
      }),
    );
    const env = hangRequest(store, "environment/session");
    const streamChat = vi.spyOn(store.mockIdeMessenger, "llmStreamChat");

    const answering = store.dispatch(
      streamResponseAfterToolCall({ toolCallId: "t1" }) as any,
    );
    await vi.waitFor(() => expect(env.started()).toBe(true));

    await store.dispatch(stopResponseThunk() as any);
    env.release();
    await answering;

    expect(streamChat).not.toHaveBeenCalled();
    expect((store.getState() as RootState).session.isQueuePaused).toBe(true);
    expect((store.getState() as RootState).session.queuedMessages).toHaveLength(
      1,
    );
    expect(
      (store.getState() as RootState).session.history.filter(
        (item) => item.message.role === "user",
      ),
    ).toHaveLength(1);
  });

  it("does not start the next request after Stop Terminal during a background command", async () => {
    const store = storeAfterTool({ terminal: true });
    const notices = hangRequest(store, "commands/endNotices");
    const streamChat = vi.spyOn(store.mockIdeMessenger, "llmStreamChat");

    const answering = store.dispatch(
      streamResponseAfterToolCall({ toolCallId: "t1" }) as any,
    );
    await vi.waitFor(() => expect(notices.started()).toBe(true));

    expect((store.getState() as RootState).session.isStreaming).toBe(true);
    expect(selectTurnBusy(store.getState() as RootState)).toBe(true);

    await store.dispatch(stopResponseThunk() as any);
    notices.release();
    await answering;

    expect(streamChat).not.toHaveBeenCalled();
    expect((store.getState() as RootState).session.isStreaming).toBe(false);
  });
});
