// File name: streamChatResponse.noAutoContinuation.test.ts
// © 2026 Schwarzemona All rights reserved.
import { ModelConfig } from "@continuedev/config-yaml";
import { BaseLlmApi } from "@continuedev/openai-adapters";
import type { ChatHistoryItem } from "core/index.js";
import { convertToUnifiedHistory } from "core/util/messageConversion.js";
import type { ChatCompletionChunk } from "openai/resources/chat/completions.mjs";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { streamChatResponse } from "./streamChatResponse.js";

// Mock all dependencies
vi.mock("../compaction.js", () => ({
  compactChatHistory: vi.fn(),
  pruneLastMessage: vi.fn((history) => history.slice(0, -1)),
  shouldAutoCompact: vi.fn(),
  selectAutoCompactionCutoffIndex: vi.fn(() => -1),
  // 圧縮 cutoff 以降のみを採用するビュー (ここでは全履歴をそのまま返す)
  getLlmHistory: (history: ChatHistoryItem[]) => history,
}));

vi.mock("../session.js", () => ({
  updateSessionHistory: vi.fn(),
  trackSessionUsage: vi.fn(),
}));

vi.mock("../util/tokenizer.js", () => ({
  countChatHistoryItemTokens: vi.fn(() => 100),
  validateContextLength: vi.fn(() => ({ isValid: true })),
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
      isHeadless: vi.fn(() => false),
    },
    chatHistory: {
      isReady: vi.fn(() => true),
      getHistory: vi.fn(() => []),
      setHistory: vi.fn(),
      addUserMessage: vi.fn(),
    },
  },
}));

vi.mock("./handleToolCalls.js", () => ({
  handleToolCalls: vi.fn(() => Promise.resolve(false)),
  getRequestTools: vi.fn(() => Promise.resolve([])),
}));

vi.mock("./streamChatResponse.compactionHelpers.js", () => ({
  handlePreApiCompaction: vi.fn((chatHistory) =>
    Promise.resolve({ chatHistory, wasCompacted: false }),
  ),
  handleNormalAutoCompaction: vi.fn((chatHistory) =>
    Promise.resolve({ chatHistory, wasCompacted: false }),
  ),
}));

describe("streamChatResponse - no user-authored auto-continuation", () => {
  const mockModel: ModelConfig = {
    provider: "openai",
    name: "gpt-4",
    model: "gpt-4",
    defaultCompletionOptions: {
      contextLength: 8192,
      maxTokens: 2048,
    },
  };

  let mockLlmApi: BaseLlmApi;
  let mockAbortController: AbortController;
  let chatHistory: ChatHistoryItem[];
  let chunks: ChatCompletionChunk[];
  let _responseCount: number;

  function contentChunk(content: string): ChatCompletionChunk {
    return {
      id: "test",
      object: "chat.completion.chunk",
      created: Date.now(),
      model: "test-model",
      choices: [
        {
          index: 0,
          delta: { content },
          finish_reason: null,
        },
      ],
    };
  }

  beforeEach(() => {
    vi.clearAllMocks();
    _responseCount = 0;
    chunks = [contentChunk("Initial response")];
    chatHistory = convertToUnifiedHistory([{ role: "user", content: "Hello" }]);

    mockLlmApi = {
      chatCompletionStream: vi.fn().mockImplementation(async function* () {
        _responseCount++;
        for (const chunk of chunks) {
          yield chunk;
        }
      }),
    } as unknown as BaseLlmApi;

    mockAbortController = {
      signal: { aborted: false },
      abort: vi.fn(),
    } as unknown as AbortController;
  });

  it("does not add a fake user continuation after normal compaction", async () => {
    const { services } = await import("../services/index.js");
    const { handleNormalAutoCompaction } =
      await import("./streamChatResponse.compactionHelpers.js");
    const { logger } = await import("../util/logger.js");

    vi.mocked(services.chatHistory.getHistory).mockReturnValue(chatHistory);

    // 自動圧縮が走っても、ユーザー発言を装う continue は追加しない
    vi.mocked(handleNormalAutoCompaction).mockResolvedValue({
      chatHistory,
      wasCompacted: true,
    });

    let callCount = 0;
    mockLlmApi.chatCompletionStream = vi
      .fn()
      .mockImplementation(async function* () {
        callCount++;
        yield contentChunk("First response");
      }) as any;

    await streamChatResponse(
      chatHistory,
      mockModel,
      mockLlmApi,
      mockAbortController,
    );

    expect(services.chatHistory.addUserMessage).not.toHaveBeenCalled();
    expect(callCount).toBe(1);
    expect(logger.debug).not.toHaveBeenCalledWith(
      "Added continuation message after compaction",
    );
  });

  it("does not add a fake user continuation after pre-API compaction", async () => {
    const { services } = await import("../services/index.js");
    const { handlePreApiCompaction } =
      await import("./streamChatResponse.compactionHelpers.js");

    vi.mocked(services.chatHistory.getHistory).mockReturnValue(chatHistory);

    vi.mocked(handlePreApiCompaction).mockResolvedValue({
      chatHistory,
      wasCompacted: true,
    });

    let callCount = 0;
    mockLlmApi.chatCompletionStream = vi
      .fn()
      .mockImplementation(async function* () {
        callCount++;
        yield contentChunk("First response");
      }) as any;

    await streamChatResponse(
      chatHistory,
      mockModel,
      mockLlmApi,
      mockAbortController,
    );

    expect(services.chatHistory.addUserMessage).not.toHaveBeenCalled();
    expect(callCount).toBe(1);
  });
});
