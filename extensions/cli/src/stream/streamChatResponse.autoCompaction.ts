// Modified in the "Continue非公式日本語版" fork (© Schwarzemona) - see FORK_CHANGES.md
import { ModelConfig } from "@continuedev/config-yaml";
import { BaseLlmApi } from "@continuedev/openai-adapters";
import type { ChatHistoryItem } from "core/index.js";
import type { ChatCompletionTool } from "openai/resources/chat/completions.mjs";
import React from "react";

import {
  compactChatHistory,
  getAutoCompactMessage,
  selectAutoCompactionCutoffIndex,
  shouldAutoCompact,
} from "../compaction.js";
import { t } from "../i18n.js";
import { updateSessionHistory } from "../session.js";
import { formatError } from "../util/formatError.js";
import { logger } from "../util/logger.js";
import { isAutoCompactionEnabled } from "../util/autoCompactionFlag.js";

interface AutoCompactionCallbacks {
  // For streaming mode
  onSystemMessage?: (message: string) => void;
  onContent?: (content: string) => void;

  // For TUI mode
  setMessages?: React.Dispatch<React.SetStateAction<ChatHistoryItem[]>>;
  setChatHistory?: React.Dispatch<React.SetStateAction<ChatHistoryItem[]>>;
  setCompactionIndex?: React.Dispatch<React.SetStateAction<number | null>>;

  // For headless mode - no callbacks needed, just return values
}

interface AutoCompactionOptions {
  isHeadless?: boolean;
  format?: "json";
  callbacks?: AutoCompactionCallbacks;
  systemMessage?: string;
  tools?: ChatCompletionTool[];
  /** 要約生成を中断可能にするための controller (TUI の interrupt 連携) */
  abortController?: AbortController;
}

interface AutoCompactionOutcome {
  chatHistory: ChatHistoryItem[];
  compactionIndex: number | null;
  wasCompacted: boolean;
}

function unchanged(
  chatHistory: ChatHistoryItem[],
  compactionIndex: number | null = null,
): AutoCompactionOutcome {
  return { chatHistory, compactionIndex, wasCompacted: false };
}

/**
 * Notify user about compaction start
 */
function notifyCompactionStart(
  message: string,
  isHeadless: boolean,
  callbacks?: AutoCompactionCallbacks,
) {
  if (isHeadless) return;

  if (callbacks?.onSystemMessage) {
    callbacks.onSystemMessage(message);
  } else if (callbacks?.setMessages) {
    // TUI mode - handled by caller
  }
}

/**
 * Handle successful compaction state updates
 */
function handleCompactionSuccess(
  result: { history: ChatHistoryItem[]; compactionIndex: number },
  isHeadless: boolean,
  callbacks?: AutoCompactionCallbacks,
) {
  if (isHeadless) return;

  const successMessage = t(
    "Chat history auto-compacted successfully.",
    "チャット履歴の自動圧縮が完了しました。",
  );

  if (callbacks?.onSystemMessage) {
    callbacks.onSystemMessage(successMessage);
  } else if (callbacks?.setChatHistory && callbacks?.setCompactionIndex) {
    // 履歴は保持され、cutoff 項目に要約が添付される(会話は削除されない)
    callbacks.setChatHistory(result.history);
    callbacks.setCompactionIndex(result.compactionIndex);
    if (callbacks.setMessages) {
      callbacks.setMessages((prev: ChatHistoryItem[]) => [
        ...prev,
        {
          message: {
            role: "system",
            content: successMessage,
          },
          contextItems: [],
        },
      ]);
    }
  }
}

/**
 * Handle compaction error notification
 */
function handleCompactionError(
  error: any,
  isHeadless: boolean,
  callbacks?: AutoCompactionCallbacks,
) {
  const errorMessage = `${t("Auto-compaction error", "自動圧縮エラー")}: ${formatError(error)}`;
  logger.error(errorMessage);

  if (isHeadless) return;

  const warningMessage = t(
    `Warning: ${errorMessage}. Continuing without compaction...`,
    `警告: ${errorMessage}。圧縮を行わずに続行します...`,
  );

  if (callbacks?.onSystemMessage) {
    callbacks.onSystemMessage(warningMessage);
  } else if (callbacks?.setMessages) {
    callbacks.setMessages((prev: ChatHistoryItem[]) => [
      ...prev,
      {
        message: {
          role: "system",
          content: warningMessage,
        },
        contextItems: [],
      },
    ]);
  }
}

/**
 * Unified auto-compaction handler for all modes (streaming, TUI, headless)
 * @param chatHistory Current chat history
 * @param model Model configuration
 * @param llmApi LLM API instance
 * @param options Configuration options for different usage contexts
 * @returns Updated chat history and compaction index, or original if no compaction needed
 */
export async function handleAutoCompaction(
  chatHistory: ChatHistoryItem[],
  model: ModelConfig,
  llmApi: BaseLlmApi,
  options: AutoCompactionOptions = {},
): Promise<AutoCompactionOutcome> {
  const {
    isHeadless = false,
    callbacks,
    systemMessage,
    tools,
    abortController,
  } = options;

  if (!isAutoCompactionEnabled()) {
    logger.debug("Auto-compaction is disabled (--no-auto-compact)");
    return unchanged(chatHistory);
  }

  if (
    !model ||
    !shouldAutoCompact({ chatHistory, model, systemMessage, tools })
  ) {
    return unchanged(chatHistory);
  }

  // GUI と同じ cutoff 選定。圧縮対象や利得がない場合は発動しない
  const cutoffIndex = selectAutoCompactionCutoffIndex(chatHistory, model);
  if (cutoffIndex < 0) {
    logger.debug("Auto-compaction skipped: no usable cutoff index");
    return unchanged(chatHistory);
  }

  logger.info(
    `Auto-compaction triggered at index ${cutoffIndex}${isHeadless ? " in headless mode" : ""}`,
  );

  // Notify about compaction start
  notifyCompactionStart(getAutoCompactMessage(model), isHeadless, callbacks);

  try {
    const result = await compactChatHistory(chatHistory, model, llmApi, {
      cutoffIndex,
      abortController,
      callbacks: isHeadless
        ? undefined
        : {
            onStreamContent: callbacks?.onContent,
            onStreamComplete: () => {},
          },
    });

    // Save the compacted session (full history with the attached summary)
    updateSessionHistory(result.history);

    // Handle success notification
    handleCompactionSuccess(result, isHeadless, callbacks);

    return {
      chatHistory: result.history,
      compactionIndex: result.compactionIndex,
      wasCompacted: true,
    };
  } catch (error: any) {
    if (abortController?.signal.aborted) {
      logger.info("Auto-compaction cancelled by user");
      return unchanged(chatHistory);
    }

    // Handle error notification
    handleCompactionError(error, isHeadless, callbacks);

    // Continue without compaction on error
    return unchanged(chatHistory);
  }
}
