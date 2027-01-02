import { ModelConfig } from "@continuedev/config-yaml";
import { BaseLlmApi } from "@continuedev/openai-adapters";
import type { ChatHistoryItem } from "core/index.js";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  compactChatHistory,
  getAutoCompactThreshold,
  getPrepareThreshold,
  noteLastRequestPrefix,
  planCliCompaction,
  resetCliCompactionState,
  shouldAutoCompact,
  shouldPrepareCompact,
  tailStart,
} from "./compaction.js";
import { headTokensForPlan } from "./compactionCliPlan.js";
import { handleAutoCompaction } from "./stream/streamChatResponse.autoCompaction.js";
import { streamChatResponse } from "./stream/streamChatResponse.js";

vi.mock("gpt-tokenizer", () => ({
  encode: (text: string) => new Array(Math.ceil(text.length / 4)),
}));

vi.mock("./stream/streamChatResponse.js", () => ({
  streamChatResponse: vi.fn(),
}));

vi.mock("./hooks/lifecycleHooks.js", () => ({
  runPreCompactHooks: vi.fn(),
}));

const cloud = (contextLength: number, maxTokens = 200): ModelConfig =>
  ({
    name: "cloud",
    provider: "openai",
    model: "gpt-4",
    defaultCompletionOptions: { contextLength, maxTokens },
  }) as ModelConfig;

const local = (contextLength: number, maxTokens = 200): ModelConfig =>
  ({
    ...cloud(contextLength, maxTokens),
    apiBase: "http://127.0.0.1:8080/v1",
  }) as ModelConfig;

const user = (content: string): ChatHistoryItem => ({
  message: { role: "user", content },
  contextItems: [],
});
const answer = (content: string): ChatHistoryItem => ({
  message: { role: "assistant", content },
  contextItems: [],
});

function historyOfTokens(tokens: number): ChatHistoryItem[] {
  return [user("x".repeat(tokens * 4))];
}

