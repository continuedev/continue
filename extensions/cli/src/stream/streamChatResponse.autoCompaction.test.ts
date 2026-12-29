// Modified in the "Continue非公式日本語版" fork (© Schwarzemona) - see FORK_CHANGES.md
import type { ChatHistoryItem } from "core/index.js";
import { convertToUnifiedHistory } from "core/util/messageConversion.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setAutoCompactionEnabled } from "../util/autoCompactionFlag.js";
import { handleAutoCompaction } from "./streamChatResponse.autoCompaction.js";

// Mock dependencies
vi.mock("../compaction.js", () => ({
  compactChatHistory: vi.fn(),
  shouldAutoCompact: vi.fn(),
  selectAutoCompactionCutoffIndex: vi.fn(),
  getAutoCompactMessage: vi.fn(),
}));

vi.mock("../session.js", () => ({
  createSession: vi.fn((history) => ({
    sessionId: "test",
    title: "Test",
    workspaceDirectory: "/test",
    history,
  })),
  saveSession: vi.fn(),
  updateSessionHistory: vi.fn(),
  trackSessionUsage: vi.fn(),
}));

vi.mock("../util/tokenizer.js", () => ({
  countChatHistoryItemTokens: vi.fn(() => 100), // Mock return value
}));

vi.mock("../util/formatError.js", () => ({
  formatError: vi.fn((error) => error.message || String(error)),
}));

vi.mock("../util/logger.js", () => ({
  logger: {
    info: vi.fn(),
    debug: vi.fn(),
    error: vi.fn(),
    warn: vi.fn(),
  },
}));

vi.mock("../services/index.js", () => ({
  services: {
    systemMessage: {
      getSystemMessage: vi.fn(() => Promise.resolve("System message")),
    },
    toolPermissions: {
      getState: vi.fn(() => ({ currentMode: "enabled" })),
    },
  },
}));

vi.mock("os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("os")>();
  return {
    ...actual,
    homedir: vi.fn(() => "/home/test"),
  };
});

