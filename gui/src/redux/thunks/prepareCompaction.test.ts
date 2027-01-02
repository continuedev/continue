import { renderHook } from "@testing-library/react";
import type { ModelDescription } from "core";
import { createElement, type PropsWithChildren } from "react";
import { Provider } from "react-redux";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IdeMessengerProvider } from "../../context/IdeMessenger";
import { MockIdeMessenger } from "../../context/MockIdeMessenger";
import { useCompactConversation } from "../../util/compactConversation";
import { createMockStore, getEmptyRootState } from "../../util/test/mockStore";
import { updateConfig } from "../slices/configSlice";
import {
  newSession,
  setActive,
  setInactive,
  updateHistoryItemAtIndex,
} from "../slices/sessionSlice";
import { switchSession } from "../sessions/runtimesSlice";
import { type AppThunkDispatch, type RootState, setupStore } from "../store";
import {
  type CompactionPreparer,
  currentCompactionPlan,
  isLocalModel,
  plannedCompactionEnabled,
  PREPARE_IDLE_MS,
  startCompactionPreparer,
  usablePreparedCompaction,
} from "./prepareCompaction";

vi.mock("../util/getBaseSystemMessage", () => ({
  getBaseSystemMessage: vi.fn(() => "You are a helpful assistant."),
}));

const strata: ModelDescription = {
  title: "Qwen on Strata",
  model: "qwen3-coder",
  provider: "openai",
  underlyingProviderName: "openai",
  apiBase: "http://127.0.0.1:8086/v1",
  contextLength: 100_000,
};

/** Ten exchanges of about 3.6k tokens per message: 72% of a 100k window. */
function stateWith(
  model: ModelDescription = strata,
  firstRequest = "x".repeat(14_400),
): RootState {
  const state = getEmptyRootState();
  state.session.id = "s1";
  state.session.mode = "chat";
  state.session.history = Array.from({ length: 10 }, (_, t) => [
    {
      message: {
        id: `u${t}`,
        role: "user",
        content: t === 0 ? firstRequest : `${t} ${"x".repeat(14_400)}`,
      },
      contextItems: [],
    },
    {
      message: {
        id: `a${t}`,
        role: "assistant",
        content: `${t} ${"a".repeat(14_400)}`,
      },
      contextItems: [],
    },
  ]).flat() as any;
  state.config.config = {
    ...state.config.config,
    selectedModelByRole: {
      ...state.config.config.selectedModelByRole,
      chat: model,
    },
  };
  return state;
}

type Summarize = (data: any) => Promise<unknown>;

/** The product's store, which can hold a chat that is not on screen */
function storeWithSwitching(
  messenger: MockIdeMessenger,
): ReturnType<typeof createMockStore> {
  const { config, session } = stateWith();
  const store = setupStore({ ideMessenger: messenger });
  store.dispatch(updateConfig(config.config));
  store.dispatch(
    newSession({
      sessionId: session.id,
      title: "",
      workspaceDirectory: "",
      mode: session.mode,
      history: session.history,
    }),
  );
  return store as unknown as ReturnType<typeof createMockStore>;
}

function setup(
  opts: {
    model?: ModelDescription;
    firstRequest?: string;
    switching?: boolean;
  } = {},
) {
  const messenger = new MockIdeMessenger();
  const store = opts.switching
    ? storeWithSwitching(messenger)
    : createMockStore(stateWith(opts.model, opts.firstRequest), messenger);
  const posts: [string, unknown, string | undefined][] = [];
  vi.spyOn(messenger, "post").mockImplementation(((
    type: string,
    data: unknown,
    id?: string,
  ) => {
    posts.push([type, data, id]);
  }) as any);
  const calls: any[] = [];
  let answer: Summarize = async () => ({ summary: "The summary." });
  messenger.responseHandlers["conversation/summarize"] = (async (data: any) => {
    calls.push(data);
    return answer(data);
  }) as any;
  const compactCalls: any[] = [];
  messenger.responseHandlers["conversation/compact"] = (async (data: any) => {
    compactCalls.push(data);
    return undefined;
  }) as any;
  messenger.responseHandlers["history/load"] = (async () => {
    const session = getState().session;
    const last = session.history.length - 1;
    return {
      sessionId: session.id,
      title: session.title,
      workspaceDirectory: "",
      history: session.history.map((item, i) =>
        i === last ? { ...item, conversationSummary: "Disk summary." } : item,
      ),
    };
  }) as any;
  const getState = () => store.getState() as RootState;
  const preparer = startCompactionPreparer({
    getState,
    dispatch: store.dispatch as AppThunkDispatch,
    subscribe: store.subscribe,
  });
  return {
    store,
    messenger,
    getState,
    preparer,
    posts,
    calls,
    compactCalls,
    answerWith(fn: Summarize) {
      answer = fn;
    },
  };
}

