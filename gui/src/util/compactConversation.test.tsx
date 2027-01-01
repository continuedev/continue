import { act, renderHook, screen } from "@testing-library/react";
import type { ModelDescription } from "core";
import { createElement, type PropsWithChildren } from "react";
import { Provider } from "react-redux";
import { describe, expect, it, vi } from "vitest";
import ConversationSummary from "../components/StepContainer/ConversationSummary";
import { IdeMessengerProvider } from "../context/IdeMessenger";
import { MockIdeMessenger } from "../context/MockIdeMessenger";
import { EMPTY_CONFIG, updateConfig } from "../redux/slices/configSlice";
import type { RootState } from "../redux/store";
import { createMockStore, getEmptyRootState } from "../util/test/mockStore";
import { renderWithProviders } from "./test/render";
import { useCompactConversation } from "./compactConversation";

vi.mock("../redux/util/getBaseSystemMessage", () => ({
  getBaseSystemMessage: vi.fn(() => "You are a helpful assistant."),
}));

let result: boolean | undefined;

const strata: ModelDescription = {
  title: "Qwen on Strata",
  model: "qwen3-coder",
  provider: "openai",
  underlyingProviderName: "openai",
  apiBase: "http://127.0.0.1:8086/v1",
};

const gpt: ModelDescription = {
  title: "GPT",
  model: "gpt-4o",
  provider: "openai",
  underlyingProviderName: "openai",
};

function CompactButton() {
  const compact = useCompactConversation();
  return (
    <button
      onClick={() => {
        void compact(0).then((r) => {
          result = r;
        });
      }}
    >
      compact
    </button>
  );
}

function CompactWithSummary() {
  const compact = useCompactConversation();
  return (
    <>
      <button
        onClick={() => {
          void compact(0).then((r) => {
            result = r;
          });
        }}
      >
        compact
      </button>
      <ConversationSummary
        item={
          {
            message: { role: "user", content: "hello" },
            contextItems: [],
          } as any
        }
        index={0}
      />
    </>
  );
}

function sessionState(model?: ModelDescription) {
  const state = getEmptyRootState();
  state.session.id = "s1";
  state.session.history = [
    {
      message: { id: "u0", role: "user", content: "hello" },
      contextItems: [],
    },
  ] as any;
  if (model) {
    state.config.config = {
      ...state.config.config,
      selectedModelByRole: {
        ...state.config.config.selectedModelByRole,
        chat: model,
      },
    };
  }
  return state;
}

async function setup(
  answer: { status: "success" } | { status: "error"; error: string },
  opts: {
    diskSummary?: string | null;
    model?: ModelDescription;
    hangCompact?: boolean;
    withSummary?: boolean;
  } = {},
) {
  result = undefined;
  const ideMessenger = new MockIdeMessenger();
  const store = createMockStore(sessionState(opts.model), ideMessenger);
  const getState = () => store.getState() as RootState;
  const posts: [string, unknown, string | undefined][] = [];
  const realPost = ideMessenger.post.bind(ideMessenger);
  ideMessenger.post = ((type: string, data: unknown, id?: string) => {
    posts.push([type, data, id]);
    return realPost(type as any, data as any, id);
  }) as typeof ideMessenger.post;
  const realRequest = ideMessenger.request.bind(ideMessenger);
  const compactCalls: any[] = [];
  const requestOrder: string[] = [];
  let releaseCompact: (() => void) | undefined;
  const compactHeld = opts.hangCompact
    ? new Promise<void>((resolve) => {
        releaseCompact = resolve;
      })
    : undefined;
  ideMessenger.request = (async (type: any, data: any) => {
    requestOrder.push(type);
    if (type === "conversation/compact") {
      compactCalls.push(data);
      if (compactHeld) await compactHeld;
      return answer.status === "success"
        ? { status: "success", content: undefined, done: true }
        : { status: "error", error: answer.error, done: true };
    }
    if (type === "history/deleteCompaction") {
      return { status: "success", content: undefined, done: true };
    }
    if (type === "history/load") {
      const at = compactCalls.at(-1)?.index ?? 0;
      const history = getState().session.history.map((item, i) =>
        i === at && opts.diskSummary !== null
          ? {
              ...item,
              conversationSummary: opts.diskSummary ?? "The summary.",
            }
          : item,
      );
      return {
        status: "success",
        content: {
          sessionId: "s1",
          title: "t",
          workspaceDirectory: "",
          history:
            opts.diskSummary === null ? getState().session.history : history,
        },
        done: true,
      };
    }
    return realRequest(type, data);
  }) as typeof ideMessenger.request;
  const rendered = await renderWithProviders(
    opts.withSummary ? <CompactWithSummary /> : <CompactButton />,
    {
      store: store as any,
      mockIdeMessenger: ideMessenger,
    },
  );
  if (opts.model) {
    await act(async () => {
      store.dispatch(
        updateConfig({
          ...EMPTY_CONFIG,
          selectedModelByRole: {
            ...EMPTY_CONFIG.selectedModelByRole,
            chat: opts.model,
          },
          modelsByRole: { ...EMPTY_CONFIG.modelsByRole, chat: [opts.model] },
        } as any),
      );
    });
  }
  return {
    ...rendered,
    posts,
    compactCalls,
    requestOrder,
    store,
    releaseCompact: () => releaseCompact?.(),
  };
}

