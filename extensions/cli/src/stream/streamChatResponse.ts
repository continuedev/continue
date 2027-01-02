/* eslint-disable max-lines */
import { ModelConfig } from "@continuedev/config-yaml";
import { BaseLlmApi } from "@continuedev/openai-adapters";
import type { ChatHistoryItem, ModelUse } from "core/index.js";
import { acquireLocalRequestSlot } from "core/llm/localRequestGate.js";
import { expandOrphanedReadNotes } from "core/tools/readDedupWindow.js";
import { ToolCallDeltaRecorder } from "core/tools/toolCallEvidence.js";
import {
  endsInTextToolCall,
  isLeakedToolCall,
} from "core/util/toolDialectLeak.js";
import {
  ACT_TURN_NUDGE,
  announcesNextStep,
  LEAKED_CALL_NUDGE,
  LEAKED_CALL_NUDGE_LIMIT,
  TURN_NUDGE_LIMIT,
  TURN_NUDGE_TOTAL,
} from "core/util/turnEnd.js";
import { webContentStore } from "core/util/web/contentStore.js";
import type { ChatCompletionFunctionTool } from "openai/resources.mjs";

import { runStoppedAfter, runStoppedBefore } from "../budget/runLimits.js";
import { requestInputTokens } from "../compaction.js";
import { noteLastRequestPrefix } from "../compactionCliPlan.js";
import { prepareRequestEnvironment } from "../environmentContext.js";
import {
  endItemRunOverBudget,
  stopLoopItemOverBudget,
} from "../loop/loopBudget.js";
import {
  consumeLoopTurnEnd,
  currentModelUse,
  loopRunGoing,
} from "../loop/loopSession.js";
import { resetTurnBudget } from "../permissions/askCountdown.js";
import { services } from "../services/index.js";
import { getCurrentSession } from "../session.js";
import { telemetryService } from "../telemetry/telemetryService.js";
import { applyChatCompletionToolOverrides } from "../tools/applyToolOverrides.js";
import { ToolCall } from "../tools/index.js";
import { logCliDebugPrompt } from "../util/debugPromptLog.js";
import {
  chatCompletionStreamWithBackoff,
  isContextLengthError,
  withExponentialBackoff,
} from "../util/exponentialBackoff.js";
import { logger } from "../util/logger.js";
import {
  recordTruncatedReply,
  TRUNCATED_REPLY_MESSAGE,
} from "../util/replyTally.js";
import { dumpRequest } from "../util/requestDump.js";
import { validateContextLength } from "../util/tokenizer.js";

import { deliverJobReports } from "./backgroundReports.js";
import {
  newCapacityRetryState,
  recoverFromCapacityOverflow,
} from "./capacityRecovery.js";
import { type EmptyReplyState, retryEmptyReply } from "./emptyReply.js";
import { getRequestTools, handleToolCalls } from "./handleToolCalls.js";
import { noteMainTurn } from "./jobEndWatch.js";
import {
  leakedCallNudgeAllowed,
  noteLeakedCallNudge,
  noteUnrunTextCall,
  startTextCallTurn,
  unrunTextCallMessage,
} from "./leakedCallNudge.js";
import { throwIfLocalServerUnreachable } from "./localServerFailure.js";
import {
  newMidReplyDropState,
  recoverMidReplyDrop,
  type MidReplyDropState,
} from "./midReplyDrop.js";
import { outputSinkFor } from "./outputMeter.js";
import {
  promptProgressOf,
  promptProgressSinkFor,
  requestsPromptProgress,
} from "./promptProgress.js";
import { cannotFitMessage, prunedNotice, pruneToFit } from "./pruneToFit.js";
import { ReasoningAccumulator, type StreamedReasoning } from "./reasoning.js";
import { resetRefusalCount } from "./refusalCap.js";
import { resetRepeatGuard } from "./repeatGuard.js";
import { buildChatRequestBody } from "./requestBody.js";
import { dumpPromptSegments } from "./segmentDump.js";
import { sentHistory } from "./sentHistory.js";
import { injectSteeringMessage } from "./steering.js";
import {
  handleAutoContinuation,
  handleNormalAutoCompaction,
  handlePostToolValidation,
  handlePreApiCompaction,
} from "./streamChatResponse.compactionHelpers.js";
import {
  announceIdgafAtTurnStart,
  cacheReadTokens,
  processChunkContent,
  recoveryHoldOf,
  processToolCallDelta,
  withoutPhantomToolCalls,
  costCents,
  recordStreamTelemetry,
  trackFirstTokenTime,
} from "./streamChatResponse.helpers.js";
import { StreamCallbacks } from "./streamChatResponse.types.js";
import {
  modelIsLocal,
  throwIfStalled,
  withStallDeadline,
} from "./streamStall.js";
import { taskListBlockForRequest } from "./taskListBlock.js";
import { recordCliToolCallEvidence } from "./toolCallEvidence.js";
import { hintToolDialectLeak } from "./toolDialectLeak.js";
import {
  historyForHeldTools,
  holdRequestTools,
  noteHeldToolsUsage,
} from "./toolListHoldStep.js";
import {
  markUnparsedArguments,
  resetIncompleteCounts,
} from "./unparsedArguments.js";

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
    } catch {}
  }
  return chatHistory;
}