/** A summary request that waits until the test lets it answer. */
function deferred() {
  let resolve!: (v: unknown) => void;
  const promise = new Promise((r) => (resolve = r));
  return { promise, resolve };
}

/** As long as the message it replaces, so the context stays past the threshold. */
const EDITED = `0 ${"x".repeat(14_400)}`;

let preparer: CompactionPreparer | undefined;

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  preparer?.stop();
  preparer = undefined;
  vi.useRealTimers();
});

describe("planned compaction: settings", () => {
  it.each([
    { name: "local, unset", model: strata, on: true },
    {
      name: "local, off",
      model: { ...strata, contextManagement: { plannedCompaction: false } },
      on: false,
    },
    {
      name: "ollama with no apiBase",
      model: { ...strata, provider: "ollama", apiBase: undefined },
      on: true,
    },
    {
      name: "cloud, unset",
      model: { ...strata, provider: "anthropic", apiBase: undefined },
      on: false,
    },
    {
      name: "cloud, on",
      model: {
        ...strata,
        provider: "anthropic",
        apiBase: "https://api.anthropic.com/v1",
        contextManagement: { plannedCompaction: true },
      },
      on: true,
    },
  ])("$name: on is $on", ({ model, on }) => {
    expect(plannedCompactionEnabled(model as ModelDescription)).toBe(on);
  });

  it("uses the local thresholds for a local server, the cloud ones otherwise", () => {
    expect(isLocalModel(strata)).toBe(true);
    expect(currentCompactionPlan(stateWith())?.state).toBe("prepare");
    // 72% is under the cloud prepare threshold (75%)
    const cloud = {
      ...strata,
      apiBase: "https://api.example.com/v1",
      contextManagement: { plannedCompaction: true },
    };
    expect(currentCompactionPlan(stateWith(cloud))).toBeUndefined();
  });

  it("the off switch: no plan and no summary request", async () => {
    const t = setup({
      model: { ...strata, contextManagement: { plannedCompaction: false } },
    });
    preparer = t.preparer;
    await vi.advanceTimersByTimeAsync(PREPARE_IDLE_MS * 3);
    expect(t.calls).toHaveLength(0);
    expect(t.getState().session.compactionPlan).toBeUndefined();
  });
});

