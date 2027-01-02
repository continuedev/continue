import { ModelConfig } from "@continuedev/config-yaml";
import { BaseLlmApi } from "@continuedev/openai-adapters";
import type { ChatHistoryItem, ChatMessage } from "core/index.js";
import { countBounded } from "core/llm/boundedTokenCount.js";
import {
  expandOrphanedReadNotes,
  withReadNotesAsFull,
} from "core/tools/readDedupWindow.js";
import {
  firstAfterSummary,
  firstRequestToQuote,
  isCompactionPlan,
  planCompaction,
  withQuotedFirstRequest,
} from "core/util/compactionPlan.js";
import {
  summariseSpan,
  type SummaryRequest,
} from "core/util/compactionSummarizer.js";
import {
  checkpointIndex,
  withCheckpointIndex,
} from "core/util/historyCheckpoint.js";
import { chatMessagesFromUnifiedHistory } from "core/util/messageConversion.js";
import { withOverflowRetry } from "core/util/overflowRetry.js";
import { summaryMessageText } from "core/util/summaryMessage.js";
import { encode } from "gpt-tokenizer";
import { ChatCompletionFunctionTool } from "openai/resources.mjs";

function encodeCount(text: string): number {
  return countBounded((piece) => encode(piece).length, text);
}

import { expandCliHistoryForPlan, nativeIndex } from "./compactionCliExpand.js";
import {
  cliCompactionShares,
  getPrepareThreshold,
  headTokensForPlan,
  lastRequestPrefix,
  newestTurnStart,
  summaryTextForPlan,
} from "./compactionCliPlan.js";
import { runPreCompactHooks } from "./hooks/lifecycleHooks.js";
import { fromCheckpoint } from "./stream/checkpoint.js";
import { streamChatResponse } from "./stream/streamChatResponse.js";
import { StreamCallbacks } from "./stream/streamChatResponse.types.js";
import { resetCliToolListHold } from "./tools/toolListHold.js";
import { forgetWrittenFiles } from "./tools/writtenFiles.js";
import { logger } from "./util/logger.js";
import {
  countChatHistoryItemTokens,
  countChatHistoryTokens,
  countToolDefinitionTokens,
  countTotalInputTokens,
  getModelContextLimit,
  getModelMaxTokens,
} from "./util/tokenizer.js";

// Buffer cap/ratio for auto-compaction threshold calculation
export const AUTO_COMPACT_BUFFER_CAP = 15_000;
export const AUTO_COMPACT_BUFFER_RATIO = 0.8;

export interface CompactionResult {
  compactedHistory: ChatHistoryItem[];
  compactionIndex: number;
  compactionContent: string;
}

export interface CompactionCallbacks {
  onStreamContent?: (content: string) => void;
  onStreamComplete?: () => void;
  onError?: (error: Error) => void;
}

export interface CompactionOptions {
  callbacks?: CompactionCallbacks;
  abortController?: AbortController;
  systemMessageTokens?: number;
  /** What started it, for PreCompact hooks. Defaults to "manual". */
  trigger?: "manual" | "auto";
  /** Summarise and keep the result; do not write it into the history. */
  prepareOnly?: boolean;
  /** A summary already made for this span: insert it, with no request. */
  preparedSummary?: string;
  preparedSpanEnd?: number;
  /** Last conversation request's system message and tools, when one exists. */
  prefix?: {
    systemMessage?: string;
    tools?: ChatCompletionFunctionTool[];
  };
}

/** Share of the room left after the reply one summary request may use. */
const REQUEST_MARGIN = 0.9;

/**
 * The span a compaction summarises: everything after the newest summary (the
 * checkpoint) up to `end`, as the model sees it, and that summary to carry
 * forward. The system message is the head and is never summarised; system
 * notes the TUI adds to the history are not part of the conversation.
 */
export function compactionSpan(
  chatHistory: ChatHistoryItem[],
  end = chatHistory.length,
): {
  previousSummary?: string;
  messages: ChatMessage[];
} {
  const start = firstAfterSummary(chatHistory);
  const previousSummary =
    start > 0 ? chatHistory[start - 1].conversationSummary : undefined;
  const span = chatHistory
    .slice(start, Math.max(start, end))
    .filter((item) => item.message.role !== "system");
  const messages = chatMessagesFromUnifiedHistory(span).messages.filter(
    (m) => m.role !== "thinking",
  );
  return { previousSummary, messages };
}