// Helper function to process a single chunk
interface ProcessChunkOptions {
  chunk: any;
  aiResponse: string;
  toolCallsMap: Map<string, ToolCall>;
  indexToIdMap: Map<number, string>;
  callbacks?: StreamCallbacks;
  isHeadless?: boolean;
  /** The reply's reasoning so far. */
  reasoning?: ReasoningAccumulator;
  /** The shapes of the reply's tool-call deltas (core/tools/toolCallEvidence.ts). */
  evidence?: ToolCallDeltaRecorder;
}

function processChunk(options: ProcessChunkOptions): {
  aiResponse: string;
  shouldContinue: boolean;
} {
  const {
    chunk,
    aiResponse,
    toolCallsMap,
    indexToIdMap,
    callbacks,
    isHeadless,
    reasoning,
    evidence,
  } = options;
  const holding = recoveryHoldOf(chunk);
  if (holding !== undefined) callbacks?.onRecoveryHold?.(holding);
  // Safety check: ensure chunk has the expected structure
  if (!chunk.choices || !chunk.choices[0]) {
    return { aiResponse, shouldContinue: true };
  }

  const choice = chunk.choices[0];
  if (!choice.delta) {
    return { aiResponse, shouldContinue: true };
  }

  let updatedResponse = aiResponse;

  // The model's reasoning, shown live where a caller asks for it; never
  // written to stdout or added to the reply
  const now = Date.now();
  const thought = reasoning?.add(choice.delta, now);
  if (thought) callbacks?.onReasoning?.(thought);
  if (thought) evidence?.noteThinking();
  if (choice.delta.content || choice.delta.tool_calls) {
    reasoning?.markAnswer(now);
  }

  // Handle content streaming
  if (choice.delta.content) {
    updatedResponse = processChunkContent(
      choice.delta.content,
      aiResponse,
      callbacks,
      isHeadless,
    );
  }

  // Handle tool calls
  if (choice.delta.tool_calls) {
    for (const toolCallDelta of choice.delta.tool_calls) {
      evidence?.noteDelta(toolCallDelta);
      processToolCallDelta(toolCallDelta, toolCallsMap, indexToIdMap);
      callbacks?.onToolCallDelta?.(
        toolCallDelta.function?.arguments?.length ?? 0,
        toolCallDelta.function?.name || undefined,
      );
    }
  }

  return { aiResponse: updatedResponse, shouldContinue: true };
}

interface ProcessStreamingResponseOptions {
  chatHistory: ChatHistoryItem[];
  model: ModelConfig;
  llmApi: BaseLlmApi;
  abortController: AbortController;
  callbacks?: StreamCallbacks;
  isHeadless?: boolean;
  tools?: ChatCompletionFunctionTool[];
  systemMessage: string;
  isCompacting?: boolean; // also: compaction gets no Loop mode plan block
  /**
   * The use's tail (`modeModels.<use>.tail`), appended to every user message
   * of this request, the same line each time, so the system message is
   * unchanged and each request extends the one before it.
   */
  turnTail?: string;
  /**
   * The turn's one recovery from a connection that closed mid-reply
   * (midReplyDrop.ts). Without it such a failure is thrown.
   */
  midReplyDrop?: MidReplyDropState;
  /**
   * The person's turns before `chatHistory` (sentHistory.ts): the notices are
   * numbered over the whole history, which a compaction keeps.
   */
  userTurnBase?: number;
  /**
   * The full saved history, for Recall ids. `chatHistory` may start at the
   * newest summary, so counting rN on that slice would name the wrong result.
   */
  idHistory?: ChatHistoryItem[];
}

/** Bedrock's request ID or the provider's response ID, from the first chunk that has one. */
function firstRequestId(
  current: string | undefined,
  chunk: { id?: string },
): string | undefined {
  return current ?? (chunk.id || undefined);
}

/** The provider's finish_reason of the last chunk that carried one. */
function latestFinishReason(
  current: string | undefined,
  chunk: { choices?: { finish_reason?: string | null }[] },
): string | undefined {
  return chunk.choices?.[0]?.finish_reason ?? current;
}

/** What a provider said about a stop its finish_reason does not explain. */
function latestStopDetail(
  current: string | undefined,
  chunk: { stopDetail?: string },
): string | undefined {
  return chunk.stopDetail ?? current;
}

/**
 * A reply the output limit cut off is not a finished answer: say so to the
 * person and count it, instead of passing it off as complete.
 */
function noteTruncation(
  finishReason: string | undefined,
  stopDetail: string | undefined,
  facts: { requestId: string | undefined; outputTokens: number },
  callbacks: StreamCallbacks | undefined,
): void {
  // A stop the adapter explained (a filter) is said the same way
  if (stopDetail) callbacks?.onStatusMessage?.(stopDetail);
  if (finishReason !== "length") return;
  recordTruncatedReply();
  logger.warn("Reply cut off at the model's output limit", facts);
  callbacks?.onStatusMessage?.(TRUNCATED_REPLY_MESSAGE);
}

