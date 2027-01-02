import { createAsyncThunk } from "@reduxjs/toolkit";
import type { ChatHistoryItem, ModelDescription } from "core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MockIdeMessenger } from "../../context/MockIdeMessenger";
import { createMockStore, getEmptyRootState } from "../../util/test/mockStore";
import { setPreparedCompaction } from "../slices/sessionSlice";
import type { AppThunkDispatch, RootState } from "../store";
import { resetSessionDeltaState } from "../util/sessionDelta";
import {
  compactAtToolRound,
  lastRequestPrefix,
  toolRoundCompactionNeed,
} from "./compactAtToolRound";
import { currentCompactionPlan, forceAtTokens } from "./prepareCompaction";
import { buildChatRequest } from "../util/buildChatRequest";
import { streamResponseThunk } from "./streamResponse";
import { streamResponseAfterToolCall } from "./streamResponseAfterToolCall";

vi.mock("../util/getBaseSystemMessage", () => ({
  getBaseSystemMessage: vi.fn(() => "You are a helpful assistant."),
}));

/** What streamNormalInput saw when the loop's next request went out. */
const nextRequests: { history: ChatHistoryItem[]; isPruned: boolean }[] = [];
vi.mock("./streamNormalInput", () => ({
  streamNormalInput: createAsyncThunk(
    "chat/streamNormalInput",
    async (_: unknown, { getState }) => {
      const state = getState() as RootState;
      nextRequests.push({
        history: state.session.history,
        isPruned: !!state.session.isPruned,
      });
    },
  ),
}));

vi.mock(
  "../../components/mainInput/TipTapEditor/utils/resolveEditorContent",
  () => ({
    resolveEditorContent: vi.fn(async () => ({
      selectedContextItems: [],
      selectedCode: [],
      content: "Next item",
      legacyCommandWithInput: undefined,
    })),
  }),
);

afterEach(() => {
  nextRequests.length = 0;
  resetSessionDeltaState();
});

const strata: ModelDescription = {
  title: "Qwen on Strata",
  model: "qwen3-coder",
  provider: "openai",
  underlyingProviderName: "openai",
  apiBase: "http://127.0.0.1:8086/v1",
  contextLength: 100_000,
};

const cloud: ModelDescription = {
  title: "Claude",
  model: "claude-sonnet-5-5",
  provider: "anthropic",
  underlyingProviderName: "anthropic",
  contextManagement: { plannedCompaction: true },
  contextLength: 100_000,
};

/**
 * An agent loop: one request, then `rounds` tool rounds of a call and a
 * result of about 4k tokens, with the last round's result still to come
 * (`open`) or already in.
 */
function loopState(
  rounds: number,
  model: ModelDescription = strata,
  { open = false } = {},
): RootState {
  const state = getEmptyRootState();
  state.session.id = "s1";
  state.session.mode = "agent";
  const history: any[] = [
    {
      message: { id: "u0", role: "user", content: "Fix the failing tests." },
      contextItems: [],
    },
  ];
  // x-runs count near chars/4 on the llama tokenizer and are slow on GPT;
  // cloud Claude uses GPT, so those fixtures use ordinary words instead.
  const fill = (r: number) =>
    model.model.includes("claude")
      ? `${r} ${"word ".repeat(3200)}`
      : `${r} ${"x".repeat(16_000)}`;
  for (let r = 0; r < rounds; r++) {
    const id = `c${r}`;
    const last = r === rounds - 1;
    history.push({
      message: {
        id: `a${r}`,
        role: "assistant",
        content: "",
        toolCalls: [
          {
            id,
            type: "function",
            function: { name: "read_file", arguments: "{}" },
          },
        ],
      },
      contextItems: [],
      toolCallStates: [
        {
          toolCallId: id,
          toolCall: {
            id,
            type: "function",
            function: { name: "read_file", arguments: "{}" },
          },
          status: "done",
          parsedArgs: {},
          output: [
            {
              name: "file",
              description: "file",
              content: fill(r),
            },
          ],
        },
      ],
    });
    if (!(open && last)) {
      history.push({
        message: {
          id: `t${r}`,
          role: "tool",
          content: fill(r),
          toolCallId: id,
        },
        contextItems: [],
      });
    }
  }
  state.session.history = history;
  state.config.config = {
    ...state.config.config,
    selectedModelByRole: {
      ...state.config.config.selectedModelByRole,
      chat: model,
    },
  };
  return state;
}

