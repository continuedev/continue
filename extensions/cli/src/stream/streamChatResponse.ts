// Modified in the "Continue非公式日本語版" fork (© Schwarzemona) - see FORK_CHANGES.md
import { ModelConfig } from "@continuedev/config-yaml";
import { BaseLlmApi } from "@continuedev/openai-adapters";
import type { ChatHistoryItem } from "core/index.js";
import { convertFromUnifiedHistoryWithSystemMessage } from "core/util/messageConversion.js";
import * as dotenv from "dotenv";
import type {
  ChatCompletionMessageParam,
  ChatCompletionTool,
} from "openai/resources.mjs";

import { getLlmHistory, pruneLastMessage } from "../compaction.js";
import { t } from "../i18n.js";
import { services } from "../services/index.js";
import type { ModelService } from "../services/ModelService.js";
import type { CliReasoningEffort } from "../services/types.js";
import { applyChatCompletionToolOverrides } from "../tools/applyToolOverrides.js";
import { ToolCall } from "../tools/index.js";
import { getToolName } from "../util/chatCompletionTools.js";
import {
  chatCompletionStreamWithBackoff,
  isContextLengthError,
  withExponentialBackoff,
} from "../util/exponentialBackoff.js";
import { logger } from "../util/logger.js";
import { validateContextLength } from "../util/tokenizer.js";

import { getRequestTools, handleToolCalls } from "./handleToolCalls.js";
import {
  handleNormalAutoCompaction,
  handlePreApiCompaction,
} from "./streamChatResponse.compactionHelpers.js";
import {
  calculateStreamCost,
  excludeSystemHistoryItems,
  extractReasoningDeltaText,
  processChunkContent,
  processToolCallDelta,
  trackFirstTokenTime,
} from "./streamChatResponse.helpers.js";
import {
  getDefaultCompletionOptions,
  StreamCallbacks,
} from "./streamChatResponse.types.js";

/**
 * 送信すべき推論強度を解決する。
 * 原則は ModelService の状態(初期値 "medium")で、/reasoning_effort で変更できる。
 * - "none" は思考の明示オフ。アダプターが provider 固有の無効化フィールドへ変換する
 *   (llama.cpp: chat_template_kwargs.enable_thinking:false / Anthropic: thinking:disabled /
 *   Gemini: thinkingBudget:0)。GUI(core)の推論OFF(強制無効化)と同じ意味づけ。
 * - サービス未準備のフォールバックとして yaml 設定を緩く読む(reasoningEffort > reasoning:false→"none" > "medium")。
 */
function resolveReasoningEffort(model: ModelConfig): CliReasoningEffort {
  try {
    const modelSvc = (services as { model?: ModelService }).model;
    if (modelSvc?.isReady?.()) {
      return modelSvc.getState().reasoningEffort ?? "medium";
    }
  } catch {
    /* サービス未準備ならフォールバックへ */
  }
  // config-yaml の schema には未定義だが、先の設定に対応できるよう緩く読む
  const defaults = model.defaultCompletionOptions;
  const configEffort = (defaults as Record<string, unknown> | undefined)
    ?.reasoningEffort as CliReasoningEffort | undefined;
  if (configEffort) {
    return configEffort;
  }
  if (defaults?.reasoning === false) {
    return "none";
  }
  return "medium";
}

dotenv.config();

function updateFinalResponse(
  content: string,
  shouldContinue: boolean,
  isHeadless: boolean,
  currentFinalResponse: string,
): string {
  if (!shouldContinue) {
    return content;
  } else if (isHeadless && content) {
    return content;
  }
  return currentFinalResponse;
}

function handleContentDisplay(
  content: string,
  callbacks: StreamCallbacks | undefined,
  isHeadless: boolean,
): void {
  // Add newline after content if needed
  if (!callbacks?.onContent && !isHeadless && content) {
    logger.info("");
  }

  // Notify content complete
  if (content && callbacks?.onContentComplete) {
    callbacks.onContentComplete(content);
  }
}

// Helper function to refresh chat history from service
function refreshChatHistoryFromService(
  chatHistory: ChatHistoryItem[],
  isCompacting: boolean,
): ChatHistoryItem[] {
  const chatHistorySvc = services.chatHistory;
  if (
    typeof chatHistorySvc?.isReady === "function" &&
    chatHistorySvc.isReady()
  ) {
    try {
      // use chat history from params when isCompacting is true
      // otherwise use the full history
      if (!isCompacting) {
        return chatHistorySvc.getHistory();
      }
    } catch {
      /* noop */
    }
  }
  return chatHistory;
}

