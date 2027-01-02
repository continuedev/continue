import { ModelConfig } from "@continuedev/config-yaml";
import { BaseLlmApi } from "@continuedev/openai-adapters";
import type { ChatHistoryItem, SessionRequestFailure } from "core/index.js";
import { isCapacityOverflow } from "core/llm/capacityOverflow.js";
import { expandOrphanedReadNotes } from "core/tools/readDedupWindow.js";
import { recordCapacityFailure } from "core/util/measuredCapacity.js";
import type { ChatCompletionFunctionTool } from "openai/resources/chat/completions.mjs";

import { compactChatHistory } from "../compaction.js";
import { planCliCompaction } from "../compactionCliPlan.js";
import { services } from "../services/index.js";
import { getCurrentSession, saveSession } from "../session.js";
import { logger } from "../util/logger.js";
import {
  countTotalInputTokens,
  getModelContextLimit,
  validateContextLength,
} from "../util/tokenizer.js";

import { fromCheckpoint } from "./checkpoint.js";
import { pruneToFit } from "./pruneToFit.js";
import { handleAutoCompaction } from "./streamChatResponse.autoCompaction.js";
import type { StreamCallbacks } from "./streamChatResponse.types.js";

/**
 * The server had no room for the conversation to grow (a capacity overflow,
 * core/llm/capacityOverflow.ts), as `cn` handles it: the size is remembered
 * without lowering the window, the conversation is compacted whatever the
 * threshold says, and the request is sent again, once per turn. The lower
 * cap is used only after `cn facts --accept-capacity`. The reply that was
 * cut off never reached the history (it is added only once a reply ends),
 * so nothing is repeated and no tool call is left unanswered. Anything
 * else, or a second capacity failure in the turn, is thrown, with a
 * sentence saying what was tried.
 */

export interface CapacityRetryState {
  retried: boolean;
}

export function newCapacityRetryState(): CapacityRetryState {
  return { retried: false };
}

export interface CapacityRecoveryOptions {
  model: ModelConfig;
  llmApi: BaseLlmApi;
  isHeadless: boolean;
  isCompacting: boolean;
  callbacks?: StreamCallbacks;
  /** The turn's stop, which also ends the summary request */
  abortController?: AbortController;
  systemMessage: string;
  tools?: ChatCompletionFunctionTool[];
  persistSession?: boolean;
}

const fmt = (n: number) => n.toLocaleString("en-US");

function withDetail(error: unknown, detail: string): Error {
  const message = error instanceof Error ? error.message : String(error);
  const next = new Error(`${message}\n${detail}`);
  if (error instanceof Error) next.name = error.name;
  return next;
}

/** Kept with the session (`requestFailures`): kinds, sizes and times only. */
function noteFailure(
  failure: Omit<SessionRequestFailure, "at" | "kind">,
  persist: boolean,
): void {
  try {
    const session = getCurrentSession();
    session.requestFailures = [
      ...(session.requestFailures ?? []),
      { at: Date.now(), kind: "capacity" as const, ...failure },
    ].slice(-200);
    if (persist) saveSession();
  } catch (error) {
    logger.debug("Could not note the request failure", { error });
  }
}

async function compactIdlePlan(
  compacted: {
    chatHistory: ChatHistoryItem[];
    compactionIndex: number | null;
    wasCompacted: boolean;
  },
  chatHistory: ChatHistoryItem[],
  options: CapacityRecoveryOptions,
): Promise<{
  chatHistory: ChatHistoryItem[];
  compactionIndex: number | null;
  wasCompacted: boolean;
}> {
  const { model, systemMessage, tools } = options;
  if (
    compacted.wasCompacted ||
    planCliCompaction({ chatHistory, model, systemMessage, tools })
  ) {
    return compacted;
  }
  try {
    const forced = await compactChatHistory(
      chatHistory,
      model,
      options.llmApi,
      {
        abortController: options.abortController,
        prefix: { systemMessage, tools },
      },
    );
    return {
      chatHistory: forced.compactedHistory,
      compactionIndex: forced.compactionIndex,
      wasCompacted: forced.compactedHistory.some(
        (item) => item.conversationSummary !== undefined,
      ),
    };
  } catch {
    return { chatHistory, compactionIndex: null, wasCompacted: false };
  }
}

function recallIfOverflow(
  chatHistory: ChatHistoryItem[],
  options: CapacityRecoveryOptions,
): ChatHistoryItem[] | undefined {
  const { model, systemMessage, tools } = options;
  const fit = pruneToFit(
    chatHistory,
    (history) =>
      validateContextLength({
        chatHistory: expandOrphanedReadNotes(fromCheckpoint(history)),
        model,
        safetyBuffer: 100,
        systemMessage,
        tools,
      }),
    undefined,
    chatHistory,
  );
  return fit.removed > 0 && fit.validation.isValid ? fit.history : undefined;
}

