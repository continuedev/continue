// Modified in the "Continue非公式日本語版" fork (© Schwarzemona) - see FORK_CHANGES.md
import { ModelConfig } from "@continuedev/config-yaml";
import { BaseLlmApi } from "@continuedev/openai-adapters";
import type { ChatHistoryItem } from "core/index.js";
import {
  COMPACTION_SYSTEM_PROMPT,
  COMPACTION_USER_PROMPT,
  formatConversationSummaryMessage,
} from "core/util/conversationCompaction.js";
import {
  AUTO_COMPACT_THRESHOLD,
  availableTokensForCompaction,
  findLatestSummaryIndex,
  getLlmHistory,
  selectCompactionCutoffIndex,
  selectManualCompactionCutoffIndex,
} from "core/util/compactionCutoff.js";
import type { ChatCompletionTool } from "openai/resources.mjs";

import { t } from "./i18n.js";
import { processStreamingResponse } from "./stream/streamChatResponse.js";
import { logger } from "./util/logger.js";
import {
  countChatHistoryTokens,
  countTotalInputTokens,
  getModelContextLimit,
} from "./util/tokenizer.js";

/** 要約依頼のストリームで確保しておく出力トークン見込み */
const SUMMARY_OUTPUT_RESERVE_RATIO = 0.35;
/** トークナイザ見積りの誤差に対する安全バッファ */
const COMPACTION_SAFETY_BUFFER = 100;

export interface CompactionResult {
  /** cutoff 項目へ `conversationSummary` を添付した全履歴(履歴は削除しない) */
  history: ChatHistoryItem[];
  /** summary を添付した history index */
  compactionIndex: number;
  summary: string;
}

export interface CompactionCallbacks {
  onStreamContent?: (content: string) => void;
  onStreamComplete?: () => void;
  onError?: (error: Error) => void;
}

export interface CompactionOptions {
  callbacks?: CompactionCallbacks;
  abortController?: AbortController;
  /** summary を添付する位置。未指定時は手動圧縮の cutoff(末尾 1 項目を残す境界) */
  cutoffIndex?: number;
}

/**
 * 最新の要約保持項目の index を返す(存在しなければ null)。
 * 要約保持項目より後ろの履歴だけが次のコンテキストへ採用される。
 */
export function findCompactionIndex(
  chatHistory: ChatHistoryItem[],
): number | null {
  return findLatestSummaryIndex(chatHistory) ?? null;
}

/**
 * LLM へ実際に送る履歴ビュー(最新要約より後ろ + 復元された要約 user 項目)。
 * 規則自体は core/gui と共有しているため、ここでは再エクスポートのみ行う。
 */
export { getLlmHistory };

/**
 * 要約依頼として送る品数を contextLength に収めるため、古い項目から順に落としていく。
 * CLI の履歴は tool 結果を assistant の toolCallStates に持つため、先頭からの除去で
 * 孤立した tool メッセージは生まれない。
 */
function fitCompactionRequest(
  items: ChatHistoryItem[],
  model: ModelConfig,
): ChatHistoryItem[] {
  const contextLimit = getModelContextLimit(model);
  const maxTokens = model.defaultCompletionOptions?.maxTokens || 0;
  const reservedForOutput =
    maxTokens > 0
      ? maxTokens
      : Math.ceil(contextLimit * SUMMARY_OUTPUT_RESERVE_RATIO);
  const budget = contextLimit - reservedForOutput - COMPACTION_SAFETY_BUFFER;

  // system プロンプト分も同じ関数で計数する
  const withSystem = (slice: ChatHistoryItem[]): ChatHistoryItem[] => [
    {
      message: { role: "system", content: COMPACTION_SYSTEM_PROMPT },
      contextItems: [],
    },
    ...slice,
  ];

  // 要約依頼(末尾 1 項目)と最低 1 項目は常に残す
  let dropped = 0;
  while (
    items.length - dropped > 2 &&
    countChatHistoryTokens(withSystem(items.slice(dropped)), model) > budget
  ) {
    dropped++;
  }

  if (dropped > 0) {
    logger.debug("Pruned oldest history items for compaction request", {
      dropped,
      budget,
    });
  }

  return items.slice(dropped);
}

/**
 * 会話履歴を cutoff 位置で圧縮する。
 * 履歴は保持したまま cutoff 項目へ `conversationSummary` を添付するため、
 * 表示・セッションは欠損せず、次以降の送信では cutoff より後ろの履歴だけが使われる。
 *
 * @param chatHistory 現在の全履歴
 * @param model 対象モデル
 * @param llmApi 要約生成に使う LLM API
 * @param options cutoff 位置・中断・コールバック
 */