/** Per-turn budget for the end-of-turn nudges (core/util/turnEnd.ts). */
interface TurnNudges {
  sinceToolUse: number;
  thisTurn: number;
  /** Nudges for a tool call written as text; one per turn (H13) */
  leaked: number;
}

/**
 * A headless agent turn that ends by announcing its next step ("Let me
 * check...") with no tool call gets a nudge to take it; nobody else is there
 * to say "go on". A nudge that led to tool calls worked and the budget starts
 * again; one that led to another announcement did not, and the turn ends. A
 * few per turn at most. Loop runs have their own nudge in the driver, and a
 * compaction's or subagent's run is left alone. Returns the history with the
 * nudge appended, or undefined when the turn is not nudged.
 */
function nudgeAnnouncedStep(args: {
  content: string;
  shouldContinue: boolean;
  shouldAutoContinue: boolean;
  isHeadless: boolean;
  isCompacting: boolean;
  chatHistory: ChatHistoryItem[];
  nudges: TurnNudges;
  toolNames: string[];
}): ChatHistoryItem[] | undefined {
  const { nudges } = args;
  if (args.shouldContinue) nudges.sinceToolUse = 0;
  // An announced step is nudged in a headless turn only, where nobody is there
  // to say "go on"; a tool call written as text in any turn, when the setting
  // and the session cap allow it (leakedCallNudge.ts)
  const mayNudgeLeak = leakedCallNudgeAllowed();
  const eligible =
    !args.shouldContinue &&
    !args.shouldAutoContinue &&
    (args.isHeadless || mayNudgeLeak) &&
    !args.isCompacting &&
    !loopRunGoing() &&
    nudges.thisTurn < TURN_NUDGE_TOTAL;
  if (!eligible) return undefined;
  // A tool call written as text counts as an announcement: it is the same
  // stop with nothing done. It gets its own text and its own cap of one per
  // turn, and nothing in it is parsed or run (isLeakedToolCall, H13).
  const leaked =
    mayNudgeLeak &&
    nudges.leaked < LEAKED_CALL_NUDGE_LIMIT &&
    isLeakedToolCall({ content: args.content, knownTools: args.toolNames });
  // The nudge for a call in text has its own cap, so an announced step that
  // was nudged just before does not use it up
  const announced =
    args.isHeadless &&
    nudges.sinceToolUse < TURN_NUDGE_LIMIT &&
    announcesNextStep(args.content);
  if (!leaked && !announced) {
    return undefined;
  }
  const text = leaked ? LEAKED_CALL_NUDGE : ACT_TURN_NUDGE;
  nudges.sinceToolUse++;
  nudges.thisTurn++;
  if (leaked) {
    nudges.leaked++;
    noteLeakedCallNudge();
  }
  logger.debug(
    leaked
      ? "Turn ended on a tool call written as text; nudging"
      : "Turn ended on an announced step; nudging",
    { nudgesThisTurn: nudges.thisTurn },
  );
  const svc = services.chatHistory;
  if (typeof svc?.isReady === "function" && svc.isReady()) {
    svc.addUserMessage(text);
    return svc.getHistory();
  }
  return [
    ...args.chatHistory,
    { message: { role: "user", content: text }, contextItems: [] },
  ];
}

/**
 * A turn that ends with the call still in its text did not do what it set out
 * to: recorded, so a headless run fails (streamJsonHeadless.ts), and said in
 * an interactive one.
 */
function noteTurnEndedOnTextCall(args: {
  content: string;
  toolNames: string[];
  callbacks: StreamCallbacks | undefined;
}): void {
  if (loopRunGoing()) return;
  if (
    !endsInTextToolCall({
      content: args.content,
      knownTools: args.toolNames,
    })
  ) {
    return;
  }
  noteUnrunTextCall();
  // A headless -p run has no status line: it says this when it exits
  args.callbacks?.onStatusMessage?.(unrunTextCallMessage());
}

/**
 * After a round of tool calls: the context-limit check on their results
 * (handlePostToolValidation), then the normal auto-compaction check at the
 * model's threshold. `wasCompacted` says whether either compacted.
 */
async function compactAfterTools(
  toolCalls: ToolCall[],
  chatHistory: ChatHistoryItem[],
  shouldContinue: boolean,
  ctx: Parameters<typeof handlePostToolValidation>[2],
): Promise<{ chatHistory: ChatHistoryItem[]; wasCompacted: boolean }> {
  const post = await handlePostToolValidation(toolCalls, chatHistory, ctx);
  const normal = await handleNormalAutoCompaction(
    post.chatHistory,
    shouldContinue,
    ctx,
  );
  return {
    chatHistory: normal.chatHistory,
    wasCompacted: post.wasCompacted || normal.wasCompacted,
  };
}

/** The per-turn guards start again with each turn, not with a compaction's run. */
function resetTurnGuards(isCompacting: boolean): void {
  if (isCompacting) return;
  resetRefusalCount();
  resetRepeatGuard();
  resetIncompleteCounts();
}

