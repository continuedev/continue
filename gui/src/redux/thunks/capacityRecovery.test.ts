import { createAsyncThunk } from "@reduxjs/toolkit";
import type { ChatHistoryItem, ModelDescription } from "core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MockIdeMessenger } from "../../context/MockIdeMessenger";
import { createMockStore, getEmptyRootState } from "../../util/test/mockStore";
import { classifyRequestFailure } from "../../util/requestFailures";
import sessionReducer, {
  discardPartialReply,
  newSession,
} from "../slices/sessionSlice";
import type { RootState } from "../store";
import { resetCapacityRetries } from "./capacityRecovery";
import { cancelStream } from "./cancelStream";
import { streamThunkWrapper } from "./streamThunkWrapper";

vi.mock("../util/getBaseSystemMessage", () => ({
  getBaseSystemMessage: vi.fn(() => "You are a helpful assistant."),
}));

const BASALT =
  "Error streaming response: the KV pool had no room for this conversation to grow while every running request waited for room; the conversation is kept, so asking again continues it";

/** What the retried request saw, and how it ends: a function per call. */
const sent: ChatHistoryItem[][] = [];
let nextRequest: () => void = () => {};
vi.mock("./streamNormalInput", () => ({
  streamNormalInput: createAsyncThunk(
    "chat/streamNormalInput",
    async (_: unknown, { getState }) => {
      sent.push((getState() as RootState).session.history);
      nextRequest();
    },
  ),
}));

afterEach(() => {
  sent.length = 0;
  nextRequest = () => {};
  resetCapacityRetries();
});

const basalt: ModelDescription = {
  title: "Local on Basalt",
  model: "local-model",
  provider: "openai",
  underlyingProviderName: "openai",
  apiBase: "http://127.0.0.1:8088/v1",
  contextLength: 100_000,
};

const toolCall = (id: string) => ({
  id,
  type: "function" as const,
  function: { name: "read_file", arguments: "{}" },
});

/**
 * An agent loop of `rounds` tool rounds of about 4k tokens each (about 62%
 * of the 100k window at 15: compaction has not started), then the reply that
 * the server cut off: some text and a tool call still being written.
 */
function failingTurn(rounds: number, model: ModelDescription = basalt) {
  const state = getEmptyRootState();
  state.session.id = "s1";
  state.session.mode = "agent";
  state.session.isStreaming = true;
  const history: any[] = [
    {
      message: { id: "u0", role: "user", content: "Fix the failing tests." },
      contextItems: [],
    },
  ];
  for (let r = 0; r < rounds; r++) {
    const id = `c${r}`;
    history.push(
      {
        message: {
          id: `a${r}`,
          role: "assistant",
          content: "",
          toolCalls: [toolCall(id)],
        },
        contextItems: [],
        toolCallStates: [
          {
            toolCallId: id,
            toolCall: toolCall(id),
            status: "done",
            parsedArgs: {},
            output: [
              {
                name: "file",
                description: "file",
                content: `${r} ${"r".repeat(16_000)}`,
              },
            ],
          },
        ],
      },
      {
        message: {
          id: `t${r}`,
          role: "tool",
          content: `${r} ${"r".repeat(16_000)}`,
          toolCallId: id,
        },
        contextItems: [],
      },
    );
  }
  history.push({
    message: {
      id: "partial",
      role: "assistant",
      content: "Now I will read the next file",
      toolCalls: [toolCall("cut")],
    },
    contextItems: [],
    toolCallStates: [
      {
        toolCallId: "cut",
        toolCall: toolCall("cut"),
        status: "generating",
        parsedArgs: {},
      },
    ],
  });
  state.session.history = history;
  state.config.config = {
    ...state.config.config,
    selectedModelByRole: {
      ...state.config.config.selectedModelByRole,
      chat: model,
    },
  };

  const messenger = new MockIdeMessenger();
  const store = createMockStore(state, messenger);
  vi.spyOn(messenger, "post").mockImplementation((() => {}) as any);
  const recorded: any[] = [];
  messenger.responseHandlers["llm/recordCapacityOverflow"] = (async (
    data: any,
  ) => {
    recorded.push(data);
    const limit = Math.floor(data.positions * 0.9);
    return { limit, contextLength: Math.min(100_000, limit) };
  }) as any;
  const summaries: any[] = [];
  let summarize = async (): Promise<unknown> => ({
    summary: "The loop read the tests and fixed two of them.",
  });
  messenger.responseHandlers["conversation/summarize"] = (async (data: any) => {
    summaries.push(data);
    return summarize();
  }) as any;
  messenger.responseHandlers["history/save"] = (async () => undefined) as any;
  const cleared: any[] = [];
  messenger.responseHandlers["llm/clearCapacityLimit"] = (async (data: any) => {
    cleared.push(data);
    return true;
  }) as any;
  const getState = () => store.getState() as RootState;
  const run = (fn: () => Promise<void>) =>
    store.dispatch(streamThunkWrapper(fn) as any) as unknown as Promise<void>;
  return {
    store,
    messenger,
    getState,
    run,
    recorded,
    cleared,
    summaries,
    summarizeWith(fn: () => Promise<unknown>) {
      summarize = fn;
    },
    failures: () => getState().session.promptCache?.failures ?? [],
    dialogDetail: () =>
      (getState().ui as any).dialogMessage?.props?.detail as string | undefined,
  };
}