/**
 * Where the verbatim tail starts: the planner's boundary (core's
 * compactionPlan.ts, the IDE's), forced, so a compaction the CLI runs keeps
 * the recent turns that fit in the tail's share of the window word for word.
 * The end of the history (everything summarised, as before) when no boundary
 * fits.
 */
function idleCompactEnd(history: ChatHistoryItem[]): number {
  const start = firstAfterSummary(history);
  const protect = newestTurnStart(history);
  const earlier = history
    .slice(start, protect)
    .some(
      (item) =>
        (item.message.role === "user" &&
          item.conversationSummary === undefined) ||
        !!item.toolCallStates?.length,
    );
  return earlier ? protect : history.length;
}

export function tailStart(
  chatHistory: ChatHistoryItem[],
  model: ModelConfig,
  head?: {
    systemMessage?: string;
    tools?: ChatCompletionFunctionTool[];
    summaryText?: string;
    turnTail?: string;
    taskList?: string;
  },
): number {
  const window = getModelContextLimit(model);
  const thresholds = {
    ...cliCompactionShares(model),
    prepare: 0,
    force: 0,
  };
  // The planner reads sizes only from the item after the newest summary: the
  // turns before it are kept for the screen and a rewind, and counting them
  // on every compaction would grow with the whole session
  const expanded = expandCliHistoryForPlan(chatHistory);
  const from = firstAfterSummary(expanded.history);
  const plan = planCompaction({
    history: expanded.history,
    itemTokens: expanded.history.map((item, i) =>
      i < from || item.message.role === "system"
        ? 0
        : // A Read note is counted as its full text: once its copy is in
          // the summarised span, the request sends that text instead
          countChatHistoryItemTokens(withReadNotesAsFull(item), model),
    ),
    headTokens: head ? headTokensForPlan({ chatHistory, ...head }) : 0,
    window,
    thresholds,
  });
  if (!isCompactionPlan(plan)) return idleCompactEnd(chatHistory);
  const nativeEnd = nativeIndex(plan.spanEnd, expanded, chatHistory.length);
  const nativeStart = nativeIndex(plan.spanStart, expanded, chatHistory.length);
  // A span that is only the system message is not a conversation to summarise.
  const asked = chatHistory
    .slice(nativeStart, nativeEnd)
    .some(
      (item) =>
        (item.message.role === "user" &&
          item.conversationSummary === undefined) ||
        !!item.toolCallStates?.length ||
        item.message.role === "tool",
    );
  if (!asked) return idleCompactEnd(chatHistory);
  // Keep the planner's tail even when it is over budget. Recall and prune
  // handle overflow; summarising the newest turn would drop the current step.
  return nativeEnd;
}

/**
 * The summary as the request carries it: a user message, as in the IDE.
 * `historyLength` is the history's length once it is in: the items before
 * that index were made before the compaction, so their signed reasoning is
 * not sent again on a model with the prefix check (sentHistory.ts).
 */
export function summaryItem(
  summary: string,
  historyLength?: number,
): ChatHistoryItem {
  return {
    message: { role: "user", content: summaryMessageText(summary) },
    contextItems: [],
    conversationSummary: summary,
    ...(historyLength !== undefined && {
      conversationSummaryHistoryLength: historyLength,
    }),
  };
}

/**
 * What the person reads when the summary request stalled: the sentence for a
 * turn's reply (streamStall.ts) speaks of a message and a reply to ask again.
 */
function compactionFailure(error: Error): Error {
  if (error.name !== "StreamStalledError") return error;
  const failure = new Error(
    "The model stopped answering the summary request, so it was ended and nothing was compacted. Check that the model server is responding, switch models with /model, or give it longer with CONTINUE_STREAM_STALL_SECONDS",
  );
  failure.name = error.name;
  return failure;
}