/** Any chunk is data: the spinner row counts silence from the last one. */
function noteChunk(callbacks: StreamCallbacks | undefined): void {
  callbacks?.onChunk?.();
}

/** One chat-sized generation at a time on a local server. */
async function holdLocalSlot(
  apiBase: string | undefined,
  signal: AbortSignal | undefined,
): Promise<() => void> {
  return acquireLocalRequestSlot(apiBase, signal);
}

function throwIfContextLength(error: unknown): void {
  if (!isContextLengthError(error)) return;
  logger.debug(`Context length exceeded: ${error}`);
  throw new Error(`Context length exceeded: ${error}`);
}

// Process a single streaming response and return whether we need to continue
// eslint-disable-next-line max-statements
export async function processStreamingResponse(
  options: ProcessStreamingResponseOptions,
): Promise<{
  content: string;
  finalContent: string; // Added field for final content only
  toolCalls: ToolCall[];
  shouldContinue: boolean;
  usage?: any;
  /** The provider's finish_reason of the last chunk that carried one. */
  finishReason?: string;
  /** The adapter's account of a stop finish_reason does not explain. */
  stopDetail?: string;
  /** The reply's reasoning, when the model sent any. */
  reasoning?: StreamedReasoning;
}> {
  const {
    model,
    llmApi,
    abortController,
    callbacks,
    isHeadless,
    tools,
    systemMessage,
    isCompacting = false,
    turnTail,
  } = options;

  // The request carries one system message, the current `systemMessage`.
  // A system item in the history is left out: `cn serve` stores the startup
  // system message there, fixed before any mode switch, and the TUI stores
  // slash command output and compaction notices there for display only.
  let chatHistory = options.chatHistory.filter(
    (item) => item.message.role !== "system",
  );

  // The session's task list, sent last when the TaskList tool is offered.
  const taskListBlock = taskListBlockForRequest(tools, isCompacting);

  // Safety buffer to account for tokenization estimation errors
  const SAFETY_BUFFER = 100;

  // Validate context length INCLUDING system message and tools
  // The task list block is counted with the system message: it is sent with
  // every request and is never pruned. The tail goes on every user message,
  // so it is counted once per user message of the unpruned history (a
  // pruned history has fewer, so the count errs on the long side).
  const userMessages = chatHistory.filter(
    (item) => item.message.role === "user",
  ).length;
  const fixedText = [
    systemMessage,
    ...(turnTail ? Array<string>(userMessages).fill(turnTail) : []),
    taskListBlock,
  ]
    .filter(Boolean)
    .join("\n");
  // Recall the oldest post-summary tool results until the request fits
  // (pruneToFit.ts): never the newest turn, and never without saying so
  const fit = pruneToFit(
    chatHistory,
    (history) =>
      validateContextLength({
        chatHistory: history,
        model,
        safetyBuffer: SAFETY_BUFFER,
        systemMessage: fixedText,
        tools,
      }),
    undefined,
    options.idHistory,
  );
  if (!fit.validation.isValid) {
    throw new Error(cannotFitMessage(fit));
  }
  if (fit.removed > 0) {
    logger.warn(
      "Left the oldest post-summary tool results out of the request to fit the window",
      {
        removed: fit.removed,
        inputTokens: fit.validation.inputTokens,
        contextLimit: fit.validation.contextLimit,
      },
    );
    callbacks?.onStatusMessage?.(prunedNotice(fit.removed));
  }
  chatHistory = fit.history;

  // The request: system message, validated history with the environment
  // block and the use's tail on the user messages, task list block last (see
  // buildChatRequestBody for why the order matters to the prompt cache).
  // The block comes from the session's snapshot, gathered once and saved
  // with the session; a later local day adds one date notice (ENV32).
  await prepareRequestEnvironment(
    chatHistory,
    isCompacting,
    options.userTurnBase,
  );
  const requestBody = buildChatRequestBody({
    model,
    chatHistory,
    systemMessage,
    tools,
    taskListBlock,
    isCompacting,
    turnTail,
    promptTokens: fit.validation.inputTokens,
    userTurnBase: options.userTurnBase,
  });
  // llama.cpp and Strata say how far they are in a long prompt when asked;
  // asked only when someone will see it, and only of a server whose /props
  // says it takes the field (J17)
  const progressSink = promptProgressSinkFor(callbacks, !!isHeadless);
  // The reply's output by arrival time, for the status row's live rate;
  // counted only when a row will show it
  const outputSink = outputSinkFor(callbacks, !!isHeadless);
  if (progressSink && (await requestsPromptProgress(model))) {
    // Not an OpenAI field, so not in the SDK's type
    (requestBody as unknown as Record<string, unknown>).return_progress = true;
  }
  dumpPromptSegments({
    body: requestBody,
    systemMessage,
    tools,
    taskListBlock,
    turnTail,
    isCompacting,
  });
  // A new request to the model starts a new turn for the decision timer's budget
  resetTurnBudget();
  let requestStartTime = Date.now();

  const streamFactory = async (retryAbortSignal: AbortSignal) => {
    logger.debug("Creating chat completion stream", {
      model,
      messageCount: chatHistory.length,
      toolCount: tools?.length || 0,
    });
    // CONTINUE_DUMP_REQUESTS: the body as handed to the adapter, for diffing
    dumpRequest(requestBody);
    // --debug-prompt-log: the messages, scrubbed, in the capped prompt log
    logCliDebugPrompt({
      model: requestBody.model,
      messages: requestBody.messages,
    });
    return await chatCompletionStreamWithBackoff(
      llmApi,
      requestBody,
      retryAbortSignal,
    );
  };

  let aiResponse = "";
  let finalContent = "";
  const toolCallsMap = new Map<string, ToolCall>();
  const indexToIdMap = new Map<number, string>(); // Track index to ID mapping
  const reasoning = new ReasoningAccumulator();
  const evidence = new ToolCallDeltaRecorder();
  let firstTokenTime: number | null = null;
  let inputTokens = 0;
  let outputTokens = 0;
  let fullUsage: any = null;
  // Bedrock's request ID (its invocation log and the bill use it) or the
  // provider's response ID; empty when the provider sends none.
  let requestId: string | undefined;
  // Why the model stopped: "stop", "tool_calls", or "length" when the reply
  // hit the output limit and is incomplete.
  let finishReason: string | undefined;
  let stopDetail: string | undefined;

  // One chat-sized generation at a time on a local server. Held only for
  // this model request, so a `/btw` can run while tools execute.
  let releaseLocalSlot: () => void = () => {};
  try {
    releaseLocalSlot = await holdLocalSlot(
      model.apiBase,
      abortController?.signal,
    );
    requestStartTime = Date.now();
    const streamWithBackoff = withExponentialBackoff(
      streamFactory,
      abortController.signal,
    );

    // A stream that goes silent is ended instead of waited on (streamStall.ts)
    const streamWithDeadline = withStallDeadline(streamWithBackoff, {
      local: modelIsLocal(model),
      onStall: () => abortController.abort(),
    });

    let chunkCount = 0;
    for await (const chunk of streamWithDeadline) {
      chunkCount++;

      logger.debug("Received chunk", { chunkCount, chunk });

      requestId = firstRequestId(requestId, chunk);
      finishReason = latestFinishReason(finishReason, chunk);
      stopDetail = latestStopDetail(
        stopDetail,
        chunk as { stopDetail?: string },
      );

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

      noteChunk(callbacks);

      // The server's prompt-reading update is not part of the reply; the
      // first chunk that is not one means the reading is over
      const progress = promptProgressOf(chunk);
      if (progress) {
        progressSink?.update(progress);
        continue;
      }
      progressSink?.clear();
      outputSink.chunk(chunk);

      // Track first token time
      firstTokenTime = trackFirstTokenTime(
        firstTokenTime,
        chunk,
        requestStartTime,
        model,
        tools,
      );

      const result = processChunk({
        chunk,
        aiResponse,
        toolCallsMap,
        indexToIdMap,
        callbacks,
        isHeadless,
        reasoning,
        evidence,
      });
      aiResponse = result.aiResponse;
      if (!result.shouldContinue) break;
    }

    outputSink.end();
    const responseEndTime = Date.now();
    const cost = recordStreamTelemetry({
      requestStartTime,
      responseEndTime,
      inputTokens,
      outputTokens,
      model,
      tools,
      fullUsage,
    });
    const totalDuration = responseEndTime - requestStartTime;

    // Enhance fullUsage with model and cost for saving to session
    if (fullUsage) {
      fullUsage.model = model.model;
      fullUsage.cost_cents = costCents(cost);
    }

    const facts = { requestId, outputTokens };
    noteTruncation(finishReason, stopDetail, facts, callbacks);
    void hintToolDialectLeak({
      model,
      content: aiResponse,
      toolCalls: Array.from(toolCallsMap.values()),
      callbacks,
    });

    logger.debug("Stream complete", {
      requestId,
      finishReason,
      chunkCount,
      responseLength: aiResponse.length,
      toolCallsCount: toolCallsMap.size,
      inputTokens,
      outputTokens,
      cacheReadTokens: cacheReadTokens(fullUsage?.prompt_tokens_details),
      cacheWriteTokens: fullUsage?.prompt_tokens_details?.cache_write_tokens,
      cost,
      duration: totalDuration,
    });
  } catch (error: any) {
    outputSink.end();
    const errorDuration = Date.now() - requestStartTime;

    // Log failed API request
    telemetryService.logApiRequest({
      model: model.model,
      durationMs: errorDuration,
      success: false,
      error: error.message || String(error),
    });

    // A stall ended the request itself. It is a failure, not a stop: thrown, so
    // that the terminal, headless runs, `cn serve`, Loop workers and a
    // compaction all see it (streamStall.ts)
    throwIfStalled(error);
    if (error.name === "AbortError" || abortController?.signal.aborted) {
      logger.debug("Stream aborted");
      return {
        content: aiResponse,
        finalContent: aiResponse,
        toolCalls: [],
        shouldContinue: false,
        usage: fullUsage,
        reasoning: reasoning.result(Date.now()),
      };
    }

    throwIfContextLength(error);

    // A refused connection to a local server names its host and port
    throwIfLocalServerUnreachable(error, model);

    // A connection that closed mid-reply keeps its tool calls, answered as
    // interrupted and not run; any other failure is thrown (midReplyDrop.ts)
    return recoverMidReplyDrop(
      error,
      {
        content: aiResponse,
        toolCalls: toolCallsMap.values(),
        usage: fullUsage,
        reasoning: reasoning.result(Date.now()),
      },
      options.midReplyDrop,
      callbacks,
    );
  } finally {
    progressSink?.clear();
    releaseLocalSlot();
  }

  // A call with no name and no arguments is a stray delta and goes. One with
  // arguments but no name stays, so it is answered (it used to vanish, and
  // the model never learnt its call did nothing)
  const mergedCalls = Array.from(toolCallsMap.values());
  const validToolCalls = withoutPhantomToolCalls(mergedCalls);
  recordCliToolCallEvidence({
    model,
    tools,
    recorder: evidence,
    merged: mergedCalls,
    kept: validToolCalls,
  });
  markUnparsedArguments(validToolCalls, finishReason, requestBody.max_tokens);

  // Always preserve the content - it should be displayed regardless of tool calls
  finalContent = aiResponse;

  return {
    content: aiResponse,
    finalContent: finalContent,
    toolCalls: validToolCalls,
    shouldContinue: validToolCalls.length > 0,
    usage: fullUsage,
    finishReason,
    stopDetail,
    reasoning: reasoning.result(Date.now()),
  };
}

