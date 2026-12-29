// Modified in the "Continue非公式日本語版" fork (© Schwarzemona) - see FORK_CHANGES.md
import { ModelConfig } from "@continuedev/config-yaml";
import { BaseLlmApi } from "@continuedev/openai-adapters";
import { convertToUnifiedHistory } from "core/util/messageConversion.js";
import { describe, expect, it, vi } from "vitest";

import { compactChatHistory } from "./compaction.js";
import { processStreamingResponse } from "./stream/streamChatResponse.js";

// 要約生成は processStreamingResponse を経由する
vi.mock("./stream/streamChatResponse.js", () => ({
  processStreamingResponse: vi.fn(),
  streamChatResponse: vi.fn(),
}));

describe("compaction request fitting", () => {
  const mockModel: ModelConfig = {
    name: "test-model",
    provider: "test",
    model: "test-model",
    defaultCompletionOptions: {
      maxTokens: 1000,
      contextLength: 4000,
    },
  };

  const mockLlmApi = {} as BaseLlmApi;

  function mockSummaryStream(summary: string) {
    vi.mocked(processStreamingResponse).mockImplementation(
      async ({ callbacks }) => {
        callbacks?.onContent?.(summary);
        return {
          content: summary,
          finalContent: summary,
          toolCalls: [],
          shouldContinue: false,
        };
      },
    );
  }

  it("should finish without looping when the request can never fit", async () => {
    mockSummaryStream("Summary");

    // 予算 (contextLength - 出力予約 - 安全バッファ) を大きく超える単項目の履歴
    const history = convertToUnifiedHistory([
      { role: "user", content: "huge filler ".repeat(3000) },
      { role: "assistant", content: "last answer" },
    ]);

    const result = await compactChatHistory(history, mockModel, mockLlmApi);

    // ループで停止せず、要約は添付され履歴は保持される
    expect(result.history).toHaveLength(history.length);
    expect(result.history[result.compactionIndex].conversationSummary).toBe(
      "Summary",
    );
    // 要約依頼は最低 1 項目 + 要約依頼の構成まで削られる
    const requestItems = vi.mocked(processStreamingResponse).mock.calls[0][0]
      .chatHistory;
    expect(requestItems.length).toBeLessThanOrEqual(2);
  });

  it("should finish without looping when the oldest item is also the cutoff", async () => {
    mockSummaryStream("Summary");

    const history = convertToUnifiedHistory([
      { role: "user", content: "huge filler ".repeat(3000) },
    ]);

    // 1 項目しかないと cutoff を選べないため圧縮対象なしで終わる
    await expect(
      compactChatHistory(history, mockModel, mockLlmApi),
    ).rejects.toThrow("圧縮対象の会話履歴がありません");
  });

  it("should keep the tail of a long history in the summarization request", async () => {
    mockSummaryStream("Summary");

    const history = convertToUnifiedHistory(
      Array.from({ length: 40 }, (_, i) => ({
        role: i % 2 === 0 ? ("user" as const) : ("assistant" as const),
        content: `message ${i} ${"filler ".repeat(120)}`,
      })),
    );

    const cutoffIndex = history.length - 2;
    const result = await compactChatHistory(history, mockModel, mockLlmApi, {
      cutoffIndex,
    });

    const requestItems = vi.mocked(processStreamingResponse).mock.calls[0][0]
      .chatHistory;
    // 送信品数は予算内に収まり、末尾側の項目は残る
    expect(requestItems.length).toBeLessThan(history.length);
    expect(
      requestItems.some(
        (item) =>
          typeof item.message.content === "string" &&
          item.message.content.startsWith(`message ${cutoffIndex}`),
      ),
    ).toBe(true);
    // 履歴は全件保持
    expect(result.history).toHaveLength(history.length);
  });
});