// Helper function to process a single chunk
interface ProcessChunkOptions {
  chunk: any;
  aiResponse: string;
  aiReasoning: string;
  aiSignature?: string;
  toolCallsMap: Map<string, ToolCall>;
  indexToIdMap: Map<number, string>;
  callbacks?: StreamCallbacks;
  isHeadless?: boolean;
}

function processChunk(options: ProcessChunkOptions): {
  aiResponse: string;
  aiReasoning: string;
  aiSignature?: string;
  shouldContinue: boolean;
} {
  const {
    chunk,
    aiResponse,
    aiReasoning,
    aiSignature,
    toolCallsMap,
    indexToIdMap,
    callbacks,
    isHeadless,
  } = options;
  // Safety check: ensure chunk has the expected structure
  if (!chunk.choices?.[0]) {
    return { aiResponse, aiReasoning, aiSignature, shouldContinue: true };
  }

  const choice = chunk.choices[0];
  if (!choice.delta) {
    return { aiResponse, aiReasoning, aiSignature, shouldContinue: true };
  }

  let updatedResponse = aiResponse;
  let updatedReasoning = aiReasoning;
  let updatedSignature = aiSignature;

  // Handle content streaming
  if (choice.delta.content) {
    updatedResponse = processChunkContent(
      choice.delta.content,
      aiResponse,
      callbacks,
      isHeadless,
    );
  }

  // Handle reasoning content streaming (llama.cpp/Geminiのreasoning_contentチャネル、
  // またはResponses APIブリッジのdelta.reasoning.contentチャネル)
  // 推論文は可視contentと分離して蓄積し、履歴ではthinkingアイテムとして保存する
  const reasoningDelta =
    choice.delta.reasoning_content || extractReasoningDeltaText(choice.delta);
  if (reasoningDelta) {
    updatedReasoning = aiReasoning + reasoningDelta;
    callbacks?.onReasoning?.(reasoningDelta);
  }

  // Anthropic等のsignatureチャネル。thinkingブロックの往復(signature検証)に必要
  if (choice.delta.reasoning_signature) {
    updatedSignature = choice.delta.reasoning_signature;
  }

  // Handle tool calls
  if (choice.delta.tool_calls) {
    for (const toolCallDelta of choice.delta.tool_calls) {
      processToolCallDelta(toolCallDelta, toolCallsMap, indexToIdMap);
    }
  }

  return {
    aiResponse: updatedResponse,
    aiReasoning: updatedReasoning,
    aiSignature: updatedSignature,
    shouldContinue: true,
  };
}

interface ProcessStreamingResponseOptions {
  chatHistory: ChatHistoryItem[];
  model: ModelConfig;
  llmApi: BaseLlmApi;
  abortController: AbortController;
  callbacks?: StreamCallbacks;
  isHeadless?: boolean;
  tools?: ChatCompletionTool[];
  systemMessage: string;
}

// Process a single streaming response and return whether we need to continue