export interface StreamChatResponseOptions {
  /**
   * Whether auto-compaction saves the compacted history to the current
   * session. False for sub-agents, whose child history is not the session's.
   */
  persistSession?: boolean;
  /**
   * The use the requests are made for, when it is not the session's
   * (currentModelUse: a running Loop item or re-plan, else the permission
   * mode's). A subagent's run passes `subagent`: its requests then take the
   * subagent's prompt and no tail, whatever the parent turn is doing.
   */
  use?: ModelUse;
  /**
   * Called after each model request, once that request's usage is on the
   * session. A loop worker uses it to report usage to the parent before the
   * next request, so the budget can stop the wave during the item.
   */
  onRequest?: () => void;
  /**
   * The web content store's session for this run's tool calls: a subagent's
   * run passes its own (`subagentStoreId`). Default: the current session's.
   */
  webSessionId?: string;
  /** Compaction: the last conversation request's tools, for a prefix-identical summary. */
  tools?: ChatCompletionFunctionTool[];
  /** Compaction: the last conversation request's system message. */
  systemMessage?: string;
}

/** The current session's id, or none before one exists (some tests). */
function currentWebSessionId(): string | undefined {
  try {
    return getCurrentSession().sessionId;
  } catch {
    return undefined;
  }
}

/**
 * One turn. When it ends, however it ends, its turn-scoped pages (no-store,
 * credentialed, non-public) leave the web content store
 * (core/util/web/contentStore.ts); a compaction runs inside a turn and does
 * not end it.
 */