function setup(state: RootState) {
  const messenger = new MockIdeMessenger();
  const store = createMockStore(state, messenger);
  const posts: [string, unknown, string | undefined][] = [];
  vi.spyOn(messenger, "post").mockImplementation(((
    type: string,
    data: unknown,
    id?: string,
  ) => {
    posts.push([type, data, id]);
  }) as any);
  const calls: any[] = [];
  let answer = async (_data: any): Promise<unknown> => ({
    summary: "The loop read the tests and fixed two of them.",
  });
  messenger.responseHandlers["conversation/summarize"] = (async (data: any) => {
    calls.push(data);
    return answer(data);
  }) as any;
  messenger.responseHandlers["history/save"] = (async () => undefined) as any;
  const getState = () => store.getState() as RootState;
  const dispatch = store.dispatch as AppThunkDispatch;
  return {
    store,
    messenger,
    getState,
    dispatch,
    posts,
    calls,
    answerWith(fn: (data: any) => Promise<unknown>) {
      answer = fn;
    },
    run(signal?: AbortSignal) {
      const need = toolRoundCompactionNeed(getState());
      if (!need) return Promise.resolve("none" as const);
      return compactAtToolRound({
        need,
        dispatch,
        getState,
        extra: { ideMessenger: messenger } as any,
        signal,
      });
    },
  };
}

describe("toolRoundCompactionNeed", () => {
  it("is due once the loop reaches the point where core drops the oldest block", () => {
    // 15 rounds of about 4.1k: 62%, no plan yet
    expect(toolRoundCompactionNeed(loopState(15))).toBeUndefined();
    // 18 rounds: past the 70% plan, still under the drop
    const preparing = loopState(18);
    expect(currentCompactionPlan(preparing)?.state).toBe("prepare");
    expect(toolRoundCompactionNeed(preparing)).toBeUndefined();
    // 21 rounds: at 85% of the window less core's headroom
    const state = loopState(21);
    const need = toolRoundCompactionNeed(state)!;
    expect(need.plan.tokens.total).toBeGreaterThanOrEqual(
      forceAtTokens(need.plan, strata),
    );
    expect(need.prepared).toBeUndefined();
  });

  it("plans the cut at a tool round, since the loop is a single request", () => {
    const { plan } = toolRoundCompactionNeed(loopState(21))!;
    const history = loopState(21).session.history;
    expect(history[plan.spanEnd].message.role).toBe("assistant");
    expect(history[plan.spanEnd - 1].message.role).toBe("tool");
    expect(plan.quoteFirstUser).toBe(0);
  });

  it("is due below the threshold when the last request was already pruned", () => {
    const state = loopState(18);
    state.session.isPruned = true;
    expect(toolRoundCompactionNeed(state)).toBeDefined();
  });

  it("is not due after Continue anyway at the hold for the same plan", () => {
    const state = loopState(21);
    state.session.compactionHoldContinued = currentCompactionPlan(state)!.id;
    expect(toolRoundCompactionNeed(state)).toBeUndefined();
  });

  it("is due with planned compaction off when core would prune", () => {
    const state = loopState(21, {
      ...strata,
      contextManagement: { plannedCompaction: false },
    });
    expect(toolRoundCompactionNeed(state)).toBeDefined();
  });

  it("is due when core would prune even if the scaled plan is under force", () => {
    // Enough rounds that the unscaled estimate is past core's 85% line
    const state = loopState(26);
    const plan = currentCompactionPlan(state)!;
    const force = forceAtTokens(plan, strata);
    state.session.usage = {
      lastRequest: {
        provider: "openai",
        model: "qwen3-coder",
        inputTokens: Math.floor(plan.tokens.total * 0.55),
        outputTokens: 0,
      },
    } as any;
    const scaled = currentCompactionPlan(state);
    expect(scaled?.tokens.total ?? 0).toBeLessThan(force);
    expect(toolRoundCompactionNeed(state)).toBeDefined();
  });

  it("is due when tool-result hashes would sit under force at chars/4", () => {
    const hash = "a1b2c3d4e5f67890".repeat(700);
    const state = loopState(8);
    for (const item of state.session.history) {
      if (item.toolCallStates?.[0]?.output?.[0]) {
        item.toolCallStates[0].output[0].content = hash;
      }
      if (item.message.role === "tool") {
        item.message.content = hash;
      }
    }
    const cheap = state.session.history.reduce((n, item) => {
      const output = item.toolCallStates?.[0]?.output?.[0]?.content ?? "";
      const text =
        typeof item.message.content === "string" ? item.message.content : "";
      return n + Math.ceil((output.length + text.length) / 4);
    }, 0);
    expect(cheap).toBeLessThan(forceAtTokens({ window: 100_000 }, strata));
    expect(toolRoundCompactionNeed(state)).toBeDefined();
  });
});