/** Insert `summary` before the tail at `end` and keep every earlier item. */
async function applySummaryAt(
  chatHistory: ChatHistoryItem[],
  end: number,
  compactionContent: string,
  abortController?: AbortController,
): Promise<CompactionResult> {
  const compactedHistory: ChatHistoryItem[] = [
    ...chatHistory.slice(0, end),
    summaryItem(
      withCheckpointIndex(
        compactionContent,
        checkpointIndex(chatHistory, end - 1, {
          recall: "Recall",
          search: "SearchHistory",
        }),
      ),
      chatHistory.length + 1,
    ),
    ...chatHistory.slice(end),
  ];
  const { rebaseLoopRun } = await import("./stream/sentHistory.js");
  if (!abortController?.signal.aborted) {
    rebaseLoopRun(end);
    forgetWrittenFiles();
    resetCliToolListHold();
  }
  return { compactedHistory, compactionContent, compactionIndex: end };
}

/**
 * Compacts a chat history into a summary (core/util/compactionSummarizer.ts):
 * the span since the last summary is deduplicated and summarised whole,
 * in parts merged afterwards when it does not fit one request. Nothing is
 * pruned to make the request fit, and the previous summary is carried forward.
 * @param chatHistory The current chat history to compact
 * @param model The model configuration
 * @param llmApi The LLM API instance
 * @param options Optional configuration including callbacks, abort controller, and system message tokens
 * @returns The compacted history with compaction index
 */
export async function compactChatHistory(
  chatHistory: ChatHistoryItem[],
  model: ModelConfig,
  llmApi: BaseLlmApi,
  options?: CompactionOptions,
): Promise<CompactionResult> {
  const {
    callbacks,
    abortController,
    systemMessageTokens = 0,
    trigger = "manual",
    prepareOnly = false,
    preparedSummary,
    preparedSpanEnd,
    prefix: givenPrefix,
  } = options || {};
  const prefix = givenPrefix ?? lastRequestPrefix();
  await runPreCompactHooks(trigger);

  const historySystem = chatHistory.find(
    (item) => item.message.role === "system",
  );
  const systemMessage = prefix?.systemMessage
    ? ({
        message: { role: "system", content: prefix.systemMessage },
        contextItems: [],
      } satisfies ChatHistoryItem)
    : historySystem;
  const head = systemMessage
    ? countChatHistoryTokens([systemMessage], model)
    : systemMessageTokens;
  const contextLimit = getModelContextLimit(model);
  // The request's own reply limit is the model's, so it is kept out as well
  const requestTokens = Math.max(
    1_024,
    Math.floor(
      (contextLimit - Math.min(getModelMaxTokens(model), contextLimit / 4)) *
        REQUEST_MARGIN,
    ) - head,
  );
  // The requests' own controller: a stalled stream aborts it (streamStall.ts),
  // and that must not read as the person's stop on the caller's controller
  const controller = new AbortController();
  const stop = () => controller.abort();
  abortController?.signal.addEventListener("abort", stop, { once: true });
  if (abortController?.signal.aborted) stop();
  // Our estimate of the request last sent, for what a refusal teaches
  let lastRequestEstimate: number | undefined;

  /** One summary request: the system message, then the prompt. */
  const complete = async (request: SummaryRequest): Promise<string> => {
    lastRequestEstimate = head + encodeCount(request.prompt);
    let text = "";
    const streamCallbacks: StreamCallbacks = {
      onContent: (content: string) => {
        text += content;
        callbacks?.onStreamContent?.(content);
      },
      onContentComplete: () => {
        callbacks?.onStreamComplete?.();
      },
    };
    const run = async (tools?: NonNullable<typeof prefix>["tools"]) => {
      text = "";
      await streamChatResponse(
        [
          ...(systemMessage ? [systemMessage] : []),
          {
            message: { role: "user", content: request.prompt },
            contextItems: [],
          },
        ],
        model,
        llmApi,
        controller,
        streamCallbacks,
        true,
        {
          persistSession: false,
          ...(tools && { tools }),
          ...(prefix?.systemMessage && { systemMessage: prefix.systemMessage }),
        },
      );
      return text;
    };
    await run(prefix?.tools);
    if (!text.trim()) await run(undefined);
    return text;
  };

  try {
    // The recent turns stay word for word after the summary
    const end =
      preparedSpanEnd === undefined
        ? tailStart(chatHistory, model, {
            systemMessage: prefix?.systemMessage,
            tools: prefix?.tools,
            summaryText: summaryTextForPlan(chatHistory),
          })
        : preparedSpanEnd;
    // Head extras that need services are filled by handleAutoCompaction.
    // /compact still sizes the summary; turn tail and task list are optional.
    if (preparedSummary !== undefined) {
      return applySummaryAt(chatHistory, end, preparedSummary, abortController);
    }
    const span = compactionSpan(chatHistory, end);
    // A request the provider refuses as too long is built again smaller
    const { summary } = await withOverflowRetry(
      requestTokens,
      (budget) =>
        summariseSpan({
          previousSummary: span.previousSummary,
          messages: span.messages,
          requestTokens: budget,
          countTokens: (text) => encodeCount(text),
          complete,
        }),
      {
        headTokens: head,
        model: model.model,
        lastRequestEstimate: () => lastRequestEstimate,
        signal: controller.signal,
      },
    );
    // A short first request is quoted word for word (core's compactionPlan.ts,
    // as Compact and planned compaction do in the IDE). Every summary quotes
    // it again, so it survives a second compaction too.
    const before = chatHistory
      .slice(0, end)
      .filter((h) => !h.conversationSummary);
    const compactionContent = withQuotedFirstRequest(
      summary,
      firstRequestToQuote(before, before.length, (text) => encodeCount(text)),
    );

    if (prepareOnly) {
      return {
        compactedHistory: chatHistory,
        compactionContent,
        compactionIndex: end,
      };
    }
    return applySummaryAt(chatHistory, end, compactionContent, abortController);
  } catch (error) {
    const failure = compactionFailure(error as Error);
    logger.error("Compaction failed", failure);
    callbacks?.onError?.(failure);
    throw failure;
  } finally {
    abortController?.signal.removeEventListener("abort", stop);
  }
}