/**
 * After a request failed: the history to send again, or the error to throw.
 * Never retries twice in a turn, and never a request that was not refused
 * for room.
 */
export async function recoverFromCapacityOverflow(
  error: unknown,
  chatHistory: ChatHistoryItem[],
  state: CapacityRetryState,
  options: CapacityRecoveryOptions,
): Promise<
  | { retry: true; chatHistory: ChatHistoryItem[] }
  | { retry: false; error: unknown }
> {
  const message = error instanceof Error ? error.message : String(error);
  if (!isCapacityOverflow(message)) return { retry: false, error };
  // A summary request that has no room fails the compact; it must not compact
  // the summary prompt or consume the turn's one retry.
  if (options.isCompacting) return { retry: false, error };
  const { model, systemMessage, tools, persistSession = true } = options;

  const contextLength = getModelContextLimit(model);
  let positions: number | undefined;
  try {
    positions = countTotalInputTokens({
      chatHistory: fromCheckpoint(chatHistory),
      model,
      systemMessage,
      tools,
    });
  } catch {
    positions = undefined;
  }
  const entry =
    positions && model.provider && model.model
      ? recordCapacityFailure({
          provider: model.provider,
          apiBase: model.apiBase,
          model: model.model,
          failedAt: positions,
        })
      : undefined;
  const size = positions ? ` at about ${fmt(positions)} tokens` : "";
  const limit = entry
    ? ` The configured window is still in use. Accept the lower cap of ${fmt(entry.limit)} tokens with \`cn facts --model ${model.model} --accept-capacity\`, or forget it with \`cn facts --model ${model.model} --clear-capacity\`.`
    : "";
  const base = {
    provider: model.provider ?? "",
    model: model.model ?? "",
    ...(positions && { positions }),
    contextLength,
    ...(entry && { limit: entry.limit }),
  };

  const stop = (
    recovery: SessionRequestFailure["recovery"],
    detail: string,
  ) => {
    noteFailure({ ...base, recovery }, persistSession);
    logger.warn(detail);
    return { retry: false as const, error: withDetail(error, detail) };
  };

  if (options.isCompacting) {
    return stop(
      "compaction-failed",
      `The server had no room for the compaction request${size}.${limit}`,
    );
  }
  if (state.retried) {
    return stop(
      "already-retried",
      `The server had no room for the conversation${size}. It was already compacted and sent again once in this turn, so it was not tried again.${limit}`,
    );
  }
  state.retried = true;

  options.callbacks?.onStatusMessage?.(
    `The server had no room for the conversation${size}: compacting it and sending it again.`,
  );
  let compacted = await handleAutoCompaction(
    chatHistory,
    model,
    options.llmApi,
    {
      isHeadless: options.isHeadless,
      callbacks: {
        onSystemMessage: options.callbacks?.onSystemMessage,
        onContent: options.callbacks?.onContent,
      },
      systemMessage,
      tools,
      persistSession,
      force: true,
      abortController: options.abortController,
    },
  );
  // Stopped: no failure to note; the caller sees the stop and ends the turn
  if (options.abortController?.signal.aborted) {
    return { retry: true, chatHistory };
  }
  compacted = await compactIdlePlan(compacted, chatHistory, options);
  if (!compacted.wasCompacted) {
    const recalled = recallIfOverflow(chatHistory, options);
    if (recalled) return { retry: true, chatHistory: recalled };
    return stop(
      "compaction-failed",
      `The server had no room for the conversation${size}. Compacting it failed, so it was not sent again.${limit}`,
    );
  }
  // The summary is the model's own message: the turn goes on from it as
  // after any compaction in a turn (handleAutoContinuation)
  let next = compacted.chatHistory;
  const svc = services.chatHistory;
  if (typeof svc?.isReady === "function" && svc.isReady()) {
    svc.setHistory(next);
    svc.addUserMessage("continue");
    next = svc.getHistory();
  } else {
    next = [
      ...next,
      { message: { role: "user", content: "continue" }, contextItems: [] },
    ];
  }
  let compactedTo: number | undefined;
  try {
    compactedTo = countTotalInputTokens({
      chatHistory: fromCheckpoint(next),
      model,
      systemMessage,
      tools,
    });
  } catch {
    compactedTo = undefined;
  }
  noteFailure(
    {
      ...base,
      recovery: "compacted-retry",
      ...(compactedTo !== undefined && { compactedTo }),
    },
    persistSession,
  );
  return { retry: true, chatHistory: next };
}