describe("planned compaction: the background summary", () => {
  it("is made after 10 s of idle, for the plan's span, and kept on the session", async () => {
    const t = setup();
    preparer = t.preparer;
    const plan = t.getState().session.compactionPlan!;
    expect(plan.state).toBe("prepare");

    await vi.advanceTimersByTimeAsync(PREPARE_IDLE_MS - 1);
    expect(t.calls).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(t.calls).toHaveLength(1);
    expect(t.calls[0]).toMatchObject({
      sessionId: "s1",
      index: plan.spanEnd - 1,
    });
    expect(t.calls[0].requestId).toEqual(expect.any(String));
    // A local server caches any prefix: the conversation's own request is sent
    expect(t.calls[0].prefix.messages[0].role).toBe("system");

    await vi.waitFor(() =>
      expect(t.getState().session.preparedCompaction?.status).toBe("ready"),
    );
    expect(t.getState().session.preparedCompaction).toMatchObject({
      planId: plan.id,
      spanEnd: plan.spanEnd,
      summary: "The summary.",
    });
    // The chat itself is untouched
    expect(
      t.getState().session.history.some((h) => h.conversationSummary),
    ).toBe(false);
    // Not asked again for the same plan
    await vi.advanceTimersByTimeAsync(PREPARE_IDLE_MS * 3);
    t.preparer.noteActivity();
    await vi.advanceTimersByTimeAsync(PREPARE_IDLE_MS);
    expect(t.calls).toHaveLength(1);
  });

  it("quotes a short first request word for word above the summary", async () => {
    // Without the long first request the rest is 68% of 100k: a 95k window
    const t = setup({
      model: { ...strata, contextLength: 95_000 },
      firstRequest: "Port the parser to Rust.",
    });
    preparer = t.preparer;
    await vi.advanceTimersByTimeAsync(PREPARE_IDLE_MS);
    await vi.waitFor(() =>
      expect(t.getState().session.preparedCompaction?.status).toBe("ready"),
    );
    expect(t.getState().session.preparedCompaction?.summary).toBe(
      "The conversation began with this request, quoted word for word:\n\nPort the parser to Rust.\n\nThe summary.",
    );
  });

  it("waits while a reply is streaming, and starts 10 s after it ends", async () => {
    const t = setup();
    preparer = t.preparer;
    t.store.dispatch(setActive());
    await vi.advanceTimersByTimeAsync(PREPARE_IDLE_MS * 3);
    expect(t.calls).toHaveLength(0);
    t.store.dispatch(setInactive());
    await vi.advanceTimersByTimeAsync(PREPARE_IDLE_MS);
    expect(t.calls).toHaveLength(1);
  });

  it("typing restarts the wait", async () => {
    const t = setup();
    preparer = t.preparer;
    await vi.advanceTimersByTimeAsync(PREPARE_IDLE_MS - 1_000);
    t.preparer.noteActivity();
    await vi.advanceTimersByTimeAsync(PREPARE_IDLE_MS - 1);
    expect(t.calls).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(t.calls).toHaveLength(1);
  });

  it.each([
    {
      name: "typing",
      act: (t: ReturnType<typeof setup>) => t.preparer.noteActivity(),
      resume: () => {},
    },
    {
      name: "a message sent (streaming starts)",
      act: (t: ReturnType<typeof setup>) => t.store.dispatch(setActive()),
      resume: (t: ReturnType<typeof setup>) => t.store.dispatch(setInactive()),
    },
  ])(
    "$name aborts a running summary, discards it, and retries at the next idle",
    async ({ act, resume }) => {
      const t = setup();
      preparer = t.preparer;
      const first = deferred();
      t.answerWith(() => first.promise);
      await vi.advanceTimersByTimeAsync(PREPARE_IDLE_MS);
      expect(t.calls).toHaveLength(1);
      const { requestId } = t.calls[0];
      expect(t.getState().session.preparedCompaction?.status).toBe("running");

      act(t);
      expect(t.posts).toContainEqual(["abort", undefined, requestId]);
      expect(t.getState().session.preparedCompaction).toBeUndefined();
      // The aborted request ends; whatever it carried is not kept
      first.resolve({ summary: "partial", aborted: false });
      await vi.advanceTimersByTimeAsync(0);
      expect(t.getState().session.preparedCompaction).toBeUndefined();

      t.answerWith(async () => ({ summary: "Second try." }));
      resume(t);
      await vi.advanceTimersByTimeAsync(PREPARE_IDLE_MS);
      expect(t.calls).toHaveLength(2);
      expect(t.calls[1].requestId).not.toBe(requestId);
      await vi.waitFor(() =>
        expect(t.getState().session.preparedCompaction?.summary).toBe(
          "Second try.",
        ),
      );
    },
  );

  it("leaving the chat ends its summary there, and coming back makes it again", async () => {
    const t = setup({ switching: true });
    preparer = t.preparer;
    const first = deferred();
    t.answerWith(() => first.promise);
    await vi.advanceTimersByTimeAsync(PREPARE_IDLE_MS);
    const { requestId } = t.calls[0];
    t.store.dispatch(switchSession({}));
    expect(t.posts).toContainEqual(["abort", undefined, requestId]);
    const left = () => t.getState().runtimes.parked["s1"];
    expect(left()).toBeDefined();
    expect(left().preparedCompaction).toBeUndefined();
    first.resolve({ summary: "partial", aborted: false });
    await vi.advanceTimersByTimeAsync(0);
    expect(left().preparedCompaction).toBeUndefined();
    expect(t.getState().session.preparedCompaction).toBeUndefined();

    t.answerWith(async () => ({ summary: "Second try." }));
    t.store.dispatch(switchSession({ to: "s1" }));
    await vi.advanceTimersByTimeAsync(PREPARE_IDLE_MS);
    await vi.waitFor(() =>
      expect(t.getState().session.preparedCompaction?.summary).toBe(
        "Second try.",
      ),
    );
  });

  it("a failed summary is not retried until something happens", async () => {
    const t = setup();
    preparer = t.preparer;
    t.answerWith(async () => ({ error: "connection refused", aborted: false }));
    await vi.advanceTimersByTimeAsync(PREPARE_IDLE_MS * 5);
    expect(t.calls).toHaveLength(1);
    expect(t.getState().session.preparedCompaction).toBeUndefined();
    t.preparer.noteActivity();
    await vi.advanceTimersByTimeAsync(PREPARE_IDLE_MS);
    expect(t.calls).toHaveLength(2);
  });

  it("is dropped when the span is edited, and made again for the new plan", async () => {
    const t = setup();
    preparer = t.preparer;
    await vi.advanceTimersByTimeAsync(PREPARE_IDLE_MS);
    await vi.waitFor(() =>
      expect(t.getState().session.preparedCompaction?.status).toBe("ready"),
    );
    const oldId = t.getState().session.preparedCompaction!.planId;
    const last = t.getState().session.history.length - 1;
    expect(usablePreparedCompaction(t.getState(), last)).toBeDefined();

    t.store.dispatch(
      updateHistoryItemAtIndex({
        index: 1,
        updates: {
          message: { id: "a0", role: "assistant", content: EDITED } as any,
        },
      }),
    );
    expect(t.getState().session.preparedCompaction).toBeUndefined();
    expect(usablePreparedCompaction(t.getState(), last)).toBeUndefined();

    await vi.advanceTimersByTimeAsync(PREPARE_IDLE_MS);
    await vi.waitFor(() =>
      expect(t.getState().session.preparedCompaction?.status).toBe("ready"),
    );
    expect(t.getState().session.preparedCompaction!.planId).not.toBe(oldId);
  });

  it("a summary whose span changed while it was made is discarded", async () => {
    const t = setup();
    preparer = t.preparer;
    const pending = deferred();
    t.answerWith(() => pending.promise);
    await vi.advanceTimersByTimeAsync(PREPARE_IDLE_MS);
    t.store.dispatch(
      updateHistoryItemAtIndex({
        index: 1,
        updates: {
          message: { id: "a0", role: "assistant", content: EDITED } as any,
        },
      }),
    );
    pending.resolve({ summary: "Describes the old span." });
    await vi.advanceTimersByTimeAsync(0);
    expect(t.getState().session.preparedCompaction?.summary).not.toBe(
      "Describes the old span.",
    );
  });

  it("an edit in the tail keeps the prepared summary", async () => {
    const t = setup();
    preparer = t.preparer;
    await vi.advanceTimersByTimeAsync(PREPARE_IDLE_MS);
    await vi.waitFor(() =>
      expect(t.getState().session.preparedCompaction?.status).toBe("ready"),
    );
    const last = t.getState().session.history.length - 1;
    t.store.dispatch(
      updateHistoryItemAtIndex({
        index: last,
        updates: {
          message: { id: "a9", role: "assistant", content: EDITED } as any,
        },
      }),
    );
    expect(t.getState().session.preparedCompaction?.status).toBe("ready");
    expect(usablePreparedCompaction(t.getState(), last)).toBeDefined();
  });
});

