import { ModelConfig } from "@continuedev/config-yaml";
import type { ChatHistoryItem } from "core/index.js";
import { countBounded } from "core/llm/boundedTokenCount.js";
import { thresholdsForTarget } from "core/llm/compactionTarget.js";
import {
  type ContextClass,
  contextClassFor,
} from "core/llm/contextThresholds.js";
import { withReadNotesAsFull } from "core/tools/readDedupWindow.js";
import {
  COMPACTION_THRESHOLDS,
  type CompactionPlan,
  firstAfterSummary,
  isCompactionPlan,
  planCompaction,
} from "core/util/compactionPlan.js";
import { resultIdsByCallId } from "core/util/historyIndex.js";
import { summaryMessageText } from "core/util/summaryMessage.js";
import { encode } from "gpt-tokenizer";
import type { ChatCompletionFunctionTool } from "openai/resources/chat/completions.mjs";

function encodeCount(text: string): number {
  return countBounded((piece) => encode(piece).length, text);
}

import {
  expandCliHistoryForPlan,
  mapPlanToNative,
} from "./compactionCliExpand.js";
import {
  countChatHistoryItemTokens,
  countToolDefinitionTokens,
  getModelContextLimit,
} from "./util/tokenizer.js";

export { expandCliHistoryForPlan } from "./compactionCliExpand.js";

/** Providers that run on this machine when no apiBase is configured. */
const LOCAL_PROVIDERS = new Set([
  "ollama",
  "lmstudio",
  "llama.cpp",
  "llamafile",
  "lemonade",
]);

export interface LastRequestPrefix {
  systemMessage?: string;
  tools?: ChatCompletionFunctionTool[];
}

export interface PlanHeadExtras {
  systemMessage?: string;
  tools?: ChatCompletionFunctionTool[];
  summaryText?: string;
  turnTail?: string;
  taskList?: string;
}

export interface PreparedCliCompaction {
  planId: string;
  spanEnd: number;
  summary: string;
}

let previousPlan: CompactionPlan | undefined;
let prepared: PreparedCliCompaction | undefined;
let lastPrefix: LastRequestPrefix | undefined;

/** The class of a CLI model: local address, or a local provider with none. */
export function cliContextClass(model: ModelConfig): ContextClass {
  if (model.apiBase) return contextClassFor(model.apiBase);
  return model.provider && LOCAL_PROVIDERS.has(model.provider)
    ? "local"
    : "cloud";
}

/** Planner shares for this model, scaled down when a token target is set. */
export function cliCompactionShares(model: ModelConfig) {
  const window = getModelContextLimit(model);
  const shares = COMPACTION_THRESHOLDS[cliContextClass(model)];
  return thresholdsForTarget(
    shares,
    window,
    model.contextManagement?.autoCompactTokens,
  );
}

export function getPrepareThreshold(model: ModelConfig): number {
  const window = getModelContextLimit(model);
  return Math.max(0, Math.floor(window * cliCompactionShares(model).prepare));
}

export function noteLastRequestPrefix(prefix: LastRequestPrefix): void {
  lastPrefix = {
    ...(prefix.systemMessage !== undefined && {
      systemMessage: prefix.systemMessage,
    }),
    ...(prefix.tools !== undefined && { tools: prefix.tools }),
  };
}

export function lastRequestPrefix(): LastRequestPrefix | undefined {
  return lastPrefix;
}

export function preparedCliCompaction(): PreparedCliCompaction | undefined {
  return prepared;
}

export function rememberPreparedCliCompaction(
  next: PreparedCliCompaction | undefined,
): void {
  prepared = next;
}

export function rememberCliPlan(plan: CompactionPlan | undefined): void {
  previousPlan = plan;
}

export function resetCliCompactionState(): void {
  previousPlan = undefined;
  prepared = undefined;
  lastPrefix = undefined;
}

function itemTokensForPlan(
  chatHistory: ChatHistoryItem[],
  model: ModelConfig,
): number[] {
  const from = firstAfterSummary(chatHistory);
  return chatHistory.map((item, i) =>
    i < from || item.message.role === "system"
      ? 0
      : countChatHistoryItemTokens(withReadNotesAsFull(item), model),
  );
}

export function summaryTextForPlan(
  chatHistory: ChatHistoryItem[],
): string | undefined {
  const start = firstAfterSummary(chatHistory);
  if (start <= 0) return undefined;
  const summary = chatHistory[start - 1]?.conversationSummary;
  return summary ? summaryMessageText(summary) : undefined;
}