/**
 * Finds the compaction index in a chat history
 * @param chatHistory The chat history to search
 * @returns The index of the compaction message, or null if not found
 */
export function findCompactionIndex(
  chatHistory: ChatHistoryItem[],
): number | null {
  // The newest: a second compaction continues from the first
  const at = firstAfterSummary(chatHistory) - 1;
  return at < 0 ? null : at;
}

/**
 * Gets the history to send to the LLM, taking compaction into account
 * @param fullHistory The complete chat history
 * @param compactionIndex The index of the compaction message, if any
 * @returns The history to send to the LLM
 */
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

export function getHistoryForLLM(
  fullHistory: ChatHistoryItem[],
  compactionIndex: number | null,
): ChatHistoryItem[] {
  if (compactionIndex === null || compactionIndex >= fullHistory.length) {
    return fullHistory;
  }

  // Include system message (if at index 0) and everything from compaction index forward
  const systemMessage =
    fullHistory[0]?.message?.role === "system" ? fullHistory[0] : null;
  const messagesFromCompaction = fullHistory.slice(compactionIndex);

  return systemMessage && compactionIndex > 0
    ? [systemMessage, ...messagesFromCompaction]
    : messagesFromCompaction;
}

/**
 * Parameters for auto-compaction check
 */
export interface AutoCompactParams {
  chatHistory: ChatHistoryItem[];
  model: ModelConfig;
  systemMessage?: string;
  tools?: ChatCompletionFunctionTool[];
}

/**
 * Get a descriptive message for auto-compaction that shows the context limit
 * @param model The model configuration
 * @returns A descriptive message explaining why compaction is needed
 */
export function getAutoCompactMessage(model: ModelConfig): string {
  const limit = getModelContextLimit(model);
  return `Approaching context limit (${(limit / 1000).toFixed(0)}K tokens). Auto-compacting chat history...`;
}

/**
 * The part of the window kept for the reply: `maxTokens`, unless that leaves
 * nothing to compact into (it may be larger than the window). Then a quarter
 * of the window; the request's own cap is fitted to the room left anyway.
 */
export function getReplyReserve(model: ModelConfig): number {
  const contextLimit = getModelContextLimit(model);
  const maxTokens = getModelMaxTokens(model);
  const inputSpace = contextLimit - maxTokens;
  return inputSpace > 0 ? maxTokens : Math.floor(contextLimit / 4);
}

/**
 * Input token count at which auto-compaction applies a summary.
 *
 * By default this is the GUI planner's force share of the accept-gated window
 * (local 85%, cloud 90%). A model's `contextManagement.autoCompactRatio`
 * replaces that with a plain fraction of the input space, and
 * `contextManagement.autoCompactTokens` caps the result.
 */
