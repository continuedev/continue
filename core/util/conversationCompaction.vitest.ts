import { describe, expect, it, vi } from "vitest";
import type { Session } from "..";
import { compactConversation } from "./conversationCompaction";

function sessionWithCache(): Session {
  return {
    sessionId: "s1",
    title: "t",
    workspaceDirectory: "",
    history: [
      { message: { role: "user", content: "hi" }, contextItems: [] },
      { message: { role: "assistant", content: "hello" }, contextItems: [] },
    ],
    promptCache: {
      lastRequestAt: 1_700_000_000_000,
      lastInputTokens: 366_000,
      lastTtl: "5m",
    },
  };
}

describe("compactConversation", () => {
  it("stores the summary and drops the saved prompt cache record", async () => {
    const session = sessionWithCache();
    const historyManager = {
      load: vi.fn(() => session),
      save: vi.fn(),
    } as any;
    const currentModel = {
      chat: vi.fn(async () => ({ role: "assistant", content: "a summary" })),
    } as any;

    await compactConversation({
      sessionId: "s1",
      index: 1,
      historyManager,
      currentModel,
    });

    const saved = historyManager.save.mock.calls[0][0] as Session;
    expect(saved.history[1].conversationSummary).toContain("\n\na summary");
    // Reasoning in turns kept after the summary was minted before it (C104)
    expect(saved.history[1].conversationSummaryHistoryLength).toBe(2);
    // The conversation is now short, so the old size and time would mislead
    // the cold-cache notice when the session is next opened.
    expect(saved.promptCache).toBeUndefined();
    expect(saved.sessionId).toBe("s1");
  });

  it("drops the last request count so the meter does not keep the pre-compact fill", async () => {
    const session = {
      ...sessionWithCache(),
      usage: {
        lastRequest: {
          provider: "openai",
          model: "qwen",
          inputTokens: 90_000,
          outputTokens: 20,
        },
      },
    };
    const historyManager = {
      load: vi.fn(() => session),
      save: vi.fn(),
    } as any;
    await compactConversation({
      sessionId: "s1",
      index: 1,
      historyManager,
      currentModel: {
        chat: vi.fn(async () => ({ role: "assistant", content: "a summary" })),
      } as any,
    });
    const saved = historyManager.save.mock.calls[0][0] as Session;
    expect(saved.usage?.lastRequest).toBeUndefined();
  });

  it("stops when the compact request is aborted", async () => {
    const session = sessionWithCache();
    const historyManager = { load: () => session, save: vi.fn() } as any;
    const controller = new AbortController();
    const chat = vi.fn(
      (_m: unknown, signal: AbortSignal) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener("abort", () =>
            reject(new DOMException("aborted", "AbortError")),
          );
        }),
    );
    const pending = compactConversation({
      sessionId: "s1",
      index: 1,
      historyManager,
      currentModel: { chat } as any,
      signal: controller.signal,
    });
    controller.abort();
    await expect(pending).rejects.toThrow("aborted");
    expect(historyManager.save).not.toHaveBeenCalled();
  });

  it("does not change the session it was given", async () => {
    const session = sessionWithCache();
    const historyManager = { load: () => session, save: vi.fn() } as any;
    const currentModel = {
      chat: async () => ({ role: "assistant", content: "x" }),
    } as any;
    await compactConversation({
      sessionId: "s1",
      index: 1,
      historyManager,
      currentModel,
    });
    expect(session.promptCache?.lastInputTokens).toBe(366_000);
  });

  it("does not summarise old turns removed with Choose what to keep", async () => {
    const session = sessionWithCache();
    session.history = [
      {
        message: { role: "user", content: "old question" },
        contextItems: [],
        removedByUser: { turn: true },
      },
      {
        message: { role: "assistant", content: "old answer" },
        contextItems: [],
        removedByUser: { turn: true },
      },
      ...session.history,
    ];
    const historyManager = { load: () => session, save: vi.fn() } as any;
    const chat = vi.fn(async () => ({ role: "assistant", content: "x" }));
    await compactConversation({
      sessionId: "s1",
      index: 3,
      historyManager,
      currentModel: { chat } as any,
    });
    const sent = JSON.stringify((chat.mock.calls[0] as any[])[0]);
    expect(sent).not.toContain("old question");
    expect(sent).not.toContain("old answer");
    expect(sent).toContain("hello");
  });
});

describe("compactConversation quotes the first request (B8)", () => {
  const sessionWith = (first: string, removed = false): Session => ({
    ...sessionWithCache(),
    history: [
      {
        message: { role: "user", content: first },
        contextItems: [],
        ...(removed && { removedByUser: { turn: true } }),
      },
      { message: { role: "assistant", content: "ok" }, contextItems: [] },
      { message: { role: "user", content: "next" }, contextItems: [] },
      { message: { role: "assistant", content: "done" }, contextItems: [] },
    ],
  });
  const compact = async (session: Session, summary?: string) => {
    const historyManager = { load: () => session, save: vi.fn() } as any;
    await compactConversation({
      sessionId: "s1",
      index: 3,
      historyManager,
      currentModel: {
        model: "gpt-4",
        chat: async () => ({ role: "assistant", content: "SUMMARY" }),
      } as any,
      ...(summary !== undefined && { summary }),
    });
    return (historyManager.save.mock.calls[0][0] as Session).history[3]
      .conversationSummary;
  };

  it("quotes a short first request word for word, as the planned path does", async () => {
    const summary = await compact(sessionWith("FIRST-REQUEST-SENTINEL"));
    expect(summary).toMatch(
      /^The conversation began with this request, quoted word for word:\n\nFIRST-REQUEST-SENTINEL\n\nSUMMARY/,
    );
  });

  it("does not quote a first request over the cap, or one the person removed", async () => {
    expect(await compact(sessionWith("word ".repeat(5_000)))).toMatch(
      /^SUMMARY/,
    );
    expect(await compact(sessionWith("REMOVED", true))).toMatch(/^SUMMARY/);
  });

  it("saves a summary made earlier as it is: it was quoted when made", async () => {
    expect(await compact(sessionWith("FIRST"), "PREPARED")).toBe("PREPARED");
  });
});

