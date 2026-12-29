// File name: streamChatResponse.compactedView.test.ts
// © 2026 Schwarzemona All rights reserved.
import { ModelConfig } from "@continuedev/config-yaml";
import { BaseLlmApi } from "@continuedev/openai-adapters";
import type { ChatHistoryItem } from "core/index.js";
import type { ChatCompletionChunk } from "openai/resources/chat/completions.mjs";
import { describe, expect, it, vi } from "vitest";

import { processStreamingResponse } from "./streamChatResponse.js";

const mockModel: ModelConfig = {
  name: "test-model",
  provider: "test",
  model: "test-model",
  defaultCompletionOptions: {
    contextLength: 8000,
    maxTokens: 1000,
  },
};

function contentChunk(content: string): ChatCompletionChunk {
  return {
    id: "test",
    object: "chat.completion.chunk",
    created: Date.now(),
    model: "test-model",
    choices: [{ index: 0, delta: { content }, finish_reason: "stop" }],
  };
}

function createLlmApi(): BaseLlmApi {
  return {
    chatCompletionStream: vi.fn().mockImplementation(async function* () {
      yield contentChunk("ok");
    }),
  } as unknown as BaseLlmApi;
}

describe("processStreamingResponse with a compaction cutoff", () => {
  const history: ChatHistoryItem[] = [
    {
      message: { role: "user", content: "question before compaction" },
      contextItems: [],
    },
    {
      message: { role: "assistant", content: "answer before compaction" },
      contextItems: [],
      conversationSummary: "summary of the earlier conversation",
    },
    {
      message: { role: "user", content: "question after compaction" },
      contextItems: [],
    },
    {
      message: { role: "assistant", content: "answer after compaction" },
      contextItems: [],
    },
  ];

  function sentMessages(api: BaseLlmApi): any[] {
    const call = vi.mocked(api.chatCompletionStream).mock.calls[0];
    return (call?.[0] as any)?.messages ?? [];
  }

  it("should send only the items after the cutoff plus the restored summary", async () => {
    const llmApi = createLlmApi();

    await processStreamingResponse({
      chatHistory: history,
      model: mockModel,
      llmApi,
      abortController: new AbortController(),
      systemMessage: "system prompt",
    });

    const messages = sentMessages(llmApi);
    const contents = messages.map((message) => String(message.content ?? ""));

    // cutoff より前の会話は送らない
    expect(
      contents.some((content) =>
        content.includes("question before compaction"),
      ),
    ).toBe(false);
    expect(
      contents.some((content) => content.includes("answer before compaction")),
    ).toBe(false);
    // 要約は先頭の user メッセージとして復元する (gui の constructMessages と同じ文言)
    expect(contents[1]).toContain("summary of the earlier conversation");
    expect(contents[1]).toContain("これまでの会話の要約です。");
    // cutoff 以降の会話はそのまま送る
    expect(contents).toContain("question after compaction");
    expect(contents).toContain("answer after compaction");
  });

  it("should send the whole conversation when no cutoff exists", async () => {
    const llmApi = createLlmApi();

    await processStreamingResponse({
      chatHistory: history.filter((item) => !item.conversationSummary),
      model: mockModel,
      llmApi,
      abortController: new AbortController(),
      systemMessage: "system prompt",
    });

    const contents = sentMessages(llmApi).map((message) =>
      String(message.content ?? ""),
    );
    expect(contents).toContain("question before compaction");
    expect(contents).toContain("question after compaction");
  });
});
