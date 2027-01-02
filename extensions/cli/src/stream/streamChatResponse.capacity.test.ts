import { ModelConfig } from "@continuedev/config-yaml";
import { BaseLlmApi } from "@continuedev/openai-adapters";
import type { ChatHistoryItem } from "core/index.js";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { streamChatResponse } from "./streamChatResponse.js";

/*
 * A local server that had no room for the conversation to grow fails the
 * request after part of the reply streamed (Basalt's in-stream error). `cn`
 * remembers the size, compacts, and sends the request again once per turn.
 */

const BASALT =
  "Error streaming response: the KV pool had no room for this conversation to grow while every running request waited for room; the conversation is kept, so asking again continues it";

const session = vi.hoisted(() => ({
  current: { sessionId: "s", history: [] } as any,
  saved: 0,
}));
vi.mock("../session.js", async () => {
  const actual = await vi.importActual<object>("../session.js");
  return {
    ...actual,
    getCurrentSession: () => session.current,
    saveSession: () => {
      session.saved++;
    },
    updateSessionHistory: vi.fn(),
    trackSessionUsage: vi.fn(),
  };
});

const recorded = vi.hoisted(() => [] as any[]);
vi.mock("core/util/measuredCapacity.js", async () => {
  const actual = await vi.importActual<any>("core/util/measuredCapacity.js");
  return {
    ...actual,
    findCapacityLimit: () => undefined,
    recordCapacityFailure: (q: any) => {
      recorded.push(q);
      return { ...q, limit: Math.floor(q.failedAt * 0.9) };
    },
  };
});

vi.mock("./handleToolCalls.js", async () => {
  const actual = await vi.importActual<object>("./handleToolCalls.js");
  return {
    ...actual,
    getRequestTools: vi.fn(async () => []),
    handleToolCalls: vi.fn(async () => false),
  };
});

vi.mock("../services/index.js", () => ({
  services: {
    systemMessage: {
      getSystemMessage: vi.fn(async () => "sys"),
      turnTail: vi.fn(() => undefined),
    },
    toolPermissions: {
      getState: vi.fn(() => ({ currentMode: "enabled" })),
      isHeadless: vi.fn(() => false),
    },
    chatHistory: {
      isReady: vi.fn(() => false),
      getHistory: vi.fn(() => []),
    },
  },
}));

vi.mock("../util/logger.js", () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

const model = {
  name: "Local",
  provider: "openai",
  model: "local-model",
  apiBase: "http://127.0.0.1:8088/v1",
  defaultCompletionOptions: { contextLength: 100_000, maxTokens: 100 },
} as ModelConfig;

const history = (): ChatHistoryItem[] => [
  { message: { role: "user", content: "first" }, contextItems: [] },
  { message: { role: "assistant", content: "ok" }, contextItems: [] },
  { message: { role: "user", content: "second" }, contextItems: [] },
];

type Reply = "fail" | string;

/** A server answering each request in turn; "fail" streams a little, then the error. */
function server(replies: Reply[]) {
  const sent: Array<Array<{ role: string; content: unknown }>> = [];
  const llmApi = {
    chatCompletionStream: vi.fn(async (body: any) => {
      sent.push(body.messages);
      const reply = replies.shift() ?? "ok";
      return {
        [Symbol.asyncIterator]: async function* () {
          if (reply === "fail") {
            yield { choices: [{ delta: { content: "partial text" } }] };
            throw new Error(BASALT);
          }
          yield { choices: [{ delta: { content: reply } }] };
        },
      };
    }),
  } as unknown as BaseLlmApi;
  return { llmApi, sent };
}

const text = (messages: Array<{ content: unknown }>) =>
  JSON.stringify(messages.map((m) => m.content));

describe("a capacity failure in cn", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    recorded.length = 0;
    session.current = { sessionId: "s", history: [] };
    session.saved = 0;
  });

  it("remembers the size, compacts, and sends again once, without the partial reply", async () => {
    const { llmApi, sent } = server(["fail", "SUMMARY OF IT", "done"]);
    const statuses: string[] = [];
    const reply = await streamChatResponse(
      history(),
      model,
      llmApi,
      new AbortController(),
      { onStatusMessage: (m) => statuses.push(m) },
    );
    // The request, the compaction, the retry
    expect(sent).toHaveLength(3);
    expect(text(sent[2])).toContain("SUMMARY OF IT");
    expect(text(sent[2])).not.toContain("partial text");
    expect(sent[2].at(-1)).toMatchObject({ role: "user" });
    expect(reply).toContain("done");
    expect(reply).not.toContain("partial text");

    expect(recorded).toEqual([
      expect.objectContaining({
        provider: "openai",
        model: "local-model",
        apiBase: "http://127.0.0.1:8088/v1",
      }),
    ]);
    expect(recorded[0].failedAt).toBeGreaterThan(0);
    expect(recorded[0].accepted).toBeUndefined();
    expect(statuses.some((s) => s.includes("compacting it"))).toBe(true);
    expect(session.current.requestFailures).toEqual([
      expect.objectContaining({
        kind: "capacity",
        recovery: "compacted-retry",
        contextLength: 100_000,
      }),
    ]);
    expect(session.saved).toBeGreaterThan(0);
  });

  it("does not loop: a second failure in the turn is thrown, saying what was tried", async () => {
    const { llmApi, sent } = server(["fail", "SUMMARY", "fail", "never"]);
    await expect(
      streamChatResponse(history(), model, llmApi, new AbortController()),
    ).rejects.toThrow(/already compacted and sent again once in this turn/);
    expect(sent).toHaveLength(3);
    expect(session.current.requestFailures.map((f: any) => f.recovery)).toEqual(
      ["compacted-retry", "already-retried"],
    );
  });

  it("when the compaction itself has no room, says so and sends nothing more", async () => {
    // The summary request retries a capacity refusal with a smaller budget.
    const { llmApi, sent } = server([
      "fail",
      "fail",
      "fail",
      "fail",
      "fail",
      "never",
    ]);
    await expect(
      streamChatResponse(history(), model, llmApi, new AbortController()),
    ).rejects.toThrow(/Compacting it failed/);
    expect(sent.length).toBeGreaterThan(1);
    expect(sent.at(-1)?.some((m) => String(m.content).includes("never"))).toBe(
      false,
    );
  });

  it("leaves any other error alone", async () => {
    const llmApi = {
      chatCompletionStream: vi.fn(async () => {
        throw new Error("500 Internal Server Error");
      }),
    } as unknown as BaseLlmApi;
    await expect(
      streamChatResponse(history(), model, llmApi, new AbortController()),
    ).rejects.toThrow("500 Internal Server Error");
    expect(recorded).toHaveLength(0);
  });
});