describe("useCompactConversation", () => {
  // A failed compaction used to reload the unchanged session and say
  // nothing, so "Compact now" looked like it had no effect
  it("says why when compacting fails, and reports failure", async () => {
    const { user, posts, compactCalls } = await setup({
      status: "error",
      error: "prompt is too long: 1067710 tokens > 1000000 maximum",
    });
    await act(async () => {
      await user.click(screen.getByText("compact"));
    });
    await vi.waitFor(() => expect(result).toBe(false));
    expect(compactCalls).toHaveLength(1);
    const toast = posts.find(([type]) => type === "showToast");
    expect(toast).toBeDefined();
    expect(String((toast![1] as unknown[])[1])).toContain(
      "Compacting failed, so the conversation was not changed",
    );
    expect(String((toast![1] as unknown[])[1])).toContain("prompt is too long");
  });

  it("reports success and shows no error when compacting works", async () => {
    const { user, posts, store } = await setup({ status: "success" });
    await act(async () => {
      await user.click(screen.getByText("compact"));
    });
    await vi.waitFor(() => expect(result).toBe(true));
    expect(posts.some(([type]) => type === "showToast")).toBe(false);
    expect(
      (store.getState() as RootState).session.history[0].conversationSummary,
    ).toBe("The summary.");
  });

  it("fails when the saved session has no summary", async () => {
    const { user, posts, store } = await setup(
      { status: "success" },
      { diskSummary: null },
    );
    await act(async () => {
      await user.click(screen.getByText("compact"));
    });
    await vi.waitFor(() => expect(result).toBe(false));
    expect(
      (store.getState() as RootState).session.history[0].conversationSummary,
    ).toBeUndefined();
    const toast = posts.find(([type]) => type === "showToast");
    expect(String((toast![1] as unknown[])[1])).toContain(
      "the summary was not saved",
    );
  });

  it("sends the conversation prefix on a local model", async () => {
    const { user, compactCalls } = await setup(
      { status: "success" },
      { model: strata },
    );
    await act(async () => {
      await user.click(screen.getByText("compact"));
    });
    await vi.waitFor(() => expect(result).toBe(true));
    expect(compactCalls).toHaveLength(1);
    expect(compactCalls[0].prefix.messages.length).toBeGreaterThan(0);
    expect(compactCalls[0].prefix.messages[0].role).toBe("system");
  });

  it("omits the prefix on a cloud model without cache control", async () => {
    const { user, compactCalls } = await setup(
      { status: "success" },
      { model: gpt },
    );
    await act(async () => {
      await user.click(screen.getByText("compact"));
    });
    await vi.waitFor(() => expect(result).toBe(true));
    expect(compactCalls).toHaveLength(1);
    expect(compactCalls[0].prefix).toBeUndefined();
  });

  it("saves the session before asking core to compact", async () => {
    const { user, requestOrder } = await setup({ status: "success" });
    await act(async () => {
      await user.click(screen.getByText("compact"));
    });
    await vi.waitFor(() => expect(result).toBe(true));
    const compactAt = requestOrder.indexOf("conversation/compact");
    const saveAt = requestOrder.findIndex(
      (type) => type === "history/save" || type === "history/saveDelta",
    );
    expect(saveAt).toBeGreaterThanOrEqual(0);
    expect(compactAt).toBeGreaterThan(saveAt);
  });

  it("Stop posts abort with the requestId and does not apply a summary", async () => {
    const { user, posts, compactCalls, store, releaseCompact, requestOrder } =
      await setup(
        { status: "success" },
        { hangCompact: true, withSummary: true },
      );
    await act(async () => {
      await user.click(screen.getByText("compact"));
    });
    await vi.waitFor(() => expect(compactCalls).toHaveLength(1));
    const requestId = compactCalls[0].requestId;
    expect(requestId).toEqual(expect.any(String));
    await user.click(await screen.findByTestId("compaction-stop"));
    expect(posts).toContainEqual(["abort", undefined, requestId]);
    releaseCompact();
    await vi.waitFor(() => expect(result).toBe(false));
    expect(requestOrder).toContain("history/deleteCompaction");
    expect(
      (store.getState() as RootState).session.history[0].conversationSummary,
    ).toBeUndefined();
    expect((store.getState() as RootState).session.compactionLoading).toEqual(
      {},
    );
  });

  it("applies the summary at the index Compact now requested", async () => {
    const ideMessenger = new MockIdeMessenger();
    const state = sessionState();
    state.session.history = [
      {
        message: { id: "u0", role: "user", content: "hello" },
        contextItems: [],
        conversationSummary: "Older summary.",
      },
      {
        message: { id: "a0", role: "assistant", content: "hi" },
        contextItems: [],
      },
      {
        message: { id: "u1", role: "user", content: "again" },
        contextItems: [],
      },
    ] as any;
    const store = createMockStore(state, ideMessenger);
    const compactCalls: any[] = [];
    const realRequest = ideMessenger.request.bind(ideMessenger);
    ideMessenger.request = (async (type: any, data: any) => {
      if (type === "conversation/compact") {
        compactCalls.push(data);
        return { status: "success", content: undefined, done: true };
      }
      if (type === "history/load") {
        const history = (store.getState() as RootState).session.history.map(
          (item, i) =>
            i === 2
              ? { ...item, conversationSummary: "The new summary." }
              : item,
        );
        return {
          status: "success",
          content: {
            sessionId: "s1",
            title: "t",
            workspaceDirectory: "",
            history,
          },
          done: true,
        };
      }
      return realRequest(type, data);
    }) as typeof ideMessenger.request;
    const wrapper = ({ children }: PropsWithChildren) =>
      createElement(IdeMessengerProvider, {
        messenger: ideMessenger,
        children: createElement(Provider, { store: store as any, children }),
      });
    const compact = renderHook(() => useCompactConversation(), { wrapper })
      .result.current;
    await expect(compact(2)).resolves.toBe(true);
    expect(compactCalls[0].index).toBe(2);
    const history = (store.getState() as RootState).session.history;
    expect(history[2].conversationSummary).toBe("The new summary.");
    expect(history[0].conversationSummary).toBe("Older summary.");
  });

  it("fails when the requested index has no summary, even if an older one is still on disk", async () => {
    const ideMessenger = new MockIdeMessenger();
    const state = sessionState();
    state.session.history = [
      {
        message: { id: "u0", role: "user", content: "hello" },
        contextItems: [],
        conversationSummary: "Older summary.",
      },
      {
        message: { id: "a0", role: "assistant", content: "hi" },
        contextItems: [],
      },
      {
        message: { id: "u1", role: "user", content: "again" },
        contextItems: [],
      },
    ] as any;
    const store = createMockStore(state, ideMessenger);
    const posts: [string, unknown][] = [];
    const realPost = ideMessenger.post.bind(ideMessenger);
    ideMessenger.post = ((type: string, data: unknown, id?: string) => {
      posts.push([type, data]);
      return realPost(type as any, data as any, id);
    }) as typeof ideMessenger.post;
    const realRequest = ideMessenger.request.bind(ideMessenger);
    ideMessenger.request = (async (type: any, data: any) => {
      if (type === "conversation/compact") {
        return { status: "success", content: undefined, done: true };
      }
      if (type === "history/load") {
        return {
          status: "success",
          content: {
            sessionId: "s1",
            title: "t",
            workspaceDirectory: "",
            history: (store.getState() as RootState).session.history,
          },
          done: true,
        };
      }
      return realRequest(type, data);
    }) as typeof ideMessenger.request;
    const wrapper = ({ children }: PropsWithChildren) =>
      createElement(IdeMessengerProvider, {
        messenger: ideMessenger,
        children: createElement(Provider, { store: store as any, children }),
      });
    const compact = renderHook(() => useCompactConversation(), { wrapper })
      .result.current;
    await expect(compact(2)).resolves.toBe(false);
    expect(
      (store.getState() as RootState).session.history[2].conversationSummary,
    ).toBeUndefined();
    const toast = posts.find(([type]) => type === "showToast");
    expect(String((toast![1] as unknown[])[1])).toContain(
      "the summary was not saved",
    );
  });
});

