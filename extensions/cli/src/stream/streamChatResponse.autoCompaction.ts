import { ModelConfig } from "@continuedev/config-yaml";
import { BaseLlmApi } from "@continuedev/openai-adapters";
import type { ChatHistoryItem } from "core/index.js";
import type { ChatCompletionFunctionTool } from "openai/resources/chat/completions.mjs";
import React from "react";

import {
  compactChatHistory,
  getAutoCompactMessage,
  lastRequestPrefix,
  planCliCompaction,
  rememberPreparedCliCompaction,
  shouldAutoCompact,
  shouldPrepareCompact,
  usablePreparedCliCompaction,
} from "../compaction.js";
import { updateSessionHistory } from "../session.js";
import { formatError } from "../util/formatError.js";
import { logger } from "../util/logger.js";

interface AutoCompactionCallbacks {
  // For streaming mode
  onSystemMessage?: (message: string) => void;
  /** A failed compaction's warning, for a caller with no onSystemMessage */
  onWarning?: (message: string) => void;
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
  tools?: ChatCompletionFunctionTool[];
  /** Save the compacted history to the current session (default true) */
  persistSession?: boolean;
  /** Compact whatever the threshold says (the server had no room, capacityRecovery.ts) */
  force?: boolean;
  /** The person's stop: the summary request ends and the history is kept */
  abortController?: AbortController;
}

async function resolveSystemMessage(provided?: string): Promise<string> {
  if (provided !== undefined) return provided;
  const { services } = await import("../services/index.js");
  return services.systemMessage.getSystemMessage(
    services.toolPermissions.getState().currentMode,
  );
}

function compactStreamCallbacks(isHeadless: boolean) {
  return isHeadless ? undefined : { onStreamComplete: () => {} };
}