// eslint-disable-next-line max-params
export async function streamChatResponse(
  chatHistory: ChatHistoryItem[],
  model: ModelConfig,
  llmApi: BaseLlmApi,
  abortController: AbortController,
  callbacks?: StreamCallbacks,
  isCompacting = false,
  options: StreamChatResponseOptions = {},
) {
  const webSessionId = options.webSessionId ?? currentWebSessionId();
  // The main agent's turn: while it runs, a background job's end waits for
  // its next request instead of showing the person a line
  const mainTurn =
    !isCompacting && !options.use && (options.persistSession ?? true);
  if (mainTurn) noteMainTurn(true);
  try {
    return await runTurn(
      chatHistory,
      model,
      llmApi,
      abortController,
      callbacks,
      isCompacting,
      { ...options, ...(webSessionId ? { webSessionId } : {}) },
    );
  } finally {
    if (mainTurn) noteMainTurn(false);
    if (!isCompacting && webSessionId) webContentStore.endTurn(webSessionId);
  }
}

/**
 * The system message for this request and the use's tail for its newest user
 * message. A compaction's request gets no tail; test doubles of the service
 * may not have the method.
 */
async function turnTextsForRequest(
  isCompacting: boolean,
  fixedUse?: ModelUse,
): Promise<{ systemMessage: string; turnTail: string | undefined }> {
  const use = fixedUse ?? currentModelUse();
  const systemMessage = await services.systemMessage.getSystemMessage(
    services.toolPermissions.getState().currentMode,
    use,
  );
  const turnTail = isCompacting
    ? undefined
    : services.systemMessage.turnTail?.(use);
  return { systemMessage, turnTail };
}