describe("useCompactConversation: unprepared Compact now at the last item", () => {
  it("summarises at the current plan boundary so the planned tail is kept", async () => {
    result = undefined;
    const ideMessenger = new MockIdeMessenger();
    const model: ModelDescription = {
      title: "Qwen on Strata",
      model: "qwen3-coder",
      provider: "openai",
      underlyingProviderName: "openai",
      apiBase: "http://127.0.0.1:8086/v1",
      contextLength: 100_000,
    };
    const state = getEmptyRootState();
    state.session.id = "s1";
    state.session.history = Array.from({ length: 10 }, (_, t) => [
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
    state.config.config = {
      ...state.config.config,
      selectedModelByRole: {
        ...state.config.config.selectedModelByRole,
        chat: model,
      },
    };
    const store = createMockStore(state, ideMessenger);
    const compactCalls: any[] = [];
    const realRequest = ideMessenger.request.bind(ideMessenger);
    ideMessenger.request = (async (type: any, data: any) => {
      if (type === "conversation/compact") {
        compactCalls.push(data);
        return { status: "success", content: undefined, done: true };
      }
      if (type === "history/load") {
        const at = compactCalls.at(-1)?.index ?? 0;
        const history = (store.getState() as RootState).session.history.map(
          (item, i) =>
            i === at ? { ...item, conversationSummary: "The summary." } : item,
        );
        return {
          status: "success",
          content: {
            sessionId: "s1",
            title: "t",
            workspaceDirectory: "",
            history,
          },
          done: true,
        };
      }
      return realRequest(type, data);
    }) as typeof ideMessenger.request;
    store.dispatch(
      updateConfig({
        ...EMPTY_CONFIG,
        selectedModelByRole: {
          ...EMPTY_CONFIG.selectedModelByRole,
          chat: model,
        },
        modelsByRole: { ...EMPTY_CONFIG.modelsByRole, chat: [model] },
      } as any),
    );
    const { currentCompactionPlan } =
      await import("../redux/thunks/prepareCompaction");
    const plan = currentCompactionPlan(store.getState() as RootState)!;
    expect(plan).toBeDefined();
    const last = (store.getState() as RootState).session.history.length - 1;
    expect(plan.spanEnd - 1).toBeLessThan(last);
    const wrapper = ({ children }: PropsWithChildren) =>
      createElement(IdeMessengerProvider, {
        messenger: ideMessenger,
        children: createElement(Provider, { store: store as any, children }),
      });
    const compact = renderHook(() => useCompactConversation(), { wrapper })
      .result.current;
    await expect(compact(last)).resolves.toBe(true);
    expect(compactCalls).toHaveLength(1);
    expect(compactCalls[0].index).toBe(plan.spanEnd - 1);
    const history = (store.getState() as RootState).session.history;
    expect(history[plan.spanEnd - 1].conversationSummary).toBe("The summary.");
    expect(history[last].conversationSummary).toBeUndefined();
    expect(history.length - plan.spanEnd).toBeGreaterThan(0);
  });
});
