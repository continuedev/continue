// File name: compactionCutoff.ts
// © 2026 Schwarzemona All rights reserved.
/**
 * 会話圧縮(compaction)の cutoff 選定と発動閾値を GUI / CLI 共通で扱う純粋関数集。
 *
 * cutoff 項目に `conversationSummary` を添付すると、その項目より後ろの履歴だけが
 * 次のコンテキストへ採用され、要約は先頭の user メッセージとして復元される
 * (gui の constructMessages / cli の getLlmHistory が同じ規則を守る)。
 */
import type { ChatHistoryItem } from "../index.js";
import { formatConversationSummaryMessage } from "./conversationCompaction.js";
import { findLastIndex } from "./findLast.js";
import { renderChatMessage, renderContextItems } from "./messageContent.js";

/**
 * contextUsage がこの比率に達したときに自動圧縮を発動する。
 * core が送信前に prune する「利用可能トークン」(`contextLength - 安全バッファ -
 * MIN_RESPONSE_TOKENS`)に対する比率で、1 未満 = prune 発動前に圧縮する余白を残す。
 */
export const AUTO_COMPACT_THRESHOLD = 0.9;

// core/llm/countTokens.ts の MIN_RESPONSE_TOKENS / 安全バッファと同期させること
const MIN_RESPONSE_TOKENS = 1000;
const MAX_COUNTING_SAFETY_BUFFER = 1000;
const COUNTING_SAFETY_PROPORTION = 0.02;
const ASCII_CHARS_PER_TOKEN = 4;
/** 圧縮後に保持末尾へ割り当てる、利用可能トークンに対する比率 */
const TAIL_BUDGET_RATIO = 0.25;
/** 旧 summary から cutoff までにこの数未満の項目しかない場合は再圧縮しない */
const MIN_ITEMS_BETWEEN_SUMMARY_AND_CUTOFF = 4;
/** 保護末尾単体でこれを超える場合、圧縮しても利得がないためスキップ */
const MIN_USEFUL_COMPACT_RATIO = 0.6;

/** 文字数ベースのトークン見積もり。発動判定は正確なトークナイザ使う側が別に行うため、
 * ここでは末尾予算の相対配分だけを扱う(GUI バンドルへトークナイザを取り込まない)。 */
function estimateTokens(text: string): number {
  let wideChars = 0;
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) > 0x7f) {
      wideChars++;
    }
  }
  return Math.ceil(
    wideChars + (text.length - wideChars) / ASCII_CHARS_PER_TOKEN,
  );
}

function historyItemTokens(item: ChatHistoryItem): number {
  // history の tool item は constructMessages が assistant の toolCallStates から再注入するため計数しない
  let tokens =
    item.message.role === "tool"
      ? 0
      : estimateTokens(renderChatMessage(item.message));

  for (const toolCallState of item.toolCallStates ?? []) {
    if (toolCallState.output?.length) {
      tokens += estimateTokens(renderContextItems(toolCallState.output));
    }
  }
  return tokens;
}

/**
 * 送信前に使えるトークン数 (core の compileChatMessages の availableTokens と同じ式)。
 * 自動圧縮の発動閾値と末尾予算の両方の基準になる。
 */
export function availableTokensForCompaction(contextLength: number): number {
  return (
    contextLength -
    Math.min(
      MAX_COUNTING_SAFETY_BUFFER,
      contextLength * COUNTING_SAFETY_PROPORTION,
    ) -
    MIN_RESPONSE_TOKENS
  );
}

/**
 * 最新の実在する要約の history index を返す(-1 は要約なし)。
 * 要約保持項目より後ろのみがコンテキストへ採用されるため、この位置が圧縮範囲の起点になる。
 */
export function findLatestSummaryIndex(
  history: ChatHistoryItem[],
): number | undefined {
  const index = findLastIndex(history, (item) => !!item.conversationSummary);
  return index === -1 ? undefined : index;
}

/**
 * cutoff の role は問わない(ConversationSummary は全 role で描画される)。
 * cutoff の item は summary キャリアとして次の context から除外されるため、
 * 直後が tool result だと親 assistant(toolCallStates 保持者)と分断され、
 * 未包含の tool 出力が要約にも context にも残らず失われる。これのみ禁止する。
 */