describe("planned compaction: Compact now", () => {
  it("uses the prepared summary when its plan is current, at the plan's boundary", async () => {
    const t = setup();
    preparer = t.preparer;
    await vi.advanceTimersByTimeAsync(PREPARE_IDLE_MS);
    await vi.waitFor(() =>
      expect(t.getState().session.preparedCompaction?.status).toBe("ready"),
    );
    const plan = t.getState().session.compactionPlan!;
    const last = t.getState().session.history.length - 1;
    expect(usablePreparedCompaction(t.getState(), last)).toEqual({
      index: plan.spanEnd - 1,
      summary: "The summary.",
    });
    // Compacting at the boundary itself uses it too; elsewhere it does not
    expect(
      usablePreparedCompaction(t.getState(), plan.spanEnd - 1),
    ).toBeDefined();
    expect(usablePreparedCompaction(t.getState(), 3)).toBeUndefined();
  });

  it("does not use a summary still being made", async () => {
    const t = setup();
    preparer = t.preparer;
    t.answerWith(() => deferred().promise);
    await vi.advanceTimersByTimeAsync(PREPARE_IDLE_MS);
    const last = t.getState().session.history.length - 1;
    expect(t.getState().session.preparedCompaction?.status).toBe("running");
    expect(usablePreparedCompaction(t.getState(), last)).toBeUndefined();
  });

  function compactHook(t: ReturnType<typeof setup>) {
    const wrapper = ({ children }: PropsWithChildren) =>
      createElement(IdeMessengerProvider, {
        messenger: t.messenger,
        children: createElement(Provider, { store: t.store as any, children }),
      });
    return renderHook(() => useCompactConversation(), { wrapper }).result
      .current;
  }

  it("saves the prepared summary with no second summary request", async () => {
    const t = setup();
    preparer = t.preparer;
    await vi.advanceTimersByTimeAsync(PREPARE_IDLE_MS);
    await vi.waitFor(() =>
      expect(t.getState().session.preparedCompaction?.status).toBe("ready"),
    );
    const plan = t.getState().session.compactionPlan!;
    const compact = compactHook(t);
    const last = t.getState().session.history.length - 1;
    const length = t.getState().session.history.length;
    await expect(compact(last)).resolves.toBe(true);
    expect(t.calls).toHaveLength(1);
    // Saved here, as the turn that applies it does (C108), not through core
    expect(t.compactCalls).toEqual([]);
    const item = t.getState().session.history[plan.spanEnd - 1];
    expect(item.conversationSummary).toBe("The summary.");
    expect(item.conversationSummaryHistoryLength).toBe(length);
    expect(t.getState().session.history).toHaveLength(length);
    expect(t.getState().session.preparedCompaction).toBeUndefined();
  });

  it("without a prepared summary, compacts as before", async () => {
    const t = setup({
      model: { ...strata, contextManagement: { plannedCompaction: false } },
    });
    preparer = t.preparer;
    const compact = compactHook(t);
    const last = t.getState().session.history.length - 1;
    await expect(compact(last)).resolves.toBe(true);
    expect(t.compactCalls).toHaveLength(1);
    expect(t.compactCalls[0]).toMatchObject({ index: last, sessionId: "s1" });
    expect(t.compactCalls[0].summary).toBeUndefined();
    expect(
      t.getState().session.history.some((h) => h.conversationSummary),
    ).toBe(true);
  });

  it("fails when the saved session has no summary", async () => {
    const t = setup({
      model: { ...strata, contextManagement: { plannedCompaction: false } },
    });
    preparer = t.preparer;
    t.messenger.responseHandlers["history/load"] = (async () => {
      const session = t.getState().session;
      return {
        sessionId: session.id,
        title: session.title,
        workspaceDirectory: "",
        history: session.history,
      };
    }) as any;
    const compact = compactHook(t);
    const last = t.getState().session.history.length - 1;
    await expect(compact(last)).resolves.toBe(false);
    expect(
      t.getState().session.history.some((h) => h.conversationSummary),
    ).toBe(false);
  });
});

