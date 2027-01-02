import { ModelConfig } from "@continuedev/config-yaml";
import { BaseLlmApi } from "@continuedev/openai-adapters";
import type { ChatHistoryItem } from "core/index.js";
import { expandOrphanedReadNotes } from "core/tools/readDedupWindow.js";
import type { ChatCompletionFunctionTool } from "openai/resources/chat/completions.mjs";

import { services } from "../services/index.js";
import { ToolCall } from "../tools/index.js";
import { logger } from "../util/logger.js";
import { validateContextLength } from "../util/tokenizer.js";

import { fromCheckpoint } from "./checkpoint.js";
import { pruneToFit } from "./pruneToFit.js";
import { handleAutoCompaction } from "./streamChatResponse.autoCompaction.js";
import { StreamCallbacks } from "./streamChatResponse.types.js";

export interface CompactionHelperOptions {
  model: ModelConfig;
  llmApi: BaseLlmApi;
  isCompacting: boolean;
  isHeadless: boolean;
  callbacks?: StreamCallbacks;
  systemMessage: string;
  tools?: ChatCompletionFunctionTool[];
  /** Save compacted history to the current session (default true) */
  persistSession?: boolean;
  /** The turn's stop, which also ends a summary request */
  abortController?: AbortController;
}

/**
 * Handle pre-API auto-compaction if needed
 */
export async function handlePreApiCompaction(
  chatHistory: ChatHistoryItem[],
  options: CompactionHelperOptions,
): Promise<{ chatHistory: ChatHistoryItem[]; wasCompacted: boolean }> {
  const {
    model,
    llmApi,
    isCompacting,
    isHeadless,
    callbacks,
    systemMessage,
    tools,
    persistSession,
    abortController,
  } = options;

  if (isCompacting) {
    return { chatHistory, wasCompacted: false };
  }

  let { wasCompacted, chatHistory: preCompactHistory } =
    await handleAutoCompaction(chatHistory, model, llmApi, {
      isHeadless,
      callbacks: {
        onSystemMessage: callbacks?.onSystemMessage,
      },
      systemMessage,
      tools,
      persistSession,
      abortController,
    });

  const fits = (history: ChatHistoryItem[]) =>
    validateContextLength({
      chatHistory: expandOrphanedReadNotes(fromCheckpoint(history)),
      model,
      safetyBuffer: 100,
      systemMessage,
      tools,
    });

  // Over the window before the force share (a large reply reserve): compact
  // now rather than sending a request that does not fit.
  if (!wasCompacted && !fits(preCompactHistory).isValid) {
    const forced = await handleAutoCompaction(
      preCompactHistory,
      model,
      llmApi,
      {
        isHeadless,
        callbacks: {
          onSystemMessage: callbacks?.onSystemMessage,
        },
        systemMessage,
        tools,
        persistSession,
        abortController,
        force: true,
      },
    );
    wasCompacted = forced.wasCompacted;
    preCompactHistory = forced.chatHistory;
    if (
      !wasCompacted &&
      !abortController?.signal.aborted &&
      !fits(preCompactHistory).isValid
    ) {
      const fit = pruneToFit(
        preCompactHistory,
        (history) => fits(history),
        undefined,
        preCompactHistory,
      );
      if (!fit.validation.isValid) {
        logger.error(
          "Overflow compaction failed; not continuing with the uncompacted request",
        );
        throw new Error(
          "Context limit exceeded and compaction failed. Unable to continue.",
        );
      }
      return { chatHistory: fit.history, wasCompacted: false };
    }
  }

  if (wasCompacted) {
    logger.debug("Pre-API compaction occurred, updating chat history");
    const chatHistorySvc = services.chatHistory;
    if (
      typeof chatHistorySvc?.isReady === "function" &&
      chatHistorySvc.isReady()
    ) {
      chatHistorySvc.setHistory(preCompactHistory);
      return { chatHistory: chatHistorySvc.getHistory(), wasCompacted: true };
    }
    return { chatHistory: [...preCompactHistory], wasCompacted: true };
  }

  return { chatHistory: preCompactHistory, wasCompacted: false };
}