export function headTokensForPlan(
  params: {
    chatHistory: ChatHistoryItem[];
  } & PlanHeadExtras,
): number {
  const systemFromHistory = params.chatHistory.find(
    (item) => item.message.role === "system",
  );
  const systemTokens = params.systemMessage
    ? encodeCount(params.systemMessage)
    : systemFromHistory
      ? encodeCount(String(systemFromHistory.message.content ?? ""))
      : 0;
  const toolTokens = params.tools ? countToolDefinitionTokens(params.tools) : 0;
  const summaryTokens =
    firstAfterSummary(params.chatHistory) > 0 && params.summaryText
      ? encodeCount(params.summaryText)
      : 0;
  const tailTokens = params.turnTail ? encodeCount(params.turnTail) : 0;
  const taskTokens = params.taskList ? encodeCount(params.taskList) : 0;
  return systemTokens + toolTokens + summaryTokens + tailTokens + taskTokens;
}

/** The planner's current plan, keeping the previous boundary when it still holds. */
export function planCliCompaction(
  params: {
    chatHistory: ChatHistoryItem[];
    model: ModelConfig;
  } & PlanHeadExtras,
): CompactionPlan | undefined {
  const window = getModelContextLimit(params.model);
  const expanded = expandCliHistoryForPlan(params.chatHistory);
  const result = planCompaction({
    history: expanded.history,
    itemTokens: itemTokensForPlan(expanded.history, params.model),
    headTokens: headTokensForPlan(params),
    window,
    thresholds: cliCompactionShares(params.model),
    modelKey: `${params.model.provider ?? ""}/${params.model.model ?? ""}`,
    previous: previousPlan,
  });
  if (!isCompactionPlan(result)) {
    previousPlan = undefined;
    if (prepared) prepared = undefined;
    return undefined;
  }
  previousPlan = result;
  if (prepared && prepared.planId !== result.id) prepared = undefined;
  return mapPlanToNative(result, expanded, params.chatHistory.length);
}

export function usablePreparedCliCompaction(
  plan: CompactionPlan | undefined,
): PreparedCliCompaction | undefined {
  if (!plan || !prepared || prepared.planId !== plan.id) return undefined;
  return prepared;
}

export function newestTurnStart(history: readonly ChatHistoryItem[]): number {
  let lastUser = -1;
  let lastRound = -1;
  for (let i = 0; i < history.length; i++) {
    const item = history[i];
    if (item.conversationSummary) continue;
    if (item.message.role === "user") lastUser = i;
    const calls =
      item.toolCallStates?.length ||
      (item.message.role === "assistant" &&
        "toolCalls" in item.message &&
        item.message.toolCalls?.length);
    if (calls) lastRound = i;
  }
  const at = Math.max(lastUser, lastRound);
  return at < 0 ? history.length : at;
}

function recallNote(id: string | undefined): string {
  return id
    ? `[This tool result was left out to fit the window. Recall ${JSON.stringify({ id })} returns it.]`
    : "[This tool result was left out to fit the window.]";
}

function recalledItem(
  item: ChatHistoryItem,
  ids: ReadonlyMap<string, string>,
): ChatHistoryItem {
  if (item.message.role === "tool") {
    const id = item.message.toolCallId
      ? ids.get(item.message.toolCallId)
      : undefined;
    return {
      ...item,
      message: { ...item.message, content: recallNote(id) },
    };
  }
  if (!item.toolCallStates?.length) return item;
  return {
    ...item,
    toolCallStates: item.toolCallStates.map((state) => ({
      ...state,
      output: (state.output ?? []).map((out) => ({
        ...out,
        content: recallNote(
          state.toolCallId ? ids.get(state.toolCallId) : undefined,
        ),
      })),
    })),
  };
}

function alreadyRecalled(item: ChatHistoryItem): boolean {
  if (item.message.role === "tool") {
    return String(item.message.content ?? "").startsWith(
      "[This tool result was left out",
    );
  }
  return !!item.toolCallStates?.every((state) =>
    (state.output ?? []).every((out) =>
      String(out.content ?? "").startsWith("[This tool result was left out"),
    ),
  );
}

/**
 * When a request still does not fit after compaction, replace the oldest
 * post-summary tool results with a Recall stub. The newest turn stays.
 * Originals remain in the saved history: this returns a copy for the request.
 */
export function recallOldestPostSummaryToolResults<T extends ChatHistoryItem>(
  history: T[],
  fits: (history: T[]) => boolean,
  idHistory?: readonly ChatHistoryItem[],
): { history: T[]; recalled: number } {
  if (fits(history)) return { history, recalled: 0 };
  const start = firstAfterSummary(history);
  const protect = newestTurnStart(history);
  // Ids are the saved session's rN, not the slice that starts at the summary.
  const ids = resultIdsByCallId(idHistory ?? history);
  let current = history;
  let recalled = 0;
  for (let i = start; i < protect && i < current.length; i++) {
    const item = current[i];
    const hasResult =
      item.message.role === "tool" || !!item.toolCallStates?.length;
    if (!hasResult || alreadyRecalled(item)) continue;
    if (current === history) current = history.slice() as T[];
    current[i] = recalledItem(item, ids) as T;
    recalled++;
    if (fits(current)) break;
  }
  return { history: current, recalled };
}