describe("planned compaction: a running agent loop", () => {
  it("starts prepare at 70% without waiting 10 s of idle", async () => {
    const state = stateWith();
    state.session.mode = "agent";
    state.session.isStreaming = true;
    state.session.history = [
      ...state.session.history,
      {
        message: {
          id: "tool-loop",
          role: "tool",
          content: "ok",
          toolCallId: "c0",
        },
        contextItems: [],
      } as any,
    ];
    const messenger = new MockIdeMessenger();
    const store = createMockStore(state, messenger);
    const calls: any[] = [];
    messenger.responseHandlers["conversation/summarize"] = (async (
      data: any,
    ) => {
      calls.push(data);
      return { summary: "The summary." };
    }) as any;
    preparer = startCompactionPreparer({
      getState: () => store.getState() as RootState,
      dispatch: store.dispatch as AppThunkDispatch,
      subscribe: store.subscribe,
    });
    await vi.advanceTimersByTimeAsync(0);
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    expect(
      (store.getState() as RootState).session.history.some(
        (h) => h.conversationSummary,
      ),
    ).toBe(false);
  });
});

describe("planned compaction: token counts and the saved session", () => {
  it("saves the session before the background summary reads it from disk", async () => {
    const t = setup();
    preparer = t.preparer;
    const order: string[] = [];
    const real = t.messenger.request.bind(t.messenger);
    t.messenger.request = (async (type: any, data: any) => {
      order.push(type);
      return real(type, data);
    }) as typeof t.messenger.request;
    t.messenger.responseHandlers["history/save"] = (async () =>
      undefined) as any;
    await vi.advanceTimersByTimeAsync(PREPARE_IDLE_MS);
    await vi.waitFor(() => expect(t.calls).toHaveLength(1));
    const saved = order.findIndex(
      (type) => type === "history/save" || type === "history/saveDelta",
    );
    expect(saved).toBeGreaterThanOrEqual(0);
    expect(saved).toBeLessThan(order.indexOf("conversation/summarize"));
  });

  it("plans from the tokenizer when hashes would sit under prepare at chars/4", () => {
    const state = stateWith();
    const hash = "a1b2c3d4e5f67890".repeat(900);
    state.session.history = Array.from({ length: 8 }, (_, t) => [
      {
        message: { id: `u${t}`, role: "user", content: `${t} ${hash}` },
        contextItems: [],
      },
      {
        message: { id: `a${t}`, role: "assistant", content: `${t} ${hash}` },
        contextItems: [],
      },
    ]).flat() as any;
    const cheap = state.session.history.reduce(
      (n, item) => n + Math.ceil(String(item.message.content).length / 4),
      0,
    );
    expect(cheap).toBeLessThan(100_000 * 0.7);
    expect(currentCompactionPlan(state)?.state).toBe("force");
  });

  it("does not treat a last count at the window as the true fill after a silent truncation", () => {
    const state = stateWith();
    state.session.history = Array.from({ length: 14 }, (_, t) => [
      {
        message: {
          id: `u${t}`,
          role: "user",
          content: `${t} ${"x".repeat(14_400)}`,
        },
        contextItems: [],
      },
      {
        message: {
          id: `a${t}`,
          role: "assistant",
          content: `${t} ${"a".repeat(14_400)}`,
        },
        contextItems: [],
      },
    ]).flat() as any;
    const plan = currentCompactionPlan(state)!;
    expect(plan.tokens.total).toBeGreaterThan(96_000);
    state.session.usage = {
      lastRequest: {
        provider: "openai",
        model: "qwen3-coder",
        inputTokens: 96_000,
        outputTokens: 0,
      },
    } as any;
    const scaled = currentCompactionPlan(state)!;
    // Scaling to 96k would hide the fill the tokenizer still sees
    expect(scaled.tokens.total).toBeGreaterThan(96_000);
  });

  it("does not scale from a last request made by another model", () => {
    const state = stateWith();
    const unscaled = currentCompactionPlan(state)!;
    state.session.usage = {
      lastRequest: {
        provider: "anthropic",
        model: "claude-sonnet-5-5",
        inputTokens: Math.floor(unscaled.tokens.total * 1.5),
        outputTokens: 0,
      },
    } as any;
    expect(currentCompactionPlan(state)!.tokens.total).toBe(
      unscaled.tokens.total,
    );
  });
});