describe("lastRequestPrefix", () => {
  it("is the prompt of the request that made the newest answer", () => {
    const state = loopState(21);
    const prefix = lastRequestPrefix(state)!;
    const full = buildChatRequest(state);
    // It ends with the previous round's result, before the newest call and
    // its result
    expect(prefix.messages.length).toBe(full.messages.length - 2);
    expect(prefix.messages).toEqual(full.messages.slice(0, -2));
    expect(JSON.stringify(prefix.messages.at(-1))).toContain("19 x");
    expect(prefix.messages[0].role).toBe("system");
  });

  it("is not used after a pruned request", () => {
    const state = loopState(21);
    state.session.isPruned = true;
    expect(lastRequestPrefix(state)).toBeUndefined();
  });
});

describe("compactAtToolRound", () => {
  it("makes the summary from the warm prompt and saves it at the plan's boundary", async () => {
    const t = setup(loopState(21));
    const plan = currentCompactionPlan(t.getState())!;
    expect(await t.run()).toBe("summarized");
    expect(t.calls).toHaveLength(1);
    expect(t.calls[0]).toMatchObject({
      sessionId: "s1",
      index: plan.spanEnd - 1,
    });
    expect(JSON.stringify(t.calls[0].prefix.messages.at(-1))).toContain("19 x");
    const history = t.getState().session.history;
    expect(history[plan.spanEnd - 1].conversationSummary).toContain(
      "fixed two of them",
    );
    // The first request is quoted word for word at the top
    expect(history[plan.spanEnd - 1].conversationSummary).toContain(
      "Fix the failing tests.",
    );
    // Every item is kept; the loading line is gone
    expect(history).toHaveLength(43);
    expect(t.getState().session.compactionLoading).toEqual({});
    // Well under the drop now
    expect(toolRoundCompactionNeed(t.getState())).toBeUndefined();
  });

  it("aborts a running prepare before making the force summary", async () => {
    const state = loopState(21);
    const plan = currentCompactionPlan(state)!;
    const t = setup(state);
    t.dispatch(
      setPreparedCompaction({
        sessionId: "s1",
        planId: plan.id,
        spanStart: plan.spanStart,
        spanEnd: plan.spanEnd,
        status: "running",
        requestId: "prep-1",
      }),
    );
    expect(await t.run()).toBe("summarized");
    expect(t.posts).toContainEqual(["abort", undefined, "prep-1"]);
    expect(t.getState().session.preparedCompaction).toBeUndefined();
    expect(t.calls).toHaveLength(1);
  });

  it("returns failed when saving a prepared summary throws", async () => {
    const state = loopState(21);
    const plan = currentCompactionPlan(state)!;
    const t = setup(state);
    t.dispatch(
      setPreparedCompaction({
        sessionId: "s1",
        planId: plan.id,
        spanStart: plan.spanStart,
        spanEnd: plan.spanEnd,
        status: "ready",
        summary: "Prepared earlier.",
      }),
    );
    t.messenger.responseHandlers["history/save"] = (async () => {
      throw new Error("disk full");
    }) as any;
    t.messenger.responseHandlers["history/saveDelta"] = (async () => {
      throw new Error("disk full");
    }) as any;
    expect(await t.run()).toBe("failed");
  });

  it("saves a ready summary with no request", async () => {
    const state = loopState(21);
    const plan = currentCompactionPlan(state)!;
    const t = setup(state);
    t.dispatch(
      setPreparedCompaction({
        sessionId: "s1",
        planId: plan.id,
        spanStart: plan.spanStart,
        spanEnd: plan.spanEnd,
        status: "ready",
        summary: "Prepared earlier.",
        // Put off with Not now at 70%: at the drop it is still the better way
        dismissed: true,
      }),
    );
    expect(await t.run()).toBe("applied-prepared");
    expect(t.calls).toHaveLength(0);
    expect(
      t.getState().session.history[plan.spanEnd - 1].conversationSummary,
    ).toBe("Prepared earlier.");
  });

  it("with planned compaction off, does not summarise and does not prune", async () => {
    const t = setup(
      loopState(21, {
        ...strata,
        contextManagement: { plannedCompaction: false },
      }),
    );
    expect(toolRoundCompactionNeed(t.getState())).toBeDefined();
    expect(await t.run()).toBe("none");
    expect(t.calls).toHaveLength(0);
  });

  it("rolls the summary back when the save fails", async () => {
    const t = setup(loopState(21));
    t.messenger.responseHandlers["history/save"] = (async () => {
      throw new Error("disk full");
    }) as any;
    t.messenger.responseHandlers["history/saveDelta"] = (async () => {
      throw new Error("disk full");
    }) as any;
    expect(await t.run()).toBe("failed");
    expect(
      t.getState().session.history.some((h) => h.conversationSummary),
    ).toBe(false);
  });

  it("on a cloud provider uses only a ready summary, and never asks for one", async () => {
    // Cloud drops at 90% of the window
    const t = setup(loopState(23, cloud));
    expect(toolRoundCompactionNeed(t.getState())).toBeDefined();
    expect(await t.run()).toBe("none");
    expect(t.calls).toHaveLength(0);
  });

  it("stops with Stop: nothing is saved and the request is aborted", async () => {
    const t = setup(loopState(21));
    const stop = new AbortController();
    t.answerWith(async () => {
      stop.abort();
      return { error: "aborted", aborted: true };
    });
    expect(await t.run(stop.signal)).toBe("aborted");
    const requestId = t.calls[0].requestId;
    expect(t.posts).toContainEqual(["abort", undefined, requestId]);
    expect(
      t.getState().session.history.some((h) => h.conversationSummary),
    ).toBe(false);
    expect(t.getState().session.compactionLoading).toEqual({});
  });

  it("reports a failed summary and saves nothing", async () => {
    const t = setup(loopState(21));
    t.answerWith(async () => ({ error: "server gone", aborted: false }));
    expect(await t.run()).toBe("failed");
    expect(
      t.getState().session.history.some((h) => h.conversationSummary),
    ).toBe(false);
  });

  it("full-saves the applied summary when core keeps no session log", async () => {
    resetSessionDeltaState();
    const t = setup(loopState(21));
    const saves: string[] = [];
    const realRequest = t.messenger.request.bind(t.messenger);
    t.messenger.request = (async (type: any, data: any) => {
      if (type === "history/save" || type === "history/saveDelta") {
        saves.push(type);
      }
      return realRequest(type, data);
    }) as typeof t.messenger.request;
    t.messenger.responseHandlers["history/save"] = (async () =>
      undefined) as any;
    expect(await t.run()).toBe("summarized");
    expect(
      saves.filter((type) => type === "history/save").length,
    ).toBeGreaterThan(1);
    expect(
      t.getState().session.history.some((h) => h.conversationSummary),
    ).toBe(true);
  });

  it("checkpoints the applied summary when core keeps a session log", async () => {
    resetSessionDeltaState();
    const t = setup(loopState(21));
    const saves: { type: string; checkpoint?: boolean }[] = [];
    t.messenger.responseHandlers["history/save"] = (async () => ({
      rev: "r1",
    })) as any;
    t.messenger.responseHandlers["history/saveDelta"] = (async (data: any) => {
      saves.push({
        type: "history/saveDelta",
        checkpoint: !!data?.history?.some?.(
          (item: any) => item.interrupted === "reloaded",
        ),
      });
      return { rev: "r2" };
    }) as any;
    const realRequest = t.messenger.request.bind(t.messenger);
    t.messenger.request = (async (type: any, data: any) => {
      if (type === "history/save") saves.push({ type });
      return realRequest(type, data);
    }) as typeof t.messenger.request;
    expect(await t.run()).toBe("summarized");
    expect(saves.some((s) => s.type === "history/saveDelta")).toBe(true);
  });

  it("fails when the prepared summary is not on the item send will see", async () => {
    const t = setup(loopState(21));
    const plan = currentCompactionPlan(t.getState())!;
    expect(
      await compactAtToolRound({
        need: {
          plan,
          model: strata,
          prepared: { index: 999, summary: "Nowhere." },
        },
        dispatch: t.dispatch,
        getState: t.getState,
        extra: { ideMessenger: t.messenger } as any,
      }),
    ).toBe("failed");
    expect(
      t.getState().session.history.some((h) => h.conversationSummary),
    ).toBe(false);
  });
});