const failOnce = () => {
  throw new Error(BASALT);
};

/** The ask dialog recovery opens before it records or compact. */
async function answerCapacityAsk(
  t: ReturnType<typeof failingTurn>,
  choice: "lower" | "keep",
) {
  for (let i = 0; i < 50; i++) {
    const props = (t.getState().ui.dialogMessage as any)?.props;
    if (t.getState().ui.showDialog && props?.onLower) {
      if (choice === "lower") props.onLower();
      else props.onKeep();
      return;
    }
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error("capacity ask dialog did not appear");
}

async function runLowering(
  t: ReturnType<typeof failingTurn>,
  first: () => Promise<void>,
) {
  const pending = t.run(first);
  await answerCapacityAsk(t, "lower");
  await pending;
}

describe("a capacity failure in the agent loop", () => {
  it("is classified as capacity, not other", () => {
    expect(classifyRequestFailure(BASALT)).toBe("capacity");
  });

  it("asks before it remembers the size, then compact and sends the request again once, without the partial reply", async () => {
    const t = failingTurn(15);
    const firstRun = vi.fn(async () => failOnce());
    await runLowering(t, firstRun);

    expect(firstRun).toHaveBeenCalledTimes(1);
    expect(t.recorded).toHaveLength(1);
    expect(t.recorded[0].title).toBe("Local on Basalt");
    expect(t.recorded[0].positions).toBeGreaterThan(55_000);
    expect(t.summaries).toHaveLength(1);

    // The retry went out once, on the compacted conversation, ending with
    // the last tool result: the cut reply and its tool call are gone
    expect(sent).toHaveLength(1);
    const history = sent[0];
    expect(history.at(-1)?.message.role).toBe("tool");
    expect(history.some((h) => (h.message as any).id === "partial")).toBe(
      false,
    );
    expect(history.some((h) => h.conversationSummary)).toBe(true);

    const [failure] = t.failures();
    expect(failure).toMatchObject({
      kind: "capacity",
      provider: "openai",
      model: "local-model",
      contextLength: 100_000,
      recovery: "compacted-retry",
    });
    expect(failure.limit).toBe(Math.floor(failure.positions! * 0.9));
    expect(failure.compactedTo).toBeLessThan(failure.positions!);
    expect(t.getState().ui.showDialog).toBe(false);
  });

  it("keeps the configured window and records nothing when the ask is declined", async () => {
    const t = failingTurn(15);
    const pending = t.run(async () => failOnce());
    await answerCapacityAsk(t, "keep");
    await pending;

    expect(t.recorded).toHaveLength(0);
    expect(t.cleared).toHaveLength(1);
    expect(t.summaries).toHaveLength(0);
    expect(sent).toHaveLength(0);
    expect(t.failures()[0].recovery).toBe("declined");
    expect(t.dialogDetail()).toContain("configured window");
    expect(t.getState().ui.showDialog).toBe(true);
  });

  it("does not loop: a second capacity failure in the same turn is shown, not retried", async () => {
    const t = failingTurn(15);
    nextRequest = failOnce;
    await runLowering(t, async () => failOnce());

    expect(t.summaries).toHaveLength(1);
    expect(sent).toHaveLength(1);
    expect(t.failures().map((f) => f.recovery)).toEqual([
      "compacted-retry",
      "already-retried",
    ]);
    expect(t.getState().ui.showDialog).toBe(true);
    expect(t.dialogDetail()).toContain(
      "already compacted and sent again once in this turn",
    );
    expect(t.getState().session.isStreaming).toBe(false);
  });

  it("with planned compaction off, does not compact and says so", async () => {
    const t = failingTurn(15, {
      ...basalt,
      contextManagement: { plannedCompaction: false },
    });
    await runLowering(t, async () => failOnce());

    expect(t.summaries).toHaveLength(0);
    expect(sent).toHaveLength(0);
    // The size is still remembered for the next conversations
    expect(t.recorded).toHaveLength(1);
    expect(t.failures()[0].recovery).toBe("compaction-off");
    expect(t.dialogDetail()).toContain("compaction is off for this model");
    expect(t.getState().ui.showDialog).toBe(true);
  });

  it("says so when the summary cannot be built, and sends nothing", async () => {
    const t = failingTurn(15);
    t.summarizeWith(async () => ({ summary: "" }));
    await runLowering(t, async () => failOnce());
    expect(sent).toHaveLength(0);
    expect(t.failures()[0].recovery).toBe("compaction-failed");
    expect(t.dialogDetail()).toContain("Compacting it failed");
  });

  it("closes the ask on Stop and ignores a later Lower click", async () => {
    const t = failingTurn(15);
    const pending = t.run(async () => failOnce());
    for (let i = 0; i < 50; i++) {
      if (t.getState().ui.showDialog) break;
      await new Promise((r) => setTimeout(r, 10));
    }
    expect(t.getState().ui.showDialog).toBe(true);
    const props = (t.getState().ui.dialogMessage as any)?.props;
    await t.store.dispatch(cancelStream() as any);
    await new Promise((r) => setTimeout(r, 150));
    props?.onLower?.();
    await pending;
    expect(t.recorded).toHaveLength(0);
    expect(t.summaries).toHaveLength(0);
    expect(sent).toHaveLength(0);
    expect(t.failures()[0]?.recovery).toBe("stopped");
    expect(t.getState().ui.showDialog).toBe(false);
  });

  it("ends the turn as Stop does when the person stops the compaction", async () => {
    const t = failingTurn(15);
    t.summarizeWith(async () => {
      await t.store.dispatch(cancelStream() as any);
      return { summary: "too late" };
    });
    await runLowering(t, async () => failOnce());
    expect(sent).toHaveLength(0);
    expect(t.failures()[0].recovery).toBe("stopped");
    expect(t.getState().ui.showDialog).toBe(false);
    expect(t.getState().session.isStreaming).toBe(false);
  });
});

describe("a saved session's failures", () => {
  it("come back with it when it is opened", () => {
    const requestFailures = [
      {
        at: 1,
        provider: "openai",
        model: "m",
        kind: "capacity" as const,
        positions: 625000,
        recovery: "already-retried" as const,
      },
    ];
    const next = sessionReducer(
      getEmptyRootState().session,
      newSession({
        sessionId: "s2",
        title: "t",
        workspaceDirectory: "",
        history: [],
        requestFailures,
      }),
    );
    expect(next.promptCache?.failures).toEqual(requestFailures);
  });
});

describe("discardPartialReply", () => {
  it("after the person's message, leaves an empty answer to stream into", () => {
    const state = getEmptyRootState();
    state.session.history = [
      { message: { id: "u", role: "user", content: "q" }, contextItems: [] },
      {
        message: { id: "th", role: "thinking", content: "hmm" },
        contextItems: [],
      },
      {
        message: { id: "a", role: "assistant", content: "half an answ" },
        contextItems: [],
      },
    ] as any;
    const store = createMockStore(state);
    store.dispatch(discardPartialReply());
    const history = (store.getState() as RootState).session.history;
    expect(history.map((h) => h.message.role)).toEqual(["user", "assistant"]);
    expect(history[1].message.content).toBe("");
  });
});