export async function processStreamingResponse(
  options: ProcessStreamingResponseOptions,
): Promise<{
  content: string;
  /** reasoning_contentチャネルで受信した推論文(無ければ空文字) */
  reasoning?: string;
  /** Anthropic等のthinking signature(thinkingブロックの往復に使用) */
  signature?: string;
  finalContent: string; // Added field for final content only
  toolCalls: ToolCall[];
  shouldContinue: boolean;
  usage?: any;
}> {
  const {
    model,
    llmApi,
    abortController,
    callbacks,
    isHeadless,
    tools,
    systemMessage,
  } = options;

  let chatHistory = options.chatHistory;

  // 圧縮済み履歴は cutoff 以降 + 復元された要約のみを送る(gui の constructMessages と同じ規則)
  chatHistory = getLlmHistory(chatHistory);

  // Safety buffer to account for tokenization estimation errors
  const SAFETY_BUFFER = 100;

  // Validate context length INCLUDING system message and tools
  let validation = validateContextLength({
    chatHistory,
    model,
    safetyBuffer: SAFETY_BUFFER,
    systemMessage,
    tools,
  });

  // Prune last messages until valid (excluding system message)
  while (chatHistory.length > 1 && !validation.isValid) {
    const prunedChatHistory = pruneLastMessage(chatHistory);
    if (prunedChatHistory.length === chatHistory.length) {
      break;
    }
    chatHistory = prunedChatHistory;

    // Re-validate with system message and tools
    validation = validateContextLength({
      chatHistory,
      model,
      safetyBuffer: SAFETY_BUFFER,
      systemMessage,
      tools,
    });
  }

  if (!validation.isValid) {
    throw new Error(
      t(
        `Context length validation failed: ${validation.error}`,
        `コンテキスト長の検証に失敗しました: ${validation.error}`,
      ),
    );
  }

  // Create OpenAI format history with validated system message
  const openaiChatHistory = convertFromUnifiedHistoryWithSystemMessage(
    excludeSystemHistoryItems(chatHistory),
    systemMessage,
  ) as ChatCompletionMessageParam[];
  const requestStartTime = Date.now();

  const streamFactory = async (retryAbortSignal: AbortSignal) => {
    logger.debug("Creating chat completion stream", {
      model,
      messageCount: chatHistory.length,
      toolCount: tools?.length || 0,
    });
    const reasoningEffort = resolveReasoningEffort(model);
    return chatCompletionStreamWithBackoff(
      llmApi,
      {
        model: model.model,
        messages: openaiChatHistory,
        stream: true,
        tools,
        ...getDefaultCompletionOptions(model.defaultCompletionOptions),
        reasoning_effort: reasoningEffort,
      },
      retryAbortSignal,
    );
  };

  let aiResponse = "";
  let aiReasoning = "";
  let aiSignature: string | undefined;
  const toolCallsMap = new Map<string, ToolCall>();
  const indexToIdMap = new Map<number, string>(); // Track index to ID mapping
  let firstTokenTime: number | null = null;
  let inputTokens = 0;
  let outputTokens = 0;
  let fullUsage: any = null;

  try {
    const streamWithBackoff = withExponentialBackoff(
      streamFactory,
      abortController.signal,
    );

    let chunkCount = 0;
    for await (const chunk of streamWithBackoff) {
      chunkCount++;

      logger.debug("Received chunk", { chunkCount, chunk });

      // Track token usage if available
      if (chunk.usage) {
        inputTokens = chunk.usage.prompt_tokens || 0;
        outputTokens = chunk.usage.completion_tokens || 0;
        fullUsage = chunk.usage; // Capture full usage including cache details
      }

      // Check if we should abort
      if (abortController?.signal.aborted) {
        logger.debug("Stream aborted");
        break;
      }

      // Track first token time
      firstTokenTime = trackFirstTokenTime(firstTokenTime, chunk);

      const result = processChunk({
        chunk,
        aiResponse,
        aiReasoning,
        aiSignature,
        toolCallsMap,
        indexToIdMap,
        callbacks,
        isHeadless,
      });
      aiResponse = result.aiResponse;
      aiReasoning = result.aiReasoning;
      aiSignature = result.aiSignature;
      if (!result.shouldContinue) break;
    }

    const responseEndTime = Date.now();
    const cost = calculateStreamCost({
      inputTokens,
      outputTokens,
      model,
      fullUsage,
    });
    const totalDuration = responseEndTime - requestStartTime;

    // Enhance fullUsage with model and cost for saving to session
    if (fullUsage) {
      fullUsage.model = model.model;
      fullUsage.cost_cents = Math.round(cost * 100); // Convert dollars to cents
    }

    logger.debug("Stream complete", {
      chunkCount,
      responseLength: aiResponse.length,
      toolCallsCount: toolCallsMap.size,
      inputTokens,
      outputTokens,
      cacheReadTokens: fullUsage?.prompt_tokens_details?.cache_read_tokens,
      cacheWriteTokens: fullUsage?.prompt_tokens_details?.cache_write_tokens,
      cost,
      duration: totalDuration,
    });
  } catch (error: any) {
    if (error.name === "AbortError" || abortController?.signal.aborted) {
      logger.debug("Stream aborted by user");
      return {
        content: aiResponse,
        reasoning: aiReasoning,
        signature: aiSignature,
        finalContent: aiResponse,
        toolCalls: [],
        shouldContinue: false,
        usage: fullUsage,
      };
    }

    // Handle context length errors with helpful message
    if (isContextLengthError(error)) {
      logger.debug(`Context length exceeded: ${error}`);
      throw new Error(
        t(
          `Context length exceeded: ${error}`,
          `コンテキスト長を超えています: ${error}`,
        ),
        { cause: error },
      );
    }

    throw error;
  }

  const toolCalls = Array.from(toolCallsMap.values());

  // Validate tool calls have complete arguments
  const validToolCalls = toolCalls.filter((tc) => {
    if (!tc.name) {
      logger.error("Incomplete tool call", {
        id: tc.id,
        name: tc.name,
        hasArguments: !!tc.arguments,
        argumentsStr: tc.argumentsStr,
      });
      return false;
    }
    return true;
  });

  // Always preserve the content - it should be displayed regardless of tool calls
  const finalContent = aiResponse;

  return {
    content: aiResponse,
    reasoning: aiReasoning,
    signature: aiSignature,
    finalContent,
    toolCalls: validToolCalls,
    shouldContinue: validToolCalls.length > 0,
    usage: fullUsage,
  };
}