/**
 * Validate and handle context overflow after tool execution
 */
export async function handlePostToolValidation(
  toolCalls: ToolCall[],
  chatHistory: ChatHistoryItem[],
  options: CompactionHelperOptions,
): Promise<{ chatHistory: ChatHistoryItem[]; wasCompacted: boolean }> {
  const {
    model,
    llmApi,
    isHeadless,
    callbacks,
    systemMessage,
    tools,
    persistSession,
    abortController,
  } = options;

  if (toolCalls.length === 0) {
    return { chatHistory, wasCompacted: false };
  }

  // Get updated history after tool execution
  const chatHistorySvc = services.chatHistory;
  if (
    typeof chatHistorySvc?.isReady === "function" &&
    chatHistorySvc.isReady()
  ) {
    chatHistory = chatHistorySvc.getHistory();
  }

  const SAFETY_BUFFER = 100;
  // What is sent: from the newest summary on (sentHistory.ts)
  const postToolValidation = validateContextLength({
    // A Read note sent as its full text is counted as that
    chatHistory: expandOrphanedReadNotes(fromCheckpoint(chatHistory)),
    model,
    safetyBuffer: SAFETY_BUFFER,
    systemMessage,
    tools,
  });

  // If tool results pushed us over limit, force compaction regardless of threshold
  if (!postToolValidation.isValid) {
    logger.warn("Tool execution caused context overflow, forcing compaction", {
      inputTokens: postToolValidation.inputTokens,
      contextLimit: postToolValidation.contextLimit,
    });

    // Force compaction (compaction now accounts for system message during pruning)
    const { wasCompacted, chatHistory: compactedHistory } =
      await handleAutoCompaction(chatHistory, model, llmApi, {
        isHeadless,
        callbacks: {
          onSystemMessage: callbacks?.onSystemMessage,
        },
        systemMessage,
        tools,
        persistSession,
        abortController,
        force: true,
      });

    if (wasCompacted) {
      // Use the service to update history if available, otherwise use local copy
      if (chatHistorySvc && typeof chatHistorySvc.setHistory === "function") {
        chatHistorySvc.setHistory(compactedHistory);
        chatHistory = chatHistorySvc.getHistory();
      } else {
        // Fallback: use the compacted history directly when service unavailable
        chatHistory = compactedHistory;
      }

      // Verify compaction brought us under the limit
      const postCompactionValidation = validateContextLength({
        // A Read note sent as its full text is counted as that
        chatHistory: expandOrphanedReadNotes(fromCheckpoint(chatHistory)),
        model,
        safetyBuffer: SAFETY_BUFFER,
        systemMessage,
        tools,
      });

      if (!postCompactionValidation.isValid) {
        const fit = pruneToFit(
          chatHistory,
          (history) =>
            validateContextLength({
              chatHistory: expandOrphanedReadNotes(fromCheckpoint(history)),
              model,
              safetyBuffer: SAFETY_BUFFER,
              systemMessage,
              tools,
            }),
          undefined,
          chatHistory,
        );
        if (!fit.validation.isValid) {
          logger.error(
            "Compaction failed to bring context under limit, stopping execution",
            {
              inputTokens: fit.validation.inputTokens,
              contextLimit: fit.validation.contextLimit,
            },
          );
          throw new Error(
            `Context limit exceeded even after compaction: ${fit.validation.error}`,
          );
        }
        // Keep the saved history unstubbed. The send path Recalls again.
      }

      logger.info("Successfully compacted after tool overflow", {
        inputTokens: postCompactionValidation.inputTokens,
        contextLimit: postCompactionValidation.contextLimit,
      });
      return { chatHistory, wasCompacted: true };
    } else if (abortController?.signal.aborted) {
      // Stopped, not failed: the turn ends without an error
      return { chatHistory, wasCompacted: false };
    } else {
      const fit = pruneToFit(
        chatHistory,
        (history) =>
          validateContextLength({
            chatHistory: expandOrphanedReadNotes(fromCheckpoint(history)),
            model,
            safetyBuffer: SAFETY_BUFFER,
            systemMessage,
            tools,
          }),
        undefined,
        chatHistory,
      );
      if (!fit.validation.isValid) {
        logger.error("Failed to compact history after tool execution overflow");
        throw new Error(
          "Context limit exceeded and compaction failed. Unable to continue.",
        );
      }
      return { chatHistory: fit.history, wasCompacted: false };
    }
  }

  return { chatHistory, wasCompacted: false };
}