describe("the tool loop compacts instead of dropping (C117)", () => {
  it("saves the summary before the request that follows the tool result", async () => {
    const t = setup(loopState(21, strata, { open: true }));
    await t.dispatch(streamResponseAfterToolCall({ toolCallId: "c20" }));
    expect(t.calls).toHaveLength(1);
    expect(nextRequests).toHaveLength(1);
    const sent = nextRequests[0].history;
    // The tool result went in, then the summary, then the request
    expect(sent.at(-1)?.message.role).toBe("tool");
    expect(sent.some((h) => h.conversationSummary)).toBe(true);
  });

  it("goes straight on below the threshold, with no summary request", async () => {
    const t = setup(loopState(12, strata, { open: true }));
    await t.dispatch(streamResponseAfterToolCall({ toolCallId: "c11" }));
    expect(t.calls).toHaveLength(0);
    expect(nextRequests).toHaveLength(1);
    expect(nextRequests[0].history.some((h) => h.conversationSummary)).toBe(
      false,
    );
  });

  it("does not prune in silence when a cloud model is over the force line and no summary is prepared", async () => {
    const t = setup(loopState(23, cloud, { open: true }));
    await t.dispatch(streamResponseAfterToolCall({ toolCallId: "c22" }));
    expect(t.calls).toHaveLength(0);
    expect(nextRequests).toHaveLength(0);
    const shown = t.getState().session.inlineErrorMessage;
    expect(shown).toMatchObject({ kind: "out-of-context" });
    const detail = typeof shown === "object" ? shown.detail : "";
    expect(detail).toContain("cloud model");
    expect(detail).toContain("no summary is prepared");
    expect(detail).toContain("did not free enough room");
    expect(detail).toContain("100,000");
    expect(detail).toContain("Context & cost");
    const last = t.getState().session.history.at(-1);
    expect(last?.message.role).not.toBe("assistant");
  });

  it("says why when the summary fails, and does not send the pruned prompt", async () => {
    const t = setup(loopState(21, strata, { open: true }));
    t.answerWith(async () => ({ error: "server gone", aborted: false }));
    await t.dispatch(streamResponseAfterToolCall({ toolCallId: "c20" }));
    expect(nextRequests).toHaveLength(0);
    const shown = t.getState().session.inlineErrorMessage;
    expect(shown).toMatchObject({ kind: "out-of-context" });
    const detail = typeof shown === "object" ? shown.detail : "";
    expect(detail).toContain("Compaction failed");
    expect(detail).toContain("did not free enough room");
    expect(detail).toContain("could not be built");
    expect(detail).toContain("server gone");
    expect(detail).toContain("100,000");
    expect(detail).toContain("Context & cost");
  });

  it("does not send the next request after Stop during the summary", async () => {
    const t = setup(loopState(21, strata, { open: true }));
    t.answerWith(async () => {
      t.getState().session.streamAborter.abort();
      return { error: "aborted", aborted: true };
    });
    await t.dispatch(streamResponseAfterToolCall({ toolCallId: "c20" }));
    expect(nextRequests).toHaveLength(0);
  });

  it("compacts a loop's next message too, which is never held", async () => {
    const t = setup(loopState(21));
    const doc = {
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "Next item" }] },
      ],
    };
    await t.dispatch(
      streamResponseThunk({
        editorState: doc,
        modifiers: { useCodebase: false, noContext: true },
      }),
    );
    expect(t.getState().session.compactionHold).toBeUndefined();
    expect(t.calls).toHaveLength(1);
    expect(nextRequests).toHaveLength(1);
    // The summary request started with the previous request's prompt,
    // before the new message
    expect(JSON.stringify(t.calls[0].prefix)).not.toContain("Next item");
    const sent = nextRequests[0].history;
    expect(sent.at(-2)?.message.role).toBe("user");
    expect(sent.some((h) => h.conversationSummary)).toBe(true);
  });
});