describe("compactConversation when the provider refuses the summary request as too long", () => {
  const overflow = new Error(
    "prompt is too long: 1000003 tokens > 1000000 maximum",
  );
  const run = (chat: any) => {
    const session = sessionWithCache();
    const historyManager = { load: () => session, save: vi.fn() } as any;
    return {
      historyManager,
      done: compactConversation({
        sessionId: "s1",
        index: 1,
        historyManager,
        currentModel: { chat } as any,
      }),
    };
  };

  it("builds the request again and saves the summary", async () => {
    const chat = vi
      .fn()
      .mockRejectedValueOnce(overflow)
      .mockResolvedValueOnce({ role: "assistant", content: "retried summary" });
    const { historyManager, done } = run(chat);
    await done;
    expect(chat).toHaveBeenCalledTimes(2);
    const saved = historyManager.save.mock.calls[0][0] as Session;
    expect(saved.history[1].conversationSummary).toContain("retried summary");
  });

  it("gives up after a few retries and reports the provider's error", async () => {
    const chat = vi.fn().mockRejectedValue(overflow);
    const { historyManager, done } = run(chat);
    await expect(done).rejects.toThrow("prompt is too long");
    expect(chat).toHaveBeenCalledTimes(4);
    expect(historyManager.save).not.toHaveBeenCalled();
  });

  it("does not retry any other error", async () => {
    const chat = vi.fn().mockRejectedValue(new Error("connection reset"));
    const { done } = run(chat);
    await expect(done).rejects.toThrow("connection reset");
    expect(chat).toHaveBeenCalledTimes(1);
  });
});

describe("compactConversation with the conversation prefix", () => {
  const prefix = {
    messages: [
      { role: "system" as const, content: "the system prompt" },
      { role: "user" as const, content: "hi" },
      { role: "assistant" as const, content: "hello" },
    ],
    options: {
      tools: [{ function: { name: "read_file" } }] as any,
      promptCaching: true,
      promptCacheTtl: "1h" as const,
    },
  };
  const run = async (chat: any, withPrefix: boolean) => {
    const session = sessionWithCache();
    const historyManager = { load: () => session, save: vi.fn() } as any;
    await compactConversation({
      sessionId: "s1",
      index: 1,
      historyManager,
      currentModel: { chat } as any,
      ...(withPrefix && { conversationPrefix: prefix }),
    });
    return historyManager.save.mock.calls[0][0] as Session;
  };

  it("sends the system message and tools as the head, then the span to summarise", async () => {
    const chat = vi.fn(async () => ({
      role: "assistant",
      content: "a summary",
    }));
    const saved = await run(chat, true);
    expect(chat).toHaveBeenCalledTimes(1);
    const [messages, , options] = chat.mock.calls[0] as any[];
    expect(messages[0]).toEqual(prefix.messages[0]);
    expect(messages).toHaveLength(2);
    expect(messages[1].role).toBe("user");
    expect(messages[1].content).toContain("Every topic");
    expect(messages[1].content).toContain("Do not call any tool");
    expect(messages[1].content).toContain("#2 ASSISTANT:\nhello");
    expect(options).toMatchObject({ ...prefix.options, reasoning: false });
    expect(saved.history[1].conversationSummary).toContain("\n\na summary");
  });

  it("does not change the conversation's own messages", async () => {
    const chat = vi.fn(async () => ({ role: "assistant", content: "s" }));
    const before = JSON.stringify(prefix);
    await run(chat, true);
    expect(JSON.stringify(prefix)).toBe(before);
  });

  it("asks again without the tools when the reply has no text", async () => {
    const chat = vi
      .fn()
      .mockResolvedValueOnce({ role: "assistant", content: "  " })
      .mockResolvedValueOnce({ role: "assistant", content: "plain summary" });
    const saved = await run(chat, true);
    expect(chat).toHaveBeenCalledTimes(2);
    const [messages, , options] = chat.mock.calls[1] as any[];
    expect(options.tools).toBeUndefined();
    expect(messages.some((m: any) => m.role === "system")).toBe(false);
    expect(saved.history[1].conversationSummary).toContain("\n\nplain summary");
  });

  it("has no system message and no tools when no prefix is given", async () => {
    const chat = vi.fn(async () => ({ role: "assistant", content: "s" }));
    await run(chat, false);
    const [messages, , options] = chat.mock.calls[0] as any[];
    expect(options.tools).toBeUndefined();
    expect(messages.some((m: any) => m.role === "system")).toBe(false);
  });
});