export function getAutoCompactThreshold(model: ModelConfig): number {
  const contextLimit = getModelContextLimit(model);
  const maxTokens = getReplyReserve(model);
  const inputSpace = contextLimit - maxTokens;
  const { autoCompactRatio, autoCompactTokens } = model.contextManagement ?? {};

  let threshold: number;
  if (autoCompactRatio === undefined) {
    threshold = Math.floor(contextLimit * cliCompactionShares(model).force);
  } else {
    threshold = Math.floor(autoCompactRatio * inputSpace);
  }
  if (autoCompactTokens !== undefined) {
    threshold = Math.min(threshold, autoCompactTokens);
  }

  return Math.max(0, threshold);
}

export {
  getPrepareThreshold,
  lastRequestPrefix,
  noteLastRequestPrefix,
  planCliCompaction,
  preparedCliCompaction,
  recallOldestPostSummaryToolResults,
  rememberCliPlan,
  rememberPreparedCliCompaction,
  resetCliCompactionState,
  usablePreparedCliCompaction,
} from "./compactionCliPlan.js";

/**
 * The input tokens of the request built from the history: from the newest
 * summary on (sentHistory.ts), with every Read note whose copy that part does
 * not hold counted as the full text it is sent as (readDedupWindow.ts).
 */
export function requestInputTokens(params: {
  chatHistory: ChatHistoryItem[];
  model: ModelConfig;
  systemMessage?: string;
  tools?: ChatCompletionFunctionTool[];
}): number {
  return countTotalInputTokens({
    ...params,
    chatHistory: expandOrphanedReadNotes(fromCheckpoint(params.chatHistory)),
  });
}

/**
 * Check if the chat history exceeds the auto-compact threshold.
 * Accounts for system message and tool definitions in the calculation.
 * @param params Object containing chatHistory, model, optional systemMessage, and optional tools
 * @returns Whether auto-compacting should be triggered
 */
export function shouldAutoCompact(params: AutoCompactParams): boolean {
  const { model, systemMessage, tools } = params;
  const inputTokens = requestInputTokens({
    chatHistory: params.chatHistory,
    systemMessage,
    tools,
    model,
  });
  const contextLimit = getModelContextLimit(model);
  const maxTokens = getReplyReserve(model);
  const compactionThreshold = getAutoCompactThreshold(model);
  const prepareThreshold = Math.min(
    getPrepareThreshold(model),
    compactionThreshold,
  );

  const toolTokens = tools ? countToolDefinitionTokens(tools) : 0;
  const systemTokens = systemMessage ? encodeCount(systemMessage) : 0;
  let shouldCompact = inputTokens >= compactionThreshold;

  // Compaction only shrinks the history. If the system message and tools
  // alone reach the threshold, compacting cannot get under it and would run
  // on every request, so wait until the input no longer fits at all.
  const fixedTokens = systemTokens + toolTokens;
  if (
    shouldCompact &&
    fixedTokens >= compactionThreshold &&
    inputTokens < contextLimit - maxTokens
  ) {
    logger.warn(
      "Auto-compaction threshold is below the system message and tools; skipping compaction until the context is full",
      { fixedTokens, compactionThreshold },
    );
    shouldCompact = false;
  }

  logger.debug("Context usage check", {
    inputTokens,
    historyTokens: inputTokens - systemTokens - toolTokens,
    systemTokens,
    toolTokens,
    contextLimit,
    maxTokens,
    reservedForOutput: maxTokens,
    compactionBuffer: contextLimit - maxTokens - compactionThreshold,
    compactionThreshold,
    prepareThreshold,
    shouldCompact,
  });

  return shouldCompact;
}

/**
 * Whether a summary should be prepared now: at the planner's prepare share,
 * below the force share. A CLI turn is an agent loop, so this does not wait.
 */
export function shouldPrepareCompact(params: AutoCompactParams): boolean {
  if (shouldAutoCompact(params)) return false;
  const inputTokens = requestInputTokens({
    chatHistory: params.chatHistory,
    systemMessage: params.systemMessage,
    tools: params.tools,
    model: params.model,
  });
  const forceAt = getAutoCompactThreshold(params.model);
  const prepareAt = Math.min(getPrepareThreshold(params.model), forceAt);
  return inputTokens >= prepareAt && inputTokens < forceAt;
}
