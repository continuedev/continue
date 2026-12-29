// File name: streamChatResponse.reasoning.test.ts
// © 2026 Schwarzemona All rights reserved.
/**
 * llama.cpp等のreasoning_contentチャネルの扱いを検証する:
 * - processStreamingResponseが推論文を蓄積しonReasoningを呼ぶ
 * - streamChatResponseが推論文をhandleToolCallsへ渡す
 */
import { ModelConfig } from "@continuedev/config-yaml";
import { BaseLlmApi } from "@continuedev/openai-adapters";
import type { ChatHistoryItem } from "core/index.js";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  processStreamingResponse,
  streamChatResponse,
} from "./streamChatResponse.js";

vi.mock("../compaction.js", () => ({
  compactChatHistory: vi.fn(),
  pruneLastMessage: vi.fn((history) => history.slice(0, -1)),
  shouldAutoCompact: vi.fn(),
  selectAutoCompactionCutoffIndex: vi.fn(() => -1),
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
      isReady: vi.fn(() => false),
      getHistory: vi.fn(() => []),
    },
    model: {
      isReady: vi.fn(() => false),
      getState: vi.fn(() => ({ reasoningEffort: null })),
    },
  },
  serviceContainer: {
    get: vi.fn().mockResolvedValue({
      permissions: { defaultPermission: "allow" },
    }),
  },
  SERVICE_NAMES: {
    TOOL_PERMISSIONS: "toolPermissions",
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

const mockModel = {
  provider: "llama.cpp",
  name: "thinking-model",
  model: "thinking-model",
  defaultCompletionOptions: {
    contextLength: 8192,
    maxTokens: 2048,
  },
} as ModelConfig;

function reasoningChunk(reasoning: string): any {
  return {
    id: "test",
    object: "chat.completion.chunk",
    created: Date.now(),
    model: "thinking-model",
    choices: [
      {
        index: 0,
        // reasoning_contentはOpenAI SDK型には存在しないllama.cpp拡張
        delta: { reasoning_content: reasoning },
        finish_reason: null,
      },
    ],
  };
}

function contentChunk(content: string): any {
  return {
    id: "test",
    object: "chat.completion.chunk",
    created: Date.now(),
    model: "thinking-model",
    choices: [{ index: 0, delta: { content }, finish_reason: null }],
  };
}

/** Responses APIブリッジ(openai-adapters)が送出する delta.reasoning.content 形式 */
function bridgeReasoningChunk(text: string): any {
  return {
    id: "test",
    object: "chat.completion.chunk",
    created: Date.now(),
    model: "thinking-model",
    choices: [
      {
        index: 0,
        delta: { reasoning: { content: [{ type: "reasoning_text", text }] } },
        finish_reason: null,
      },
    ],
  };
}

/** Anthropic等のsignatureチャネル */
function signatureChunk(signature: string): any {
  return {
    id: "test",
    object: "chat.completion.chunk",
    created: Date.now(),
    model: "thinking-model",
    choices: [
      {
        index: 0,
        delta: { reasoning_signature: signature },
        finish_reason: null,
      },
    ],
  };
}

describe("reasoning_content handling (llama.cpp)", () => {
  let mockLlmApi: BaseLlmApi;
  let abortController: AbortController;

  beforeEach(() => {
    vi.clearAllMocks();
    abortController = new AbortController();
  });

  it("processStreamingResponse accumulates reasoning and fires onReasoning", async () => {
    mockLlmApi = {
      chatCompletionStream: vi.fn().mockResolvedValue({
        [Symbol.asyncIterator]: async function* () {
          yield reasoningChunk("まず考えよう。");
          yield contentChunk("回答");
          yield reasoningChunk("次に確認。");
        },
      }),
    } as unknown as BaseLlmApi;

    const onReasoning = vi.fn();
    const result = await processStreamingResponse({
      chatHistory: [
        { message: { role: "user", content: "hi" }, contextItems: [] },
      ],
      model: mockModel,
      llmApi: mockLlmApi,
      abortController,
      systemMessage: "sys",
      callbacks: { onContent: vi.fn(), onReasoning },
    });

    expect(result.content).toBe("回答");
    expect(result.reasoning).toBe("まず考えよう。次に確認。");
    expect(onReasoning).toHaveBeenCalledTimes(2);
    expect(onReasoning).toHaveBeenCalledWith("まず考えよう。");
    expect(onReasoning).toHaveBeenCalledWith("次に確認。");
  });

  it("streamChatResponse passes reasoning to handleToolCalls for history storage", async () => {
    mockLlmApi = {
      chatCompletionStream: vi.fn().mockResolvedValue({
        [Symbol.asyncIterator]: async function* () {
          yield reasoningChunk("推論中…");
          yield contentChunk("最終回答");
        },
      }),
    } as unknown as BaseLlmApi;

    const chatHistory: ChatHistoryItem[] = [
      { message: { role: "user", content: "質問" }, contextItems: [] },
    ];

    await streamChatResponse(
      chatHistory,
      mockModel,
      mockLlmApi,
      abortController,
      { onContent: vi.fn() },
    );

    // handleToolCallsは推論文を受け取り、thinking→assistantの順で履歴へ保存する責務を持つ
    const { handleToolCalls } = await import("./handleToolCalls.js");
    expect(handleToolCalls).toHaveBeenCalledTimes(1);
    const callArg = vi.mocked(handleToolCalls).mock.calls[0][0];
    expect(callArg.content).toBe("最終回答");
    expect(callArg.reasoning).toBe("推論中…");
  });

  it("processStreamingResponse captures Responses-bridge delta.reasoning.content", async () => {
    mockLlmApi = {
      chatCompletionStream: vi.fn().mockResolvedValue({
        [Symbol.asyncIterator]: async function* () {
          yield bridgeReasoningChunk("ブリッジ経由の推論");
          yield contentChunk("回答");
        },
      }),
    } as unknown as BaseLlmApi;

    const onReasoning = vi.fn();
    const result = await processStreamingResponse({
      chatHistory: [
        { message: { role: "user", content: "hi" }, contextItems: [] },
      ],
      model: mockModel,
      llmApi: mockLlmApi,
      abortController,
      systemMessage: "sys",
      callbacks: { onContent: vi.fn(), onReasoning },
    });

    expect(result.reasoning).toBe("ブリッジ経由の推論");
    expect(onReasoning).toHaveBeenCalledWith("ブリッジ経由の推論");
  });

  it("sends reasoning_effort from the model service override", async () => {
    const { services } = await import("../services/index.js");
    vi.mocked(services.model.isReady).mockReturnValueOnce(true);
    vi.mocked(services.model.getState).mockReturnValueOnce({
      reasoningEffort: "high",
    } as any);

    mockLlmApi = {
      chatCompletionStream: vi.fn().mockResolvedValue({
        [Symbol.asyncIterator]: async function* () {
          yield contentChunk("ok");
        },
      }),
    } as unknown as BaseLlmApi;

    await processStreamingResponse({
      chatHistory: [
        { message: { role: "user", content: "hi" }, contextItems: [] },
      ],
      model: mockModel,
      llmApi: mockLlmApi,
      abortController,
      systemMessage: "sys",
      callbacks: { onContent: vi.fn() },
    });

    const body = vi.mocked(mockLlmApi.chatCompletionStream).mock.calls[0][0];
    expect((body as { reasoning_effort?: string }).reasoning_effort).toBe(
      "high",
    );
  });

  it('sends "none" when override is set to explicit thinking off', async () => {
    const { services } = await import("../services/index.js");
    vi.mocked(services.model.isReady).mockReturnValueOnce(true);
    vi.mocked(services.model.getState).mockReturnValueOnce({
      reasoningEffort: "none",
    } as any);

    mockLlmApi = {
      chatCompletionStream: vi.fn().mockResolvedValue({
        [Symbol.asyncIterator]: async function* () {
          yield contentChunk("ok");
        },
      }),
    } as unknown as BaseLlmApi;

    await processStreamingResponse({
      chatHistory: [
        { message: { role: "user", content: "hi" }, contextItems: [] },
      ],
      model: mockModel,
      llmApi: mockLlmApi,
      abortController,
      systemMessage: "sys",
      callbacks: { onContent: vi.fn() },
    });

    const body = vi.mocked(mockLlmApi.chatCompletionStream).mock.calls[0][0];
    expect((body as { reasoning_effort?: string }).reasoning_effort).toBe(
      "none",
    );
  });

  it("captures reasoning_signature from Anthropic-style chunks", async () => {
    mockLlmApi = {
      chatCompletionStream: vi.fn().mockResolvedValue({
        [Symbol.asyncIterator]: async function* () {
          yield reasoningChunk("思考テキスト");
          yield signatureChunk("sig_x");
          yield contentChunk("回答");
        },
      }),
    } as unknown as BaseLlmApi;

    const result = await processStreamingResponse({
      chatHistory: [
        { message: { role: "user", content: "hi" }, contextItems: [] },
      ],
      model: mockModel,
      llmApi: mockLlmApi,
      abortController,
      systemMessage: "sys",
      callbacks: { onContent: vi.fn() },
    });

    expect(result.reasoning).toBe("思考テキスト");
    expect(result.signature).toBe("sig_x");
  });

  it("streamChatResponse passes signature to handleToolCalls", async () => {
    mockLlmApi = {
      chatCompletionStream: vi.fn().mockResolvedValue({
        [Symbol.asyncIterator]: async function* () {
          yield reasoningChunk("推論中…");
          yield signatureChunk("sig_y");
          yield contentChunk("最終回答");
        },
      }),
    } as unknown as BaseLlmApi;

    const chatHistory: ChatHistoryItem[] = [
      { message: { role: "user", content: "質問" }, contextItems: [] },
    ];

    await streamChatResponse(
      chatHistory,
      mockModel,
      mockLlmApi,
      abortController,
      { onContent: vi.fn() },
    );

    const { handleToolCalls } = await import("./handleToolCalls.js");
    const callArg = vi.mocked(handleToolCalls).mock.calls[0][0];
    expect(callArg.reasoning).toBe("推論中…");
    expect(callArg.reasoningSignature).toBe("sig_y");
  });

  it("handleToolCalls stores thinking before assistant even when content is empty", async () => {
    // handleToolCallsの保存挙動(fallbackパス)を直接検証する
    const { handleToolCalls: actualHandleToolCalls } = await vi.importActual<
      typeof import("./handleToolCalls.js")
    >("./handleToolCalls.js");

    const chatHistory: ChatHistoryItem[] = [];

    await actualHandleToolCalls({
      toolCalls: [],
      chatHistory,
      content: "",
      reasoning: "熟考した",
      callbacks: undefined,
      isHeadless: false,
    });

    expect(chatHistory.map((item) => item.message.role)).toEqual(["thinking"]);

    // 次ターン送信時には reasoning_content としてassistantへマージされる
    const { convertFromUnifiedHistory } =
      await import("core/util/messageConversion.js");
    const sent = convertFromUnifiedHistory(chatHistory);
    // 後続assistantがないthinkingは単独送信されない
    expect(sent).toHaveLength(0);
  });

  it("sends medium by default when no override or config effort is set", async () => {
    mockLlmApi = {
      chatCompletionStream: vi.fn().mockResolvedValue({
        [Symbol.asyncIterator]: async function* () {
          yield contentChunk("ok");
        },
      }),
    } as unknown as BaseLlmApi;

    await processStreamingResponse({
      chatHistory: [
        { message: { role: "user", content: "hi" }, contextItems: [] },
      ],
      model: mockModel,
      llmApi: mockLlmApi,
      abortController,
      systemMessage: "sys",
      callbacks: { onContent: vi.fn() },
    });

    const body = vi.mocked(mockLlmApi.chatCompletionStream).mock.calls[0][0];
    expect((body as { reasoning_effort?: string }).reasoning_effort).toBe(
      "medium",
    );
  });

  it("maps config reasoning:false to none (forced off)", async () => {
    const offModel = {
      ...mockModel,
      defaultCompletionOptions: {
        ...mockModel.defaultCompletionOptions,
        reasoning: false,
      },
    } as ModelConfig;

    mockLlmApi = {
      chatCompletionStream: vi.fn().mockResolvedValue({
        [Symbol.asyncIterator]: async function* () {
          yield contentChunk("ok");
        },
      }),
    } as unknown as BaseLlmApi;

    await processStreamingResponse({
      chatHistory: [
        { message: { role: "user", content: "hi" }, contextItems: [] },
      ],
      model: offModel,
      llmApi: mockLlmApi,
      abortController,
      systemMessage: "sys",
      callbacks: { onContent: vi.fn() },
    });

    const body = vi.mocked(mockLlmApi.chatCompletionStream).mock.calls[0][0];
    expect((body as { reasoning_effort?: string }).reasoning_effort).toBe(
      "none",
    );
  });
});
