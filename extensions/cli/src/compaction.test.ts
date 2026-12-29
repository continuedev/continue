// Modified in the "Continue非公式日本語版" fork (© Schwarzemona) - see FORK_CHANGES.md
import { ModelConfig } from "@continuedev/config-yaml";
import { BaseLlmApi } from "@continuedev/openai-adapters";
import type { ChatHistoryItem } from "core/index.js";
import { COMPACTION_USER_PROMPT } from "core/util/conversationCompaction.js";
import { convertToUnifiedHistory } from "core/util/messageConversion.js";
import { describe, expect, it, vi } from "vitest";

import {
  compactChatHistory,
  findCompactionIndex,
  getLlmHistory,
  selectManualCutoffIndex,
} from "./compaction.js";
import { processStreamingResponse } from "./stream/streamChatResponse.js";

// 要約生成は processStreamingResponse を経由するため、ここだけを mock する
vi.mock("./stream/streamChatResponse.js", () => ({
  processStreamingResponse: vi.fn(),
  streamChatResponse: vi.fn(),
}));

describe("compaction", () => {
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

  /** 要約ストリームの mock。返された requestItems は captured で参照できる */
  function mockSummaryStream(
    summary: string,
    captured?: { items: ChatHistoryItem[] },
  ) {
    const mock = vi.mocked(processStreamingResponse);
    mock.mockImplementation(async ({ chatHistory, callbacks }) => {
      if (captured) {
        captured.items = [...chatHistory];
      }
      callbacks?.onContent?.(summary);
      return {
        content: summary,
        finalContent: summary,
        toolCalls: [],
        shouldContinue: false,
      };
    });
    return mock;
  }

  describe("findCompactionIndex", () => {
    it("should find compaction marker in chat history", () => {
      const history = convertToUnifiedHistory([
        { role: "system", content: "System message" },
        { role: "user", content: "Hello" },
        { role: "assistant", content: "Hi there" },
        { role: "assistant", content: "Summary holder" },
        { role: "user", content: "Another message" },
      ]);
      history[3].conversationSummary = "This is a summary";

      expect(findCompactionIndex(history)).toBe(3);
    });

    it("should return null if no compaction marker found", () => {
      const history = convertToUnifiedHistory([
        { role: "system", content: "System message" },
        { role: "user", content: "Hello" },
        { role: "assistant", content: "Hi there" },
      ]);

      expect(findCompactionIndex(history)).toBeNull();
    });

    it("should return the latest compaction marker when multiple exist", () => {
      const history = convertToUnifiedHistory([
        { role: "system", content: "System message" },
        { role: "assistant", content: "First summary" },
        { role: "user", content: "Hello" },
        { role: "assistant", content: "Second summary" },
      ]);
      history[1].conversationSummary = "First summary";
      history[3].conversationSummary = "Second summary";

      // cutoff 以降のみが採用されるため、基準は常に最新の要約保持項目
      expect(findCompactionIndex(history)).toBe(3);
    });

    it("should return null for empty chat history", () => {
      expect(findCompactionIndex(convertToUnifiedHistory([]))).toBeNull();
    });

    it("should only match items with conversationSummary", () => {
      const history = convertToUnifiedHistory([
        { role: "system", content: "System compaction?" },
        { role: "user", content: "User compaction?" },
        { role: "assistant", content: "Real compaction" },
      ]);
      history[2].conversationSummary = "Real compaction";

      expect(findCompactionIndex(history)).toBe(2);
    });
  });

  describe("compactChatHistory", () => {
    it("should keep the whole history and attach the summary at the manual cutoff", async () => {
      const summary = "This is a summary of the conversation";
      mockSummaryStream(summary);

      const history = convertToUnifiedHistory([
        { role: "system", content: "System message" },
        { role: "user", content: "Hello" },
        { role: "assistant", content: "Hi there" },
        { role: "user", content: "Another question" },
        { role: "assistant", content: "Answer" },
      ]);

      const result = await compactChatHistory(history, mockModel, mockLlmApi);

      // 履歴は削除しない (gui と同じ方式)
      expect(result.history).toHaveLength(history.length);
      for (let i = 0; i < history.length; i++) {
        if (i !== result.compactionIndex) {
          expect(result.history[i]).toEqual(history[i]);
        }
      }
      expect(result.summary).toBe(summary);
      expect(result.history[result.compactionIndex].conversationSummary).toBe(
        summary,
      );
      // 手動圧縮の cutoff は「末尾 1 項目だけが残る」最後の選択位置
      expect(result.compactionIndex).toBe(history.length - 2);
    });

    it("should attach the summary at the given cutoff for auto compaction", async () => {
      const summary = "Auto summary";
      mockSummaryStream(summary);

      const history = convertToUnifiedHistory([
        { role: "system", content: "System message" },
        { role: "user", content: "Old question" },
        { role: "assistant", content: "Old answer" },
        { role: "user", content: "Recent question" },
        { role: "assistant", content: "Recent answer" },
      ]);

      const result = await compactChatHistory(history, mockModel, mockLlmApi, {
        cutoffIndex: 2,
      });

      expect(result.compactionIndex).toBe(2);
      expect(result.history[2].conversationSummary).toBe(summary);
      // cutoff より後ろの履歴だけが次のコンテキストへ採用される (先頭の system は保持)
      const llmHistory = getLlmHistory(result.history);
      expect(llmHistory.map((item) => item.message.content)).toEqual([
        "System message",
        `${summary}\n\nこれまでの会話の要約です。`,
        "Recent question",
        "Recent answer",
      ]);
    });

    it("should include the previous summary in the summarization range", async () => {
      const summary = "Merged summary";
      const captured: { items: ChatHistoryItem[] } = { items: [] };
      mockSummaryStream(summary, captured);

      const history = convertToUnifiedHistory([
        { role: "system", content: "System message" },
        { role: "assistant", content: "Old compaction holder" },
        { role: "user", content: "Question after first compaction" },
        { role: "assistant", content: "Answer" },
      ]);
      history[1].conversationSummary = "First summary text";

      const result = await compactChatHistory(history, mockModel, mockLlmApi, {
        cutoffIndex: 3,
      });

      // 以前の要約 (cutoff 前の最新 summary) も要約依頼へ含める (core と同じ扱い)
      const firstRequestItem = captured.items[0];
      expect(firstRequestItem.message.role).toBe("user");
      expect(firstRequestItem.message.content).toContain("First summary text");
      expect(firstRequestItem.message.content).toContain(
        "これまでの会話の要約です。",
      );
      expect(result.history[1].conversationSummary).toBe("First summary text");
    });

    it("should forward stream content and completion through callbacks", async () => {
      const onStreamContent = vi.fn();
      const mock = vi.mocked(processStreamingResponse);
      mock.mockImplementation(async ({ callbacks }) => {
        callbacks?.onContent?.("Summary ");
        callbacks?.onContent?.("content");
        return {
          content: "Summary content",
          finalContent: "Summary content",
          toolCalls: [],
          shouldContinue: false,
        };
      });

      const history = convertToUnifiedHistory([
        { role: "user", content: "Hello" },
        { role: "assistant", content: "Hi" },
      ]);

      const result = await compactChatHistory(history, mockModel, mockLlmApi, {
        callbacks: { onStreamContent },
      });

      expect(onStreamContent).toHaveBeenCalledWith("Summary ");
      expect(onStreamContent).toHaveBeenCalledWith("content");
      expect(result.summary).toBe("Summary content");
    });

    it("should report and rethrow stream errors", async () => {
      const mockError = new Error("Stream failed");
      const onError = vi.fn();
      vi.mocked(processStreamingResponse).mockRejectedValue(mockError);

      const history = convertToUnifiedHistory([
        { role: "user", content: "Hello" },
        { role: "assistant", content: "Hi" },
      ]);

      await expect(
        compactChatHistory(history, mockModel, mockLlmApi, {
          callbacks: { onError },
        }),
      ).rejects.toThrow("Stream failed");
      expect(onError).toHaveBeenCalledWith(mockError);
    });

    it("should fail without touching history when the stream is aborted", async () => {
      const abortController = new AbortController();
      vi.mocked(processStreamingResponse).mockImplementation(
        async ({ abortController: controller }) => {
          controller.abort();
          return {
            content: "途中で止まった要約",
            finalContent: "途中で止まった要約",
            toolCalls: [],
            shouldContinue: false,
          };
        },
      );

      const history = convertToUnifiedHistory([
        { role: "user", content: "Hello" },
        { role: "assistant", content: "Hi" },
      ]);

      await expect(
        compactChatHistory(history, mockModel, mockLlmApi, { abortController }),
      ).rejects.toThrow("中断");

      // 中断時は summary を添付しない (次以降の送信で履歴が失われないようにする)
      const summaryItem = history.find(
        (item) => item.conversationSummary !== undefined,
      );
      expect(summaryItem).toBeUndefined();
    });

    it("should fail when the model returns an empty summary", async () => {
      mockSummaryStream("   ");

      const history = convertToUnifiedHistory([
        { role: "user", content: "Hello" },
        { role: "assistant", content: "Hi" },
      ]);

      await expect(
        compactChatHistory(history, mockModel, mockLlmApi),
      ).rejects.toThrow("要約を生成できませんでした");
    });

    it("should send the compaction prompt as the last request item", async () => {
      const captured: { items: ChatHistoryItem[] } = { items: [] };
      mockSummaryStream("Summary", captured);

      const history = convertToUnifiedHistory([
        { role: "system", content: "System" },
        { role: "user", content: "Hello" },
        { role: "assistant", content: "Hi" },
      ]);

      await compactChatHistory(history, mockModel, mockLlmApi);

      const lastItem = captured.items[captured.items.length - 1];
      expect(lastItem.message).toEqual({
        role: "user",
        content: COMPACTION_USER_PROMPT,
      });
      // 手動 cutoff (index 1) までの会話項目 (system は除く) + 要約依頼
      expect(captured.items.map((item) => item.message.role)).toEqual([
        "user",
        "user",
      ]);
      // 要約生成の system プロンプトが設定されている
      const request = vi.mocked(processStreamingResponse).mock.calls[0][0];
      expect(request.systemMessage).toContain("Continueの要約機能");
      expect(request.tools).toBeUndefined();
    });

    it("should drop the oldest items when the request does not fit", async () => {
      const captured: { items: ChatHistoryItem[] } = { items: [] };
      mockSummaryStream("Summary", captured);

      // contextLength 4000 / maxTokens 1000 のため、要約依頼の予算は約 2900 token。
      // 古い項目を落とさないと収まらない長さの履歴を用意する
      const filler = (label: string) =>
        `${label} ${"long filler text ".repeat(900)}`;
      const history = convertToUnifiedHistory([
        { role: "user", content: filler("Oldest") },
        { role: "assistant", content: filler("Old answer") },
        { role: "user", content: filler("Middle") },
        { role: "assistant", content: filler("Newer answer") },
        { role: "user", content: "Newest" },
      ]);

      const result = await compactChatHistory(history, mockModel, mockLlmApi, {
        cutoffIndex: 4,
      });

      // 収まらない場合は古い項目から落とす (無限ループしない)
      const conversationItems = captured.items.filter(
        (item) =>
          item.message.content !== COMPACTION_USER_PROMPT &&
          item.message.role !== "system",
      );
      expect(conversationItems.length).toBeLessThan(history.length);
      expect(
        conversationItems.some((item) => item.message.content === "Newest"),
      ).toBe(true);
      // 履歴自体は全件保持されている
      expect(result.history).toHaveLength(history.length);
      expect(result.compactionIndex).toBe(4);
    });
  });

  describe("selectManualCutoffIndex", () => {
    it("should keep the last conversational item", () => {
      const history = convertToUnifiedHistory([
        { role: "system", content: "System" },
        { role: "user", content: "Hello" },
        { role: "assistant", content: "Hi" },
      ]);

      // cutoff 項目自体はコンテキストへ採用されないため、末尾 1 項目が残る位置が cutoff
      expect(selectManualCutoffIndex(history)).toBe(history.length - 2);
    });

    it("should keep a tool call round trip inside the summarized range", () => {
      const history: ChatHistoryItem[] = convertToUnifiedHistory([
        { role: "system", content: "System" },
        { role: "user", content: "Hello" },
        {
          role: "assistant",
          content: "Calling a tool",
          tool_calls: [{ id: "call_1" } as any],
        },
        { role: "user", content: "After the tool result" },
      ]);

      const cutoff = selectManualCutoffIndex(history);

      // tool 実行済みの項目を途中で割らず、末尾 1 項目だけを残す
      expect(cutoff).toBe(history.length - 2);
      expect((history[2].message as any).toolCalls).toBeDefined();
    });

    it("should report no target for empty or single item history", () => {
      expect(selectManualCutoffIndex([])).toBe(-1);
      const single = convertToUnifiedHistory([
        { role: "user", content: "Hello" },
      ]);
      expect(selectManualCutoffIndex(single)).toBe(-1);
    });
  });
});