/**
 * Handle prepare at the planner's prepare share, then compact at the force
 * share (see getAutoCompactThreshold). A CLI turn does not wait for idle.
 */
export async function handleNormalAutoCompaction(
  chatHistory: ChatHistoryItem[],
  shouldContinue: boolean,
  options: CompactionHelperOptions,
): Promise<{ chatHistory: ChatHistoryItem[]; wasCompacted: boolean }> {
  const {
    model,
    llmApi,
    isHeadless,
    callbacks,
    systemMessage,
    tools,
    persistSession,
    abortController,
  } = options;

  if (!shouldContinue) {
    return { chatHistory, wasCompacted: false };
  }

  const chatHistorySvc = services.chatHistory;
  if (
    typeof chatHistorySvc?.isReady === "function" &&
    chatHistorySvc.isReady()
  ) {
    chatHistory = chatHistorySvc.getHistory();
  }

  const { wasCompacted, chatHistory: updatedChatHistory } =
    await handleAutoCompaction(chatHistory, model, llmApi, {
      isHeadless,
      callbacks: {
        onSystemMessage: callbacks?.onSystemMessage,
      },
      systemMessage,
      tools,
      persistSession,
      abortController,
    });

  if (wasCompacted) {
    // Use the service to update history if available, otherwise use local copy
    if (chatHistorySvc && typeof chatHistorySvc.setHistory === "function") {
      chatHistorySvc.setHistory(updatedChatHistory);
      return {
        chatHistory: chatHistorySvc.getHistory(),
        wasCompacted: true,
      };
    }
    // Fallback: return the compacted history directly when service unavailable
    return { chatHistory: updatedChatHistory, wasCompacted: true };
  }

  return { chatHistory, wasCompacted: false };
}

/**
 * Handle auto-continuation after compaction
 */
export function handleAutoContinuation(
  compactionOccurred: boolean,
  shouldContinue: boolean,
  chatHistory: ChatHistoryItem[],
  autoContinuedLastIteration: boolean,
): { shouldAutoContinue: boolean; chatHistory: ChatHistoryItem[] } {
  if (!compactionOccurred || shouldContinue) {
    return { shouldAutoContinue: false, chatHistory };
  }

  // Compacting again straight after our own "continue" means compaction
  // made no room; continuing again would loop, so stop instead
  if (autoContinuedLastIteration) {
    logger.warn(
      "Compacted again right after auto-continuing; not continuing again",
    );
    return { shouldAutoContinue: false, chatHistory };
  }

  logger.debug(
    "Auto-compaction occurred during this turn - automatically continuing session",
  );

  // Add a continuation message to the history
  const chatHistorySvc = services.chatHistory;
  if (
    typeof chatHistorySvc?.isReady === "function" &&
    chatHistorySvc.isReady()
  ) {
    chatHistorySvc.addUserMessage("continue");
    chatHistory = chatHistorySvc.getHistory();
  } else {
    chatHistory.push({
      message: {
        role: "user",
        content: "continue",
      },
      contextItems: [],
    });
  }

  logger.debug("Added continuation message after compaction");
  return { shouldAutoContinue: true, chatHistory };
}