// Main function that handles the conversation loop
// eslint-disable-next-line max-params, max-statements, complexity
async function runTurn(
  chatHistory: ChatHistoryItem[],
  model: ModelConfig,
  llmApi: BaseLlmApi,
  abortController: AbortController,
  callbacks?: StreamCallbacks,
  isCompacting = false,
  options: StreamChatResponseOptions = {},
) {
  const { persistSession = true, use: fixedUse, webSessionId } = options;
  logger.debug("streamChatResponse called", {
    model,
    historyLength: chatHistory.length,
    hasCallbacks: !!callbacks,
    use: fixedUse,
  });

  const isHeadless = services.toolPermissions.isHeadless();

  let fullResponse = "";
  let finalResponse = "";
  let compactionOccurredThisTurn = false; // Track if compaction happened during this conversation turn
  let autoContinuedLastIteration = false; // Whether the previous iteration only sent our own "continue"
  // End-of-turn nudges (core/util/turnEnd.ts): one between tool calls, a few per turn
  const nudges: TurnNudges = { sinceToolUse: 0, thisTurn: 0, leaked: 0 };
  const midReplyDrop = newMidReplyDropState();
  const emptyReply: EmptyReplyState = { retried: false };
  const capacityRetry = newCapacityRetryState();
  resetTurnGuards(isCompacting);
  // A subagent's or a worker's run does not decide how the session's turn ended
  const sessionTurn = !isCompacting && !fixedUse && persistSession;
  if (sessionTurn) startTextCallTurn();
  if (!isCompacting && !fixedUse && persistSession) announceIdgafAtTurnStart();

  while (true) {
    // Token and time budgets are also checked between items (decideNext).
    // Checking here stops an item that has already spent them from making
    // another request.
    if (stopLoopItemOverBudget()) {
      break;
    }
    // An item's own turn, token or time limit ends its run here, between two
    // requests, with its work kept (the driver goes on to the next item)
    if (endItemRunOverBudget()) {
      break;
    }

    // If ChatHistoryService is available, refresh local chatHistory view
    chatHistory = refreshChatHistoryFromService(chatHistory, isCompacting);
    // Background jobs that ended since the last request: told as a new
    // message at the start of this one (backgroundReports.ts)
    if (!isCompacting && !fixedUse && persistSession) {
      chatHistory = deliverJobReports(chatHistory);
    }
    logger.debug("Starting conversation iteration");

    // The system message and the use's tail, once per iteration (both can
    // change with the permission mode, and a Loop turn has a use of its own);
    // a caller with a use of its own (a subagent's run, the review worker)
    // keeps it
    const turnTexts = await turnTextsForRequest(isCompacting, fixedUse);
    const systemMessage =
      isCompacting && options.systemMessage
        ? options.systemMessage
        : turnTexts.systemMessage;
    const turnTail = turnTexts.turnTail;

    // Recompute tools on each iteration to handle mode changes during
    // streaming; while the prompt cache is warm a change to them waits (C80)
    const mainRequest = !fixedUse && persistSession;
    const held = holdRequestTools({
      rawTools: await getRequestTools(isHeadless),
      model,
      historyLength: chatHistory.length,
      main: mainRequest,
      callbacks,
    });
    const tools =
      isCompacting && options.tools
        ? options.tools
        : applyChatCompletionToolOverrides(
            held.tools,
            model.chatOptions?.toolOverrides,
          );
    if (!isCompacting) {
      noteLastRequestPrefix({ systemMessage, tools });
    }

    // Pre-API auto-compaction checkpoint (now includes tools)
    const preCompactionResult = await handlePreApiCompaction(chatHistory, {
      model,
      llmApi,
      isCompacting,
      isHeadless,
      callbacks,
      systemMessage,
      tools,
      persistSession,
      abortController,
    });
    if (abortController.signal.aborted) return finalResponse || fullResponse;
    chatHistory = preCompactionResult.chatHistory;
    compactionOccurredThisTurn ||= preCompactionResult.wasCompacted;

    logger.debug("Tools prepared", {
      toolCount: tools.length,
      toolNames: tools.map((t) => t.function.name),
    });

    // Run limits: do not send a request the budget, turn or time limit forbids
    if (
      runStoppedBefore(isCompacting, () =>
        requestInputTokens({ chatHistory, model, systemMessage, tools }),
      )
    ) {
      break;
    }

    // Get response from LLM ("Steer now" interrupts only while it streams;
    // Loop mode sends each run without the turns before it)
    callbacks?.onModelStreaming?.(true);
    // From the newest summary on (sentHistory.ts). Reasoning minted under an
    // earlier tool list is left out on the models that refuse it (core
    // thinkingCutAfterToolChange)
    const sent = sentHistory(
      historyForHeldTools(
        chatHistory,
        preCompactionResult.wasCompacted ? undefined : held.thinkingCut,
      ),
      isCompacting,
      model.model,
      systemMessage,
    );
    const response = await processStreamingResponse({
      isHeadless,
      // A Read note whose copy this request does not send goes as its full
      // text (core/tools/readDedupWindow.ts)
      chatHistory: expandOrphanedReadNotes(sent.history),
      idHistory: chatHistory,
      userTurnBase: sent.userTurnBase,
      model,
      llmApi,
      abortController,
      callbacks,
      tools,
      systemMessage,
      isCompacting,
      turnTail,
      midReplyDrop,
    })
      .then((r) => ({ ok: true as const, ...r }))
      .catch((error: unknown) => ({ ok: false as const, error }))
      .finally(() => callbacks?.onModelStreaming?.(false));
    if (!response.ok) {
      // The server had no room for the conversation: compacted and sent
      // again, once per turn (capacityRecovery.ts); anything else is thrown
      const recovered = await recoverFromCapacityOverflow(
        response.error,
        chatHistory,
        capacityRetry,
        {
          model,
          llmApi,
          isHeadless,
          isCompacting,
          callbacks,
          systemMessage,
          tools,
          persistSession,
          abortController,
        },
      );
      if (!recovered.retry) throw recovered.error;
      if (abortController?.signal.aborted) return finalResponse || fullResponse;
      chatHistory = recovered.chatHistory;
      continue;
    }
    const {
      content,
      toolCalls,
      shouldContinue,
      usage,
      reasoning,
      finishReason,
      stopDetail,
    } = response;

    options.onRequest?.();
    if (mainRequest && !isCompacting) noteHeldToolsUsage(model, usage);

    // The reply's whole reasoning, once: after the request's usage and
    // before the reply's message is reported
    if (reasoning) callbacks?.onReasoningComplete?.(reasoning);

    if (abortController?.signal.aborted) {
      return finalResponse || content || fullResponse;
    }

    // The request that crossed the budget is counted above. Stop before its
    // tools, and before another request.
    if (stopLoopItemOverBudget()) {
      break;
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

    // Run limits: this reply's real usage is counted; stop before its tools
    if (runStoppedAfter(isCompacting, usage)) {
      break;
    }

    // A summary request must not run tools or write the live session.
    if (isCompacting) {
      return finalResponse || content || fullResponse;
    }

    // Handle tool calls and check for early return. This updates history via ChatHistoryService.
    const shouldReturn = await handleToolCalls({
      toolCalls,
      chatHistory,
      content,
      callbacks,
      isHeadless,
      usage,
      reasoning,
      abortSignal: abortController.signal,
      ...(webSessionId ? { sessionId: webSessionId } : {}),
      model,
    });

    // Stopped while the tools ran: no compaction and no further request
    if (shouldReturn || abortController?.signal.aborted) {
      return finalResponse || content || fullResponse;
    }

    // Loop mode: FinishItem (or a plan the loop asked for) ends the turn
    // with no further request; undelivered steered answers go with the next run.
    if (consumeLoopTurnEnd(isCompacting)) {
      break;
    }

    // The model answered a tool result with nothing: the same request goes
    // out once more before the turn ends (emptyReply.ts)
    if (
      retryEmptyReply(emptyReply, {
        content,
        toolCalls: toolCalls.length,
        finishReason,
        stopDetail,
        history: chatHistory,
        skip: isCompacting || loopRunGoing(),
        onStatusMessage: (message) => callbacks?.onStatusMessage?.(message),
      })
    ) {
      continue;
    }

    // After the tools: the context-limit check on their results, then the
    // normal auto-compaction check at the model's threshold
    const afterTools = await compactAfterTools(
      toolCalls,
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
        persistSession,
        abortController,
      },
    );
    if (abortController.signal.aborted) return finalResponse || content;
    chatHistory = afterTools.chatHistory;
    compactionOccurredThisTurn ||= afterTools.wasCompacted;

    // Tool boundary: deliver a message the person steered with, so the next
    // request already sees it. This runs after the post-tool checks so that
    // pruning an oversized tool result cannot drop the message instead.
    if (toolCalls.length > 0 && !abortController?.signal.aborted) {
      chatHistory = (await injectSteeringMessage(callbacks, chatHistory))
        .chatHistory;
    }

    // If compaction happened during this turn and we're about to stop,
    // automatically send a continuation message to keep the agent going
    const autoContinueResult = handleAutoContinuation(
      compactionOccurredThisTurn,
      shouldContinue,
      chatHistory,
      autoContinuedLastIteration,
    );
    chatHistory = autoContinueResult.chatHistory;
    const shouldAutoContinue = autoContinueResult.shouldAutoContinue;

    // Reset the flag once a continuation went out, to avoid continuing forever
    compactionOccurredThisTurn &&= !shouldAutoContinue;
    autoContinuedLastIteration = shouldAutoContinue;

    // An announced-but-not-taken step gets a nudge (nudgeAnnouncedStep)
    const nudged = nudgeAnnouncedStep({
      content,
      shouldContinue,
      shouldAutoContinue,
      isHeadless,
      isCompacting,
      chatHistory,
      nudges,
      toolNames: tools.map((t) => t.function.name),
    });
    if (nudged) {
      chatHistory = nudged;
      continue;
    }

    // Check if we should continue (skip break if auto-continuing after compaction)
    if (!shouldContinue && !shouldAutoContinue) {
      if (sessionTurn) {
        noteTurnEndedOnTextCall({
          content,
          toolNames: tools.map((t) => t.function.name),
          callbacks,
        });
      }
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