export async function compactChatHistory(
  chatHistory: ChatHistoryItem[],
  model: ModelConfig,
  llmApi: BaseLlmApi,
  options: CompactionOptions = {},
): Promise<CompactionResult> {
  const {
    callbacks,
    abortController,
    cutoffIndex: providedCutoffIndex,
  } = options;

  const cutoffIndex =
    providedCutoffIndex ?? selectManualCompactionCutoffIndex(chatHistory);
  if (cutoffIndex < 0 || cutoffIndex >= chatHistory.length) {
    throw new Error(
      "圧縮対象の会話履歴がありません(cutoff を選択できませんでした)",
    );
  }

  // cutoff より前の最新要約までを含めた範囲を要約対象にする(core の再圧縮と同じ扱い)
  const previousSummaryIndex =
    findLatestSummaryIndex(chatHistory.slice(0, cutoffIndex)) ?? -1;
  const previousSummary =
    previousSummaryIndex >= 0
      ? chatHistory[previousSummaryIndex].conversationSummary
      : undefined;

  const rangeItems: ChatHistoryItem[] = [];
  if (previousSummary?.trim()) {
    rangeItems.push({
      message: {
        role: "user",
        content: formatConversationSummaryMessage(previousSummary),
      },
      contextItems: [],
    });
  }
  // system 項目は会話ではなく送信時に別建てで付与されるため、要約依頼へ含めない
  rangeItems.push(
    ...chatHistory
      .slice(previousSummaryIndex + 1, cutoffIndex + 1)
      .filter((item) => item.message?.role !== "system"),
  );

  const requestItems = fitCompactionRequest(
    [
      ...rangeItems,
      {
        message: { role: "user", content: COMPACTION_USER_PROMPT },
        contextItems: [],
      },
    ],
    model,
  );

  const controller = abortController ?? new AbortController();
  let summary: string;
  try {
    const result = await processStreamingResponse({
      chatHistory: requestItems,
      model,
      llmApi,
      abortController: controller,
      // 要約本文を会話へ混入させないため、stream 内容は callbacks でのみ扱う
      callbacks: callbacks?.onStreamContent
        ? { onContent: callbacks.onStreamContent }
        : undefined,
      isHeadless: true,
      tools: undefined,
      systemMessage: COMPACTION_SYSTEM_PROMPT,
    });
    summary = result.content ?? "";
  } catch (error) {
    logger.error("Compaction failed", error);
    callbacks?.onError?.(error as Error);
    throw error;
  }

  if (controller.signal.aborted) {
    throw new Error("圧縮が中断されました");
  }
  if (!summary.trim()) {
    throw new Error("要約を生成できませんでした");
  }

  const history = [...chatHistory];
  history[cutoffIndex] = {
    ...history[cutoffIndex],
    conversationSummary: summary,
  };

  return { history, compactionIndex: cutoffIndex, summary };
}

/**
 * chat history を末尾まで保持したまま圧縮する手動コマンド(/compact 等)用の cutoff を返す
 */
export function selectManualCutoffIndex(
  chatHistory: ChatHistoryItem[],
): number {
  return selectManualCompactionCutoffIndex(chatHistory);
}

/**
 * Prunes chat history by removing messages from the end while ensuring
 * the history ends with either an assistant message or a tool result message
 * @param chatHistory The chat history to prune
 * @returns The pruned chat history ending with assistant or tool message
 */
export function pruneLastMessage(
  chatHistory: ChatHistoryItem[],
): ChatHistoryItem[] {
  if (chatHistory.length === 0) {
    return chatHistory;
  }

  if (chatHistory.length === 1) {
    // Only one message - always return empty array
    return [];
  }

  const secondToLastIndex = chatHistory.length - 2;
  const secondToLastItem = chatHistory[secondToLastIndex];

  if (
    secondToLastItem.message.role === "assistant" &&
    (secondToLastItem.message as any).toolCalls?.length > 0
  ) {
    return chatHistory.slice(0, -2);
  } else if (secondToLastItem.message.role === "user") {
    return chatHistory.slice(0, -2);
  }

  return chatHistory.slice(0, -1);
}

/**
 * Parameters for auto-compaction check
 */
export interface AutoCompactParams {
  chatHistory: ChatHistoryItem[];
  model: ModelConfig;
  systemMessage?: string;
  tools?: ChatCompletionTool[];
}

export const AUTO_COMPACT_MARKERS = [
  "Auto-compacting",
  "Approaching",
  "自動圧縮",
  "接近中",
];

/**
 * Get a descriptive message for auto-compaction that shows the context limit
 * @param model The model configuration
 * @returns A descriptive message explaining why compaction is needed
 */
export function getAutoCompactMessage(model: ModelConfig): string {
  const limit = getModelContextLimit(model);
  const limitLabel = `${(limit / 1000).toFixed(0)}K`;
  return t(
    `Approaching context limit (${limitLabel} tokens). Auto-compacting chat history...`,
    `コンテキスト上限に接近中です (${limitLabel} トークン)。チャット履歴を自動圧縮しています...`,
  );
}

/**
 * 自動圧縮を発動すべきかを GUI と同じ閾値で判定する。
 * 基準は「実際に送られる履歴ビュー」(cutoff 以降 + 復元された要約)で、
 * 利用可能トークン(contextLength - 安全バッファ - 出力予約)の
 * AUTO_COMPACT_THRESHOLD 比率以上の使用率で発動する。
 */
export function shouldAutoCompact(params: AutoCompactParams): boolean {
  const { chatHistory, model, systemMessage, tools } = params;

  const llmHistory = getLlmHistory(chatHistory);
  const inputTokens = countTotalInputTokens({
    chatHistory: llmHistory,
    systemMessage,
    tools,
    model,
  });
  const contextLimit = getModelContextLimit(model);
  const availableTokens = availableTokensForCompaction(contextLimit);
  const threshold = AUTO_COMPACT_THRESHOLD * availableTokens;

  if (threshold <= 0) {
    throw new Error(
      `context_length が出力予約と安全バッファを下回っています。モデル設定 (context_length / max_tokens) を確認してください`,
    );
  }

  const shouldCompact = inputTokens >= threshold;

  logger.debug("Context usage check", {
    inputTokens,
    contextLimit,
    availableTokens,
    threshold,
    contextUsage: inputTokens / availableTokens,
    shouldCompact,
  });

  return shouldCompact;
}

/**
 * 自動圧縮を発動する場合の cutoff index を返す(-1 はスキップ意思表示)
 */
export function selectAutoCompactionCutoffIndex(
  chatHistory: ChatHistoryItem[],
  model: ModelConfig,
): number {
  return selectCompactionCutoffIndex({
    history: chatHistory,
    contextLength: getModelContextLimit(model),
  });
}