// Main function that handles the conversation loop

export async function streamChatResponse(
  chatHistory: ChatHistoryItem[],
  model: ModelConfig,
  llmApi: BaseLlmApi,
  abortController: AbortController,
  callbacks?: StreamCallbacks,
  isCompacting = false,
) {
  logger.debug("streamChatResponse called", {
    model,
    historyLength: chatHistory.length,
    hasCallbacks: !!callbacks,
  });

  const isHeadless = services.toolPermissions.isHeadless();

  let fullResponse = "";
  let finalResponse = "";

  while (true) {
    // If ChatHistoryService is available, refresh local chatHistory view
    chatHistory = refreshChatHistoryFromService(chatHistory, isCompacting);
    logger.debug("Starting conversation iteration");

    // Get system message once per iteration (can change based on tool permissions mode)
    const systemMessage = await services.systemMessage.getSystemMessage(
      services.toolPermissions.getState().currentMode,
      chatHistory,
    );

    // Recompute tools on each iteration to handle mode changes during streaming
    const rawTools = await getRequestTools(isHeadless);
    const tools = applyChatCompletionToolOverrides(
      rawTools,
      model.chatOptions?.toolOverrides,
    );

    // Pre-API auto-compaction checkpoint (now includes tools)
    const preCompactionResult = await handlePreApiCompaction(chatHistory, {
      model,
      llmApi,
      isCompacting,
      isHeadless,
      callbacks,
      systemMessage,
      tools,
      abortController,
    });
    chatHistory = preCompactionResult.chatHistory;

    logger.debug("Tools prepared", {
      toolCount: tools.length,
      toolNames: tools.map(getToolName),
    });

    // Get response from LLM
    const { content, reasoning, signature, toolCalls, shouldContinue, usage } =
      await processStreamingResponse({
        isHeadless,
        chatHistory,
        model,
        llmApi,
        abortController,
        callbacks,
        tools,
        systemMessage,
      });

    if (abortController?.signal.aborted) {
      return finalResponse || content || fullResponse;
    }

    fullResponse += content;

    // Update final response based on mode
    finalResponse = updateFinalResponse(
      content,
      shouldContinue,
      isHeadless,
      finalResponse,
    );

    // Handle content display
    handleContentDisplay(content, callbacks, isHeadless);

    // Handle tool calls and check for early return. This updates history via ChatHistoryService.
    const shouldReturn = await handleToolCalls({
      toolCalls,
      chatHistory,
      content,
      reasoning,
      reasoningSignature: signature,
      callbacks,
      isHeadless,
      usage,
    });

    if (shouldReturn) {
      return finalResponse || content || fullResponse;
    }

    // Normal auto-compaction check at 90% threshold
    const compactionResult = await handleNormalAutoCompaction(
      chatHistory,
      shouldContinue,
      {
        model,
        llmApi,
        isCompacting,
        isHeadless,
        callbacks,
        systemMessage,
        tools,
        abortController,
      },
    );
    chatHistory = compactionResult.chatHistory;

    if (!shouldContinue) {
      break;
    }
  }

  logger.debug("streamChatResponse complete", {
    totalResponseLength: fullResponse.length,
    totalMessages: chatHistory.length,
  });

  // For headless mode, we return only the final response
  // Otherwise, return the full response
  return isHeadless ? finalResponse : fullResponse;
}