function isSelectableCutoff(
  history: ChatHistoryItem[],
  index: number,
): boolean {
  return (
    history[index] !== undefined &&
    index < history.length - 1 &&
    history[index + 1]?.message.role !== "tool"
  );
}

/**
 * 自動圧縮_cutoff の history index_ を返す(-1 はスキップ意思表示)。
 * cutoff の item に summary が添付され、constructMessages の既存規則により
 * cutoff より後の末尾のみが次のコンテキストへ採用される。
 */
export function selectCompactionCutoffIndex(params: {
  history: ChatHistoryItem[];
  contextLength: number;
}): number {
  const { history, contextLength } = params;
  if (history.length < 2) {
    return -1;
  }

  const availableTokens = availableTokensForCompaction(contextLength);
  const tailBudget = availableTokens * TAIL_BUDGET_RATIO;

  // 末尾から逆順にトークンを積み、予算内の先頭項目までを保護対象の目処とする。
  // 最後の 1 項目は予算超過でも必ず保護する。
  let tailTokens = 0;
  let protectedStart = history.length;
  for (let i = history.length - 1; i >= 0; i--) {
    const tokens = historyItemTokens(history[i]);
    if (tailTokens + tokens > tailBudget && protectedStart < history.length) {
      break;
    }
    tailTokens += tokens;
    protectedStart = i;
  }

  // 予算目処から**後ろへ**選べる cutoff を探す。沈黙作業では assistant+tool の連鎖が続くため、
  // 前へ探すと保護末尾が膨らんで圧縮自体が中止になる。連鎖がある場合は末尾を詰める方向へ取る。
  let cutoffIndex = protectedStart - 1;
  while (
    cutoffIndex < history.length - 1 &&
    !isSelectableCutoff(history, cutoffIndex)
  ) {
    cutoffIndex++;
  }
  if (!isSelectableCutoff(history, cutoffIndex)) {
    // 後ろに分断しない境界が無い場合のみ、前へ戻して探す
    while (cutoffIndex >= 0 && !isSelectableCutoff(history, cutoffIndex)) {
      cutoffIndex--;
    }
  }
  if (cutoffIndex < 0) {
    // 圧縮対象が存在しない
    return -1;
  }

  // 後方寄せで保護末尾は増えるため、実測の末尾トークンで利得を判定する。
  let protectedTokens = 0;
  for (let i = cutoffIndex + 1; i < history.length; i++) {
    protectedTokens += historyItemTokens(history[i]);
  }
  if (protectedTokens > availableTokens * MIN_USEFUL_COMPACT_RATIO) {
    return -1;
  }

  const lastSummaryIndex = findLatestSummaryIndex(history) ?? -1;
  if (cutoffIndex - lastSummaryIndex < MIN_ITEMS_BETWEEN_SUMMARY_AND_CUTOFF) {
    return -1;
  }

  return cutoffIndex;
}

/**
 * 送信対象の履歴ビューを返す。最新の要約保持項目より後ろだけを採用し、
 * 要約は先頭の user メッセージとして復元する。
 * gui は constructMessages で、cli はこの関数で同じ規則を守る。
 */
export function getLlmHistory(history: ChatHistoryItem[]): ChatHistoryItem[] {
  const summaryIndex = findLatestSummaryIndex(history);
  if (summaryIndex === undefined) {
    return history;
  }

  const summary = history[summaryIndex].conversationSummary ?? "";
  if (!summary.trim()) {
    return history;
  }

  // system 項目は送信件で別途注入されるが、従来 API と同じく先頭に保持したまま返す
  const systemItem = history[0]?.message?.role === "system" ? [history[0]] : [];

  const summaryItem: ChatHistoryItem = {
    message: {
      role: "user",
      content: formatConversationSummaryMessage(summary),
    },
    contextItems: [],
  };

  return [...systemItem, summaryItem, ...history.slice(summaryIndex + 1)];
}

/**
 * 手動圧縮 (/compact 等) で要約を添付する history index を返す(-1 は対象なし)。
 * 明示的な目標 step がないコマンド由来の圧縮のため、末尾 1 ターンを残す
 * 「選択できる最後の cutoff」を採用する。
 */
export function selectManualCompactionCutoffIndex(
  history: ChatHistoryItem[],
): number {
  for (let index = history.length - 2; index >= 0; index--) {
    if (isSelectableCutoff(history, index)) {
      return index;
    }
  }
  return -1;
}