describe("handleAutoCompaction", () => {
  const mockModel = {
    provider: "openai",
    name: "gpt-4",
    model: "gpt-4",
    defaultCompletionOptions: {
      contextLength: 8192,
      maxTokens: 2048,
    },
  } as any;

  const mockLlmApi = {} as any;
  const mockChatHistory: ChatHistoryItem[] = convertToUnifiedHistory([
    { role: "system", content: "You are a helpful assistant." },
    { role: "user", content: "Hello" },
    { role: "assistant", content: "Hi there!" },
    { role: "user", content: "Another question" },
  ]);

  /** cutoff 項目へ summary が添付された全履歴 (cutoff 以降のみが次の context へ採用される) */
  function buildCompactionResult(cutoffIndex: number) {
    const history = mockChatHistory.map((item, index) =>
      index === cutoffIndex
        ? { ...item, conversationSummary: "Conversation summary..." }
        : item,
    );
    return {
      history,
      compactionIndex: cutoffIndex,
      summary: "Conversation summary...",
    };
  }

  beforeEach(() => {
    vi.clearAllMocks();
    setAutoCompactionEnabled(true);
  });

  afterEach(() => {
    setAutoCompactionEnabled(true);
  });

  it("should return original history when auto-compaction is not needed", async () => {
    const { shouldAutoCompact } = await import("../compaction.js");

    vi.mocked(shouldAutoCompact).mockReturnValue(false);

    const result = await handleAutoCompaction(
      mockChatHistory,
      mockModel,
      mockLlmApi,
      {},
    );

    expect(result).toEqual({
      chatHistory: mockChatHistory,
      compactionIndex: null,
      wasCompacted: false,
    });

    expect(shouldAutoCompact).toHaveBeenCalledWith({
      chatHistory: mockChatHistory,
      model: mockModel,
      systemMessage: undefined,
      tools: undefined,
    });
  });

  it("should return original history when auto-compaction is disabled", async () => {
    const { compactChatHistory, shouldAutoCompact } =
      await import("../compaction.js");
    setAutoCompactionEnabled(false);

    const result = await handleAutoCompaction(
      mockChatHistory,
      mockModel,
      mockLlmApi,
      {},
    );

    // --no-auto-compact では閾値判定すら行わない
    expect(shouldAutoCompact).not.toHaveBeenCalled();
    expect(compactChatHistory).not.toHaveBeenCalled();
    expect(result.wasCompacted).toBe(false);
    expect(result.chatHistory).toBe(mockChatHistory);
  });

  it("should skip compaction when no usable cutoff index is selectable", async () => {
    const {
      compactChatHistory,
      selectAutoCompactionCutoffIndex,
      shouldAutoCompact,
    } = await import("../compaction.js");

    vi.mocked(shouldAutoCompact).mockReturnValue(true);
    vi.mocked(selectAutoCompactionCutoffIndex).mockReturnValue(-1);

    const result = await handleAutoCompaction(
      mockChatHistory,
      mockModel,
      mockLlmApi,
      {},
    );

    expect(compactChatHistory).not.toHaveBeenCalled();
    expect(result).toEqual({
      chatHistory: mockChatHistory,
      compactionIndex: null,
      wasCompacted: false,
    });
  });

  it("should attach the summary at the cutoff and keep the whole history", async () => {
    const {
      compactChatHistory,
      getAutoCompactMessage,
      selectAutoCompactionCutoffIndex,
      shouldAutoCompact,
    } = await import("../compaction.js");
    const { updateSessionHistory } = await import("../session.js");

    vi.mocked(shouldAutoCompact).mockReturnValue(true);
    vi.mocked(selectAutoCompactionCutoffIndex).mockReturnValue(1);
    vi.mocked(getAutoCompactMessage).mockReturnValue("Auto-compacting...");

    const compactionResult = buildCompactionResult(1);
    vi.mocked(compactChatHistory).mockResolvedValue(compactionResult);

    const mockCallbacks = { onSystemMessage: vi.fn() };

    const result = await handleAutoCompaction(
      mockChatHistory,
      mockModel,
      mockLlmApi,
      { isHeadless: false, callbacks: mockCallbacks },
    );

    expect(selectAutoCompactionCutoffIndex).toHaveBeenCalledWith(
      mockChatHistory,
      mockModel,
    );
    expect(getAutoCompactMessage).toHaveBeenCalledWith(mockModel);
    expect(compactChatHistory).toHaveBeenCalledWith(
      mockChatHistory,
      mockModel,
      mockLlmApi,
      expect.objectContaining({ cutoffIndex: 1 }),
    );
    // 履歴は削除せず、summary 添付済みの全履歴をセッションへ保存する
    expect(updateSessionHistory).toHaveBeenCalledWith(compactionResult.history);
    expect(vi.mocked(updateSessionHistory).mock.calls[0][0]).toHaveLength(
      mockChatHistory.length,
    );

    expect(mockCallbacks.onSystemMessage).toHaveBeenCalledWith(
      "Auto-compacting...",
    );
    expect(mockCallbacks.onSystemMessage).toHaveBeenCalledWith(
      "Chat history auto-compacted successfully.",
    );

    expect(result).toEqual({
      chatHistory: compactionResult.history,
      compactionIndex: 1,
      wasCompacted: true,
    });
  });

  it("should handle compaction errors gracefully", async () => {
    const {
      compactChatHistory,
      getAutoCompactMessage,
      selectAutoCompactionCutoffIndex,
      shouldAutoCompact,
    } = await import("../compaction.js");
    const { logger } = await import("../util/logger.js");

    vi.mocked(shouldAutoCompact).mockReturnValue(true);
    vi.mocked(selectAutoCompactionCutoffIndex).mockReturnValue(1);
    vi.mocked(getAutoCompactMessage).mockReturnValue("Auto-compacting...");
    vi.mocked(compactChatHistory).mockRejectedValue(
      new Error("Compaction failed"),
    );

    const mockCallbacks = { onSystemMessage: vi.fn() };

    const result = await handleAutoCompaction(
      mockChatHistory,
      mockModel,
      mockLlmApi,
      { isHeadless: false, callbacks: mockCallbacks },
    );

    expect(logger.error).toHaveBeenCalledWith(
      expect.stringContaining("Auto-compaction error"),
    );
    expect(mockCallbacks.onSystemMessage).toHaveBeenCalledWith(
      expect.stringContaining("Warning: Auto-compaction error"),
    );

    // Should return original history on error
    expect(result.wasCompacted).toBe(false);
    expect(result).toEqual({
      chatHistory: mockChatHistory,
      compactionIndex: null,
      wasCompacted: false,
    });
  });

  it("should stay silent when the summary stream is aborted by the user", async () => {
    const {
      compactChatHistory,
      getAutoCompactMessage,
      selectAutoCompactionCutoffIndex,
      shouldAutoCompact,
    } = await import("../compaction.js");
    const { logger } = await import("../util/logger.js");

    const abortController = new AbortController();
    vi.mocked(shouldAutoCompact).mockReturnValue(true);
    vi.mocked(selectAutoCompactionCutoffIndex).mockReturnValue(1);
    vi.mocked(getAutoCompactMessage).mockReturnValue("Auto-compacting...");
    vi.mocked(compactChatHistory).mockImplementation(async () => {
      abortController.abort();
      throw new Error("圧縮が中断されました");
    });

    const mockCallbacks = { onSystemMessage: vi.fn() };

    const result = await handleAutoCompaction(
      mockChatHistory,
      mockModel,
      mockLlmApi,
      { isHeadless: false, callbacks: mockCallbacks, abortController },
    );

    // 中断はエラーとして扱わない (警告を出さず履歴も変えない)
    expect(logger.error).not.toHaveBeenCalled();
    expect(mockCallbacks.onSystemMessage).not.toHaveBeenCalledWith(
      expect.stringContaining("Warning"),
    );
    expect(result).toEqual({
      chatHistory: mockChatHistory,
      compactionIndex: null,
      wasCompacted: false,
    });
  });

  it("should pass the abort controller to the summary generation", async () => {
    const {
      compactChatHistory,
      getAutoCompactMessage,
      selectAutoCompactionCutoffIndex,
      shouldAutoCompact,
    } = await import("../compaction.js");

    const abortController = new AbortController();
    vi.mocked(shouldAutoCompact).mockReturnValue(true);
    vi.mocked(selectAutoCompactionCutoffIndex).mockReturnValue(1);
    vi.mocked(getAutoCompactMessage).mockReturnValue("Auto-compacting...");
    vi.mocked(compactChatHistory).mockResolvedValue(buildCompactionResult(1));

    await handleAutoCompaction(mockChatHistory, mockModel, mockLlmApi, {
      abortController,
    });

    expect(
      vi.mocked(compactChatHistory).mock.calls[0][3]?.abortController,
    ).toBe(abortController);
  });

  it("should not call system message callback in headless mode", async () => {
    const {
      compactChatHistory,
      getAutoCompactMessage,
      selectAutoCompactionCutoffIndex,
      shouldAutoCompact,
    } = await import("../compaction.js");

    vi.mocked(shouldAutoCompact).mockReturnValue(true);
    vi.mocked(selectAutoCompactionCutoffIndex).mockReturnValue(1);
    vi.mocked(getAutoCompactMessage).mockReturnValue("Auto-compacting...");
    vi.mocked(compactChatHistory).mockResolvedValue(buildCompactionResult(1));

    const mockCallbacks = { onSystemMessage: vi.fn() };

    await handleAutoCompaction(mockChatHistory, mockModel, mockLlmApi, {
      isHeadless: true,
      callbacks: mockCallbacks,
    });

    expect(mockCallbacks.onSystemMessage).not.toHaveBeenCalled();
  });

  it("should handle missing model gracefully", async () => {
    const result = await handleAutoCompaction(
      mockChatHistory,
      null as any,
      mockLlmApi,
      {},
    );

    expect(result).toEqual({
      chatHistory: mockChatHistory,
      compactionIndex: null,
      wasCompacted: false,
    });
  });
});