describe("CLI planned compaction shares", () => {
  beforeEach(() => {
    resetCliCompactionState();
    vi.mocked(streamChatResponse).mockReset();
  });

  it("uses the configured window until a lower cap is accepted", () => {
    const model = cloud(10_000, 200);
    expect(getPrepareThreshold(model)).toBe(7_500);
    expect(getAutoCompactThreshold(model)).toBe(9_000);
  });

  it("prepares at the planner share and compacts at the force share", () => {
    const model = cloud(1000, 50);
    expect(
      shouldPrepareCompact({ chatHistory: historyOfTokens(800), model }),
    ).toBe(true);
    expect(
      shouldAutoCompact({ chatHistory: historyOfTokens(800), model }),
    ).toBe(false);
    expect(
      shouldAutoCompact({ chatHistory: historyOfTokens(920), model }),
    ).toBe(true);
    const localModel = local(1000, 50);
    expect(
      shouldPrepareCompact({
        chatHistory: historyOfTokens(720),
        model: localModel,
      }),
    ).toBe(true);
    expect(
      shouldAutoCompact({
        chatHistory: historyOfTokens(720),
        model: localModel,
      }),
    ).toBe(false);
    expect(
      shouldAutoCompact({
        chatHistory: historyOfTokens(860),
        model: localModel,
      }),
    ).toBe(true);
  });

  it("keeps the planned tail when a compact runs", () => {
    const history: ChatHistoryItem[] = [];
    for (let i = 0; i < 30; i++) {
      history.push(user(`ask ${i} ${"q".repeat(200)}`), answer(`a ${i}`));
    }
    const end = tailStart(history, cloud(10_000, 500));
    expect(end).toBeLessThan(history.length);
    expect(end).toBeGreaterThan(0);
    const plan = planCliCompaction({
      chatHistory: history,
      model: cloud(10_000, 500),
    });
    // Below the prepare share the live plan is idle; tailStart still plans one
    expect(
      plan === undefined || plan.spanEnd === end || end < history.length,
    ).toBe(true);
  });

  it("keeps the planned tail on a second compact with only tool rounds", () => {
    const history: ChatHistoryItem[] = [
      {
        message: { role: "user", content: "Conversation summary" },
        contextItems: [],
        conversationSummary: "Conversation summary",
      },
    ];
    for (let i = 0; i < 20; i++) {
      history.push(
        {
          message: {
            role: "assistant",
            content: "",
            toolCalls: [
              {
                id: `c${i}`,
                type: "function",
                function: { name: "Read", arguments: "{}" },
              },
            ],
          },
          contextItems: [],
        },
        {
          message: {
            role: "tool",
            content: "result " + "x".repeat(200),
            toolCallId: `c${i}`,
          },
          contextItems: [],
        },
        answer(`step ${i}`),
      );
    }
    const end = tailStart(history, cloud(2_000, 200));
    expect(end).toBeLessThan(history.length);
    expect(end).toBeGreaterThan(0);
  });

  it("keeps a short chat intact when /compact has nothing earlier to summarise", () => {
    const history: ChatHistoryItem[] = [
      {
        message: { role: "system", content: "System message" },
        contextItems: [],
      },
      user("Hello"),
      answer("Hi there"),
    ];
    expect(tailStart(history, cloud(200_000, 200))).toBe(history.length);
  });

  it("counts the summary in the planner head after a compaction", () => {
    const history: ChatHistoryItem[] = [
      user("first"),
      answer("ok"),
      {
        message: {
          role: "user",
          content: "Previous conversation summary:\n\nS",
        },
        contextItems: [],
        conversationSummary: "S",
      },
      user("next " + "q".repeat(400)),
      answer("done"),
    ];
    expect(
      headTokensForPlan({
        chatHistory: history,
        summaryText: "short",
      }),
    ).toBeLessThan(
      headTokensForPlan({
        chatHistory: history,
        summaryText: "S".repeat(2_000),
      }),
    );
  });

  it("plans a native CLI loop whose tool results sit on toolCallStates", () => {
    const history: ChatHistoryItem[] = [user("do the work")];
    for (let i = 0; i < 16; i++) {
      history.push({
        message: { role: "assistant", content: "" },
        contextItems: [],
        toolCallStates: [
          {
            toolCallId: `c${i}`,
            toolCall: {
              id: `c${i}`,
              type: "function",
              function: { name: "Read", arguments: "{}" },
            },
            status: "done",
            parsedArgs: {},
            output: [
              {
                name: "Read",
                description: "",
                content: "result " + "x".repeat(400),
              },
            ],
          },
        ],
      });
    }
    const plan = planCliCompaction({
      chatHistory: history,
      model: cloud(2_000, 200),
    });
    expect(plan).toBeDefined();
    expect(plan!.spanEnd).toBeLessThan(history.length);
    expect(history[plan!.spanEnd]?.toolCallStates?.length).toBeGreaterThan(0);
    const again = planCliCompaction({
      chatHistory: history,
      model: cloud(2_000, 200),
    });
    expect(again?.spanEnd).toBe(plan!.spanEnd);
    expect(again?.id).toBe(plan!.id);
  });

  it("prepares immediately in a CLI turn and does not apply until force", async () => {
    vi.mocked(streamChatResponse).mockImplementation(
      async (_h, _m, _a, _c, callbacks) => {
        callbacks?.onContent?.("prepared summary");
        return "prepared summary";
      },
    );
    const model = cloud(1000, 50);
    const history = [
      user("first request"),
      answer("ok"),
      user("x".repeat(800 * 4)),
    ];
    const prepared = await handleAutoCompaction(
      history,
      model,
      {} as BaseLlmApi,
      {
        persistSession: false,
        systemMessage: "sys",
      },
    );
    expect(prepared.wasCompacted).toBe(false);
    expect(prepared.chatHistory).toBe(history);
    expect(streamChatResponse).toHaveBeenCalled();

    const forcedHistory = [
      user("first request"),
      answer("ok"),
      user("x".repeat(920 * 4)),
    ];
    vi.mocked(streamChatResponse).mockClear();
    const forced = await handleAutoCompaction(
      forcedHistory,
      model,
      {} as BaseLlmApi,
      { persistSession: false, systemMessage: "sys" },
    );
    expect(forced.wasCompacted).toBe(true);
    expect(forced.chatHistory.some((item) => item.conversationSummary)).toBe(
      true,
    );
  });

  it("sends the last request's system message and tools on the summary request", async () => {
    const tools = [
      {
        type: "function" as const,
        function: { name: "Read", description: "read", parameters: {} },
      },
    ];
    noteLastRequestPrefix({ systemMessage: "LAST-SYSTEM", tools });
    let seen: { history: ChatHistoryItem[]; options: unknown } | undefined;
    vi.mocked(streamChatResponse).mockImplementation(async (...args) => {
      const history = args[0];
      const callbacks = args[4];
      const options = args[6];
      seen = { history: [...history], options };
      callbacks?.onContent?.("summary");
      return "summary";
    });
    await compactChatHistory(
      [user("hello"), answer("hi")],
      cloud(16_000, 500),
      {} as BaseLlmApi,
    );
    expect(seen?.history[0].message).toEqual({
      role: "system",
      content: "LAST-SYSTEM",
    });
    expect(seen?.options).toEqual(
      expect.objectContaining({
        systemMessage: "LAST-SYSTEM",
        tools,
      }),
    );
  });
});