async function plannerHeadExtras(
  chatHistory: ChatHistoryItem[],
  tools?: ChatCompletionFunctionTool[],
): Promise<{
  summaryText?: string;
  turnTail?: string;
  taskList?: string;
}> {
  const { summaryTextForPlan } = await import("../compactionCliPlan.js");
  let turnTail: string | undefined;
  let taskList: string | undefined;
  try {
    const { services } = await import("../services/index.js");
    const { currentModelUse } = await import("../loop/loopSession.js");
    turnTail = services.systemMessage.turnTail?.(currentModelUse());
    const { taskListBlockForRequest } = await import("./taskListBlock.js");
    taskList = taskListBlockForRequest(tools) || undefined;
  } catch {
    // Planner head stays system + tools when services are not ready.
  }
  return {
    summaryText: summaryTextForPlan(chatHistory),
    turnTail,
    taskList,
  };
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
  result: any,
  isHeadless: boolean,
  callbacks?: AutoCompactionCallbacks,
) {
  if (isHeadless) return;

  const successMessage = "Chat history auto-compacted successfully.";

  if (callbacks?.onSystemMessage) {
    callbacks.onSystemMessage(successMessage);
  } else if (
    callbacks?.setMessages &&
    callbacks?.setChatHistory &&
    callbacks?.setCompactionIndex
  ) {
    callbacks.setChatHistory(result.compactedHistory);
    callbacks.setCompactionIndex(result.compactionIndex);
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

/**
 * Handle compaction error notification
 */
function handleCompactionError(
  error: any,
  isHeadless: boolean,
  callbacks?: AutoCompactionCallbacks,
) {
  const errorMessage = `Auto-compaction error: ${formatError(error)}`;
  logger.error(errorMessage);

  if (isHeadless) return;

  const warningMessage = `Warning: ${errorMessage}. Continuing without compaction...`;

  if (callbacks?.onSystemMessage) {
    callbacks.onSystemMessage(warningMessage);
  } else if (callbacks?.onWarning) {
    callbacks.onWarning(warningMessage);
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

async function prepareWithoutApplying(args: {
  chatHistory: ChatHistoryItem[];
  model: ModelConfig;
  llmApi: BaseLlmApi;
  compactCallbacks:
    | {
        onStreamContent?: (content: string) => void;
        onStreamComplete: () => void;
      }
    | undefined;
  systemMessageTokens: number;
  abortController?: AbortController;
  prefix: {
    systemMessage?: string;
    tools?: ChatCompletionFunctionTool[];
  };
  plan: ReturnType<typeof planCliCompaction>;
  ready: boolean;
}): Promise<void> {
  if (args.ready) return;
  const made = await compactChatHistory(
    args.chatHistory,
    args.model,
    args.llmApi,
    {
      callbacks: args.compactCallbacks,
      systemMessageTokens: args.systemMessageTokens,
      trigger: "auto",
      abortController: args.abortController,
      prepareOnly: true,
      prefix: args.prefix,
      ...(args.plan && { preparedSpanEnd: args.plan.spanEnd }),
    },
  );
  if (args.abortController?.signal.aborted) return;
  if (!args.plan) return;
  rememberPreparedCliCompaction({
    planId: args.plan.id,
    spanEnd: args.plan.spanEnd,
    summary: made.compactionContent,
  });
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
): Promise<{
  chatHistory: ChatHistoryItem[];
  compactionIndex: number | null;
  wasCompacted: boolean;
}> {
  const {
    isHeadless = false,
    callbacks,
    systemMessage: providedSystemMessage,
    tools,
    persistSession = true,
    force = false,
    abortController,
  } = options;

  const check = {
    chatHistory,
    model,
    systemMessage: providedSystemMessage,
    tools,
  };
  const forceNow = force || shouldAutoCompact(check);
  const prepareNow = !forceNow && shouldPrepareCompact(check);

  if (abortController?.signal.aborted || !model || (!forceNow && !prepareNow)) {
    return { chatHistory, compactionIndex: null, wasCompacted: false };
  }

  logger.info(
    `${forceNow ? "Auto-compaction" : "Compaction prepare"} triggered${isHeadless ? " in headless mode" : ""}`,
  );

  if (forceNow) {
    notifyCompactionStart(getAutoCompactMessage(model), isHeadless, callbacks);
  }

  try {
    const resolvedSystemMessage = await resolveSystemMessage(
      providedSystemMessage,
    );

    const { countChatHistoryItemTokens } = await import("../util/tokenizer.js");
    const systemMessageTokens = countChatHistoryItemTokens(
      {
        message: {
          role: "system",
          content: resolvedSystemMessage,
        },
        contextItems: [],
      },
      model,
    );

    const prefix = lastRequestPrefix() ?? {
      systemMessage: resolvedSystemMessage,
      tools,
    };
    const plan = planCliCompaction({
      chatHistory,
      model,
      systemMessage: resolvedSystemMessage,
      tools,
      ...(await plannerHeadExtras(chatHistory, tools)),
    });
    const ready = usablePreparedCliCompaction(plan);
    // Summary tokens must not land on the turn's onContent: ACP, subagents,
    // and the TUI would treat them as the reply.
    const compactCallbacks = compactStreamCallbacks(isHeadless);

    if (prepareNow) {
      // Nothing before the tail to summarise: a prepare would pay for a
      // full-history summary and then drop it.
      if (!plan) {
        return { chatHistory, compactionIndex: null, wasCompacted: false };
      }
      // A CLI turn is an agent loop: prepare at once, with no idle wait, and
      // do not write the summary into the history until force.
      await prepareWithoutApplying({
        chatHistory,
        model,
        llmApi,
        compactCallbacks,
        systemMessageTokens,
        abortController,
        prefix,
        plan,
        ready: !!ready,
      });
      return { chatHistory, compactionIndex: null, wasCompacted: false };
    }

    // Nothing before the tail to summarise: compacting would summarise the
    // current turn and drop it from the next prompt.
    if (!plan) {
      return { chatHistory, compactionIndex: null, wasCompacted: false };
    }

    // Compact the history: a prepared summary for this plan is applied with
    // no second request. The live plan's span is kept even when no summary
    // was prepared, so force and prepare agree on the tail.
    const result = await compactChatHistory(chatHistory, model, llmApi, {
      callbacks: compactCallbacks,
      systemMessageTokens,
      trigger: "auto",
      abortController,
      prefix,
      preparedSpanEnd: ready?.spanEnd ?? plan.spanEnd,
      ...(ready && {
        preparedSummary: ready.summary,
      }),
    });
    rememberPreparedCliCompaction(undefined);
    // Stopped: what came back is part of a summary, so it is not used
    if (abortController?.signal.aborted) {
      return { chatHistory, compactionIndex: null, wasCompacted: false };
    }

    // Save the compacted session
    if (persistSession) {
      updateSessionHistory(result.compactedHistory);
    }

    // Handle success notification
    handleCompactionSuccess(result, isHeadless, callbacks);

    return {
      chatHistory: result.compactedHistory,
      compactionIndex: result.compactionIndex,
      wasCompacted: true,
    };
  } catch (error: any) {
    // Handle error notification; a stop is not an error
    if (!abortController?.signal.aborted) {
      handleCompactionError(error, isHeadless, callbacks);
    }

    // Overflow compact must not continue as if nothing happened: the caller
    // sees wasCompacted false and stops when the request still does not fit.
    // A prepare failure is not an overflow: the turn goes on uncompacted.
    return { chatHistory, compactionIndex: null, wasCompacted: false };
  }
}
