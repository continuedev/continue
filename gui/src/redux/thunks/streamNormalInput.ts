import { createAsyncThunk, unwrapResult } from "@reduxjs/toolkit";
import { LLMFullCompletionOptions, Usage } from "core";
import {
  describePromptDivergence,
  promptDivergenceLogLine,
  promptParts,
} from "core/llm/promptDivergence";
import { getRuleId } from "core/llm/rules/getSystemMessageWithRules";
import { totalInputTokens } from "core/llm/utils/cacheStats";
import { ToCoreProtocol } from "core/protocol";
import { builtinIsOn } from "core/tools/permissions/policy";
import { isPhantomToolCall } from "core/tools/streamedToolCalls";
import { renderChatMessage } from "core/util/messageContent";
import { failuresInARow } from "core/edit/editRepeat";
import {
  interruptedResultPrefix,
  interruptedToolCallResult,
} from "core/util/truncatedJson";
import { buildLedgerEntry } from "../../util/cacheLedger";
import {
  detectCacheMiss,
  expectedRebuildCauses,
  expectedRoute,
  promptCacheKey,
} from "../../util/cacheSafeguards";
import {
  noteAgentCut,
  noteCompiledRequest,
  noteCompileFailure,
  noteContextWindow,
  noteRequestSent,
  noteTurnEnded,
} from "../../util/chatDebugLog";
import { stopAllowsEmptyRetry, stopWasOutputLimit } from "core/util/turnEnd";
import { emptyStopDetail, shouldRetryEmptyTurn } from "../../util/emptyStop";
import { sentHistoryItems } from "../../util/forkCost";
import { localCacheWarmMs } from "../../util/localWarmWindow";
import {
  INITIAL_PROMPT_CACHE_STATE,
  modelSupportsOneHourCache,
  modelSupportsPromptCacheControl,
  modelUsesLocalPrefixCache,
  promptCacheStatus,
  resolvePromptCache,
  type PromptCacheKey,
} from "../../util/promptCache";
import {
  requestPartsKey,
  requestPartsMemory,
} from "../../util/promptPartsMemory";
import { splitPromptProgress } from "../../util/promptProgress";
import { nextWithDeadline, stallLimitMs } from "../../util/streamDeadline";
import { toolCallsArriveWhole } from "../../util/streamActivity";
import { selectCacheSetting } from "../selectors/selectCacheSetting";
import { selectSelectedChatModel } from "../slices/configSlice";
import {
  abortStream,
  addPromptCompletionPair,
  addRequestUsageToSession,
  clearContextRemovalUndo,
  dropTrailingEmptyAssistant,
  errorToolCall,
  noteStreamEnded,
  noteStreamSent,
  noteToolCheckStep,
  pauseQueuedMessages,
  recordCacheMiss,
  recordCacheRequest,
  requestQueuedMessagesSend,
  setActive,
  setAnsweredRoute,
  setAppliedRulesAtIndex,
  setContextPercentage,
  setInactive,
  setInlineErrorMessage,
  setIsPruned,
  setPromptCacheInputTokens,
  setPromptCacheKey,
  setPromptCacheRequestAt,
  setPromptCacheState,
  setPromptProgress,
  setPromptReadSpeed,
  setRecoveryHold,
  setRetryNotice,
  setSentToolList,
  setToolGenerated,
  noteArrivedToolCall,
  dropPhantomToolCalls,
  endWait,
  streamUpdate,
} from "../slices/sessionSlice";
import { holdAtBoundary } from "../sessions/runControl";
import { requestSlots } from "../sessions/slots";
import { ThunkApiType } from "../store";
import { arrivalRepair } from "../../util/toolCallState";
import { buildChatRequest } from "../util/buildChatRequest";
import { dumpPromptSegments } from "../util/promptSegmentDump";
import { toolStepsOf } from "../util/toolSteps";

import { mainAuditAgent } from "core/tools/permissions/audit/identity";
import { interceptSystemToolCalls } from "core/tools/systemMessageTools/interceptSystemToolCalls";
import {
  isTextFormatParseError,
  ToolCallDeltaRecorder,
} from "core/tools/toolCallEvidence";

import { countingSafetyBuffer } from "core/llm/contextThresholds";
import { isLocalApiBase } from "core/llm/localServers";
import { localOutputLimit } from "core/llm/outputLimit";
import { noteSymptom, outputLimitSymptom } from "../../util/observedSymptoms";
import { fitCompiledRequest, windowIsStandIn } from "core/llm/requestFit";
import { noteCompiledPromptTokens } from "../../util/lastCompiledPrompt";
import { allowOutsideWorkspaceOf } from "../../util/outsideEdits";
import { withheldTools } from "../../util/toolListHold";
import {
  selectApprovalSettings,
  selectAutoApproval,
} from "../selectors/selectAutoApproval";
import {
  selectCurrentToolCalls,
  selectPendingToolCalls,
} from "../selectors/selectToolCalls";
import { callToolById } from "./callToolById";
import { cancelStream } from "./cancelStream";
import {
  buildReviewHistory,
  evaluateToolPolicies,
} from "./evaluateToolPolicies";
import { holdForHeadsUp } from "./headsUp";
import { applyLoopHolds, endRunAtTurnLimit } from "./loopHolds";
import { checkToolDialectLeak } from "./noteToolDialectLeak";
import {
  markUnrunTextToolCall,
  nudgeLeakedToolCall,
} from "./nudgeLeakedToolCall";
import {
  preprocessToolCalls,
  refuseTruncatedToolCalls,
} from "./preprocessToolCallArgs";
import { refuseRoleCalls } from "./refuseRoleCalls";
import { refuseWithheldCalls } from "./refuseWithheldCalls";
import { refuseUnreadableTextToolCalls } from "./refuseUnreadableTextToolCalls";
import { ToolCheckClock } from "./toolCheck";
import { resolveUnknownToolCalls } from "./resolveUnknownToolCalls";
import { noteWait, STOPPED, untilStopped } from "./turnWaits";
import {
  recordToolCallEvidence,
  ReplyEvidenceMeta,
  snapshotCalls,
} from "./toolCallEvidence";
import { checkpointSession } from "./session";
import {
  ensureSessionEnvironment,
  needsSessionEnvironment,
  recordEnvironmentNotices,
} from "./sessionEnvironment";
import { streamResponseAfterToolCall } from "./streamResponseAfterToolCall";
import { commandCallIds, deliverBackgroundReports } from "./backgroundReports";
import { needsTurnContext, recordTurnContext } from "./turnContext";

/** While an answer streams, it is saved this often (STOR6 checkpoints)... */
export const CHECKPOINT_EVERY_MS = 3_000;
/** ...or after this much of it, whichever comes first. */
export const CHECKPOINT_EVERY_CHARS = 32 * 1024;

export const streamNormalInput = createAsyncThunk<
  void,
  {
    legacySlashCommandData?: ToCoreProtocol["llm/streamChat"][0]["legacySlashCommandData"];
    depth?: number;
    /** This request is the one retry of a turn that came back empty. */
    emptyRetry?: boolean;
  },
  ThunkApiType
>(
  "chat/streamNormalInput",
  async (
    { legacySlashCommandData, depth = 0, emptyRetry = false },
    { dispatch, extra, getState },
  ) => {
    if (process.env.NODE_ENV === "test" && depth > 50) {
      const message = `Max stream depth of ${50} reached in test`;
      console.error(message, JSON.stringify(getState(), null, 2));
      throw new Error(message);
    }
    // Stop, or a new session, while the request is being prepared.
    // Capture this controller: abortStream() installs a fresh one, so a
    // later read of streamAborter would miss a Stop that already fired.
    const turnSignal = getState().session.streamAborter.signal;
    if (turnSignal.aborted) return;
    // The session's environment, gathered once by core and frozen with the
    // session (the system line, the shell sentence and the first-message block)
    if (needsSessionEnvironment(getState())) {
      await untilStopped(
        turnSignal,
        ensureSessionEnvironment(getState, dispatch, extra.ideMessenger),
      );
      if (turnSignal.aborted) return;
    }
    recordEnvironmentNotices(getState, dispatch);
    // Background commands that ended since the last request: told as a new
    // message, before the person's message that is about to be sent
    if (commandCallIds(getState().session.history).size > 0) {
      await deliverBackgroundReports(getState, dispatch, extra.ideMessenger);
      if (turnSignal.aborted) return;
    }
    // On a message the person typed: the editor's state and the running
    // commands, when they changed since they were last told
    if (needsTurnContext(getState())) {
      await untilStopped(
        turnSignal,
        recordTurnContext(getState, dispatch, extra.ideMessenger),
      );
      if (turnSignal.aborted) return;
    }
    const state = getState();
    const selectedChatModel = selectSelectedChatModel(state);

    if (!selectedChatModel) {
      throw new Error("No chat model selected");
    }

    // Tools, reasoning, system message and messages: one function builds them,
    // and the compaction request calls it too, so the two start with the same bytes.
    const {
      activeTools,
      completionOptions: builtOptions,
      messages,
      taskListMessage,
      appliedRules,
      appliedRuleIndex,
      systemToolsFramework,
      toolList,
      thinkingCut,
    } = buildChatRequest(state);
    dumpPromptSegments(state);
    // What this request offers: while the cache is warm, the next one offers
    // the same list and a change to it waits (C80)
    dispatch(
      setSentToolList({
        key: toolList.key,
        tools: toolList.tools,
        thinkingCut,
      }),
    );
    let completionOptions: LLMFullCompletionOptions = builtOptions;

    // Prompt caching: the toolbar choice for this model, or when there is none
    // the default for this mode (see effectiveCacheSetting). Auto learns from
    // the pauses between requests this session.
    const cacheStateBefore =
      state.session.promptCache ?? INITIAL_PROMPT_CACHE_STATE;
    const cacheSetting = selectCacheSetting(state);
    // A local server caches every prompt on its own, with no setting
    const localCache = modelUsesLocalPrefixCache(selectedChatModel);
    const cachingWasOn =
      localCache ||
      (modelSupportsPromptCacheControl(selectedChatModel) &&
        promptCacheStatus(selectedChatModel, cacheSetting, cacheStateBefore, 0)
          .on);
    const cacheResolution = resolvePromptCache(
      selectedChatModel,
      cacheSetting,
      cacheStateBefore,
      Date.now(),
      state.session.mode,
    );
    completionOptions = { ...completionOptions, ...cacheResolution.options };
    if (cacheResolution.nextState !== state.session.promptCache) {
      dispatch(setPromptCacheState(cacheResolution.nextState));
    }

    // What the cached prefix is made of: the model, the tools and the system
    // prompt. A change to any of them rebuilds the cache. The system prompt is
    // the final one: base message, matched rules and any conversation summary,
    // so a rule that starts to match is noticed.
    // A model with routes has a cache per account, so the key names the
    // route; if another route answers, the key is rebuilt with that one.
    const finalSystem = messages.find((m) => m.role === "system");
    const cacheKeyFor = (route: string | undefined) =>
      promptCacheKey(
        selectedChatModel,
        activeTools,
        finalSystem ? renderChatMessage(finalSystem) : undefined,
        // Each message after the system one, so an edit or removal of an earlier
        // message is told apart from a conversation that only grew.
        messages.filter((m) => m.role !== "system"),
        { route, options: completionOptions },
      );
    const routeExpected = expectedRoute(
      selectedChatModel,
      cacheStateBefore.lastKey,
    );
    const cacheKey = cacheKeyFor(routeExpected);
    // Where this request's prompt (and the cache entry it writes) ends in the
    // history, so a fork at that point can be priced (forkCost)
    const historyItems = sentHistoryItems(
      state.session.history,
      state.session.loop,
    );

    // TODO parallel tool calls will cause issues with this
    // because there will be multiple tool messages, so which one should have applied rules?
    dispatch(
      setAppliedRulesAtIndex({
        index: appliedRuleIndex,
        appliedRules: appliedRules,
      }),
    );

    // Stop during the prepare above must not start the request
    if (turnSignal.aborted) return;
    dispatch(setActive());
    dispatch(setInlineErrorMessage(undefined));
    noteRequestSent({
      model: selectedChatModel.model,
      provider: selectedChatModel.provider,
      maxTokens:
        completionOptions.maxTokens ??
        selectedChatModel.completionOptions?.maxTokens,
      contextLength: selectedChatModel.contextLength,
    });

    // The task list goes last, after the history and after the conversation's
    // cache point, so a change to it leaves the cached prefix untouched (see
    // core/util/taskPlan.ts). It is not part of the cache key above.
    const precompiledRes = await untilStopped(
      turnSignal,
      noteWait(
        dispatch,
        "compile",
        "compile",
        extra.ideMessenger.request("llm/compileChat", {
          messages: taskListMessage ? [...messages, taskListMessage] : messages,
          options: completionOptions,
        }),
      ),
    );
    if (precompiledRes === STOPPED) {
      // The request may never answer; its record goes with the turn
      dispatch(endWait("compile"));
      return;
    }

    if (precompiledRes.status === "error") {
      if (precompiledRes.error.includes("Not enough context")) {
        noteContextWindow(precompiledRes.error);
        dispatch(
          setInlineErrorMessage({
            kind: "out-of-context",
            detail: precompiledRes.error,
          }),
        );
        dispatch(setInactive());
        dispatch(dropTrailingEmptyAssistant());
        // The turn ended on an error: chips wait until the person sends
        if (getState().session.queuedMessages.length) {
          dispatch(pauseQueuedMessages());
        }
        return;
      } else {
        const compileError = new Error(precompiledRes.error);
        // Marked so the stream wrapper does not also record it as a provider
        // error. The name stays Error: callers match on that.
        (compileError as Error & { compileChat?: boolean }).compileChat = true;
        noteCompileFailure(precompiledRes.error);
        throw compileError;
      }
    }

    const {
      compiledChatMessages,
      didPrune,
      didAge,
      contextPercentage,
      outputTokensAvailable,
    } = precompiledRes.content;
    noteCompiledRequest({ didPrune, didAge });

    // A local model with no configured limit may use the room that is left,
    // so a large tool call is not cut off for no gain
    // No cap at all is sent to a server that picks its own limit
    const serverDecides =
      selectedChatModel.maxTokensSource === "none" &&
      completionOptions.maxTokens === undefined;
    const localMaxTokens = localOutputLimit({
      apiBase: selectedChatModel.apiBase,
      maxTokens:
        completionOptions.maxTokens ??
        selectedChatModel.completionOptions?.maxTokens,
      outputTokensAvailable,
      // A limit for this request alone is the model's source no longer
      maxTokensSource:
        completionOptions.maxTokens !== undefined &&
        selectedChatModel.maxTokensSource !== "none"
          ? "config"
          : selectedChatModel.maxTokensSource,
    });
    if (localMaxTokens) {
      completionOptions = { ...completionOptions, maxTokens: localMaxTokens };
    }
    const askedMaxTokens =
      completionOptions.maxTokens ??
      selectedChatModel.completionOptions?.maxTokens;
    // Compile just counted this prompt. Tokenizing it again here walks the
    // whole transcript on the webview thread, which a long session cannot
    // afford once per request.
    const contextLength = selectedChatModel.contextLength;
    const compiledPromptTokens =
      typeof outputTokensAvailable === "number" &&
      typeof contextLength === "number" &&
      contextLength > 0
        ? Math.max(
            0,
            contextLength -
              countingSafetyBuffer(contextLength) -
              outputTokensAvailable,
          )
        : undefined;
    const promptTokens = compiledPromptTokens ?? 0;
    noteCompiledPromptTokens(state.session.id, compiledPromptTokens);
    // Does not tokenize. The tokenizer module does not load in the webview:
    // importing it there left the chat with no input.
    const budget = fitCompiledRequest({
      model: completionOptions.model ?? selectedChatModel.model,
      provider: selectedChatModel.underlyingProviderName,
      configured: askedMaxTokens,
      contextLength,
      promptTokens,
      localInferenceServer:
        !!selectedChatModel.serverFacts?.facts.inferenceServer,
      // Core does not shorten a reply for a guessed window; neither does
      // the record of what was sent
      contextLengthUnknown: windowIsStandIn(
        selectedChatModel.contextLengthSource,
        selectedChatModel.underlyingProviderName,
      ),
    });
    noteRequestSent({
      model: selectedChatModel.model,
      provider: selectedChatModel.provider,
      // Nothing is sent when the server decides, so nothing is recorded
      ...(serverDecides
        ? {}
        : {
            maxTokens: budget.maxTokens,
            askedMaxTokens: budget.asked,
            ceiling: budget.ceiling,
          }),
      promptEstimate: budget.promptTokens,
      contextLength: selectedChatModel.contextLength,
      pruned: didPrune,
      outputTokensAvailable,
    });

    // What changed since the previous request of this conversation, so a
    // local server's cache miss can say which message it was (docs: local
    // servers, "Why a turn re-reads the whole prompt"). Hashes, no text.
    const divergence = localCache
      ? requestPartsMemory.note(
          requestPartsKey(state.session.id, selectedChatModel.title),
          promptParts(compiledChatMessages, completionOptions),
          taskListMessage ? 1 : 0,
        )
      : undefined;

    dispatch(setIsPruned(didPrune));
    dispatch(setContextPercentage(contextPercentage));
    // This request carries what "Choose what to keep" left: from here an
    // undo would be another edit of the cached conversation
    if (getState().session.contextRemovalUndo) {
      dispatch(clearContextRemovalUndo());
    }

    const streamAborter = state.session.streamAborter;
    // One of the window's request slots, held until the stream ends. The
    // session on screen has it at once, with nothing awaited; a hidden one may
    // wait its turn (sessions/slots.ts).
    const takeSlot = () =>
      requestSlots(extra.ideMessenger).request({
        sessionId: state.session.id,
        model: selectedChatModel,
        signal: streamAborter.signal,
        dispatch,
        getState,
        // Resume sends an ordinary request: a slash command would be lost
        holdOnPause: !legacySlashCommandData,
      });
    let slot = takeSlot();
    while (slot.wait) {
      const outcome = await slot.wait;
      if (outcome === "go") break;
      slot.release();
      if (outcome === "stopped") return;
      if (await holdAtBoundary({ dispatch, getState, extra }, "request")) {
        return;
      }
      // Resumed in the meantime: back in line
      slot = takeSlot();
    }

    const start = Date.now();
    // The shapes of this reply's tool-call deltas, for the evidence record of
    // a malformed reply (core/tools/toolCallEvidence.ts). Fed from the chunks
    // here, never from the reducer; nothing is kept when the reply is clean.
    const evidenceRecorder = new ToolCallDeltaRecorder();
    const evidenceMeta = (): ReplyEvidenceMeta => ({
      provider: selectedChatModel.provider,
      model: selectedChatModel.model,
      format: systemToolsFramework ? "text" : "native",
      dialect:
        selectedChatModel.toolDialect ??
        (systemToolsFramework ? "codeblocks" : undefined),
      reasoning: completionOptions.reasoning,
      offered: activeTools,
    });
    // The reply's stop reason, from the usage on its last chunk: it tells a
    // tool call cut off at the output limit from one that arrived incomplete
    let lastStopReason: string | undefined;
    let lastStopDetail: string | undefined;
    let lastUsage: { promptTokens?: number; completionTokens?: number } = {};
    try {
      // The activity line's clock for this request (util/streamActivity.ts)
      dispatch(
        noteStreamSent({
          sentAt: start,
          // A tool call written as text streams line by line whatever the
          // provider does with native calls
          toolCallsArriveWhole:
            !systemToolsFramework && toolCallsArriveWhole(selectedChatModel),
          silenceLimitMs: stallLimitMs({
            sawChunk: true,
            local: modelUsesLocalPrefixCache(selectedChatModel),
          }),
        }),
      );
      let gen = extra.ideMessenger.llmStreamChat(
        {
          completionOptions,
          title: selectedChatModel.title,
          messages: compiledChatMessages,
          sessionId: state.session.id,
          legacySlashCommandData,
          messageOptions: { precompiled: true },
        },
        streamAborter.signal,
      );
      if (systemToolsFramework && activeTools.length > 0) {
        gen = interceptSystemToolCalls(
          gen,
          streamAborter,
          systemToolsFramework,
          activeTools,
        );
      }

      // The last token counts the API sent, for the chatInteraction record
      let checkpointAt = Date.now();
      let checkpointChars = 0;
      /**
       * The cache checks and the session's ledger for the request's usage.
       * `readTokens` is the server's cached count: from the usage, or for a
       * local Strata server that left it out, from its /metrics (K4).
       */
      const recordUsage = (
        usage: Usage,
        key: PromptCacheKey,
        usageProvider: string,
        usageModel: string,
        readTokens: number,
      ) => {
        const total = totalInputTokens(usageProvider, usageModel, usage);
        if (total > 0) {
          let missCauses: string[] | undefined;
          if (cachingWasOn) {
            const request = {
              before: cacheStateBefore,
              key,
              requestAt: localCache
                ? start
                : (cacheResolution.nextState.lastRequestAt ?? start),
              ...(localCache && {
                lifetimeMs: localCacheWarmMs(selectedChatModel),
              }),
              readTokens: readTokens,
              totalInputTokens: total,
            };
            const miss = detectCacheMiss({
              ...request,
              pruned: didPrune,
              aged: didAge,
            });
            if (miss) {
              // Which part of the prompt changed since the previous
              // request, when the app knows: named first
              missCauses = divergence
                ? [describePromptDivergence(divergence), ...miss.causes]
                : miss.causes;
              dispatch(
                recordCacheMiss({
                  readTokens: miss.readTokens,
                  expectedTokens: miss.expectedTokens,
                  causes: missCauses,
                  // After a tool result: the agent's own next request
                  ...(depth > 0 && { inToolRound: true }),
                }),
              );
            } else {
              // Not a fault, but the cache was not read either: a model
              // switch or a shortened conversation. Recorded so the
              // session summary can count it as an expected rebuild.
              missCauses = expectedRebuildCauses({
                ...request,
                aged: didAge,
              });
            }
          }
          // One in-memory record per request, for the session's own
          // statistics. Counts and timings only.
          dispatch(
            recordCacheRequest(
              buildLedgerEntry({
                at: start,
                mode: state.session.mode,
                provider: usageProvider,
                model: usageModel,
                cachingOn: !!cachingWasOn,
                ttl: cacheResolution.nextState.lastTtl,
                oneHour: modelSupportsOneHourCache(selectedChatModel),
                usage: usage,
                pruned: didPrune,
                missCauses,
                historyItems,
              }),
            ),
          );
          dispatch(setPromptCacheInputTokens(total));
          dispatch(setPromptCacheKey(key));
          if (localCache) {
            dispatch(setPromptCacheRequestAt(start));
            // Only a read of some size says much about the speed
            const speed = usage.promptTokensPerSecond;
            const read = total - readTokens;
            if (speed && read >= 1000) dispatch(setPromptReadSpeed(speed));
          }
        }
        if (divergence && localCache && total > 0) {
          // Positions and sizes only, never text
          console.debug(
            promptDivergenceLogLine(divergence, {
              readTokens,
              promptTokens: total,
            }),
          );
        }
      };
      // A local server's usage without a cached count waits for the end of
      // the stream, where core may add Strata's own record (serverCache)
      let deferredUsage:
        | {
            usage: Usage;
            key: PromptCacheKey;
            provider: string;
            model: string;
          }
        | undefined;

      // The model may not stay silent without limit: a stream that is open
      // and sends nothing ends the turn after a while (util/streamDeadline.ts)
      // instead of showing "Generating…" until the connection times out hours
      // later. The first read has the longer limit; once a chunk has arrived,
      // silence is measured between chunks.
      const localServer = modelUsesLocalPrefixCache(selectedChatModel);
      let sawChunk = false;
      const readNext = () =>
        nextWithDeadline(
          () => gen.next(),
          stallLimitMs({ sawChunk, local: localServer }),
          sawChunk,
          () => streamAborter.abort(),
        );
      let next = await readNext();
      sawChunk = true;
      while (!next.done) {
        // A request that was replaced (Stop, a retry, a new turn) stops here
        // even when a newer one has set isStreaming again: its chunks would
        // otherwise land in the newer turn's history, attached to its calls
        if (!getState().session.isStreaming || streamAborter.signal.aborted) {
          noteAgentCut(
            streamAborter.signal.aborted
              ? "The reply was cut off before it finished."
              : "The reply ended early because streaming was already off.",
          );
          dispatch(abortStream());
          break;
        }

        // A local server's prompt-reading updates go to the toolbar, not the
        // conversation; the first part of the reply clears them
        const { progress, hold, retry, reply } = splitPromptProgress(
          next.value,
        );
        if (progress) {
          dispatch(setPromptProgress(progress));
        } else if (getState().session.promptProgress) {
          dispatch(setPromptProgress(undefined));
        }
        // A reply held for tool call recovery shows a line while it is held;
        // the hold ending, or any of the reply arriving, clears it
        if (hold === "start") dispatch(setRecoveryHold(true));
        else if (
          (hold === "end" || reply.length > 0) &&
          getState().session.recoveryHold
        ) {
          dispatch(setRecoveryHold(false));
        }
        // Core waits before trying a failed request again: the line counts
        // down to the next try. The try starting to stream ("end"), or
        // anything of it arriving, returns the line to its phase.
        if (retry && retry !== "end") dispatch(setRetryNotice(retry));
        else if (
          (retry === "end" || progress || hold || reply.length > 0) &&
          getState().session.retryNotice
        ) {
          dispatch(setRetryNotice(undefined));
        }
        if (reply.length > 0) {
          for (const part of reply) {
            if (part.role === "thinking") evidenceRecorder.noteThinking();
            else if (part.role === "assistant" && part.toolCalls) {
              for (const delta of part.toolCalls) {
                evidenceRecorder.noteDelta(delta);
              }
            }
          }
          dispatch(streamUpdate(reply));
          // The partial answer, saved every few seconds or KB (STOR6)
          checkpointChars += JSON.stringify(reply).length;
          if (
            checkpointChars >= CHECKPOINT_EVERY_CHARS ||
            Date.now() - checkpointAt >= CHECKPOINT_EVERY_MS
          ) {
            checkpointChars = 0;
            checkpointAt = Date.now();
            void checkpointSession(getState, extra.ideMessenger);
          }
        }

        // The final chunk carries the API's token counts. Remember the input
        // size so the cache button can say what throwing the cache away costs,
        // and check that a cache that should have been warm was read.
        for (const message of next.value) {
          // Without token counts the account comes on the message itself
          const response =
            message.role === "assistant"
              ? (message.usage?.response ?? message.response)
              : undefined;
          if (response?.stopReason) {
            lastStopReason = response.stopReason;
            lastStopDetail = response.stopDetail;
          }
          if (message.role === "assistant" && message.usage) {
            lastUsage = message.usage;
            const key =
              message.route && message.route !== routeExpected
                ? cacheKeyFor(message.route)
                : cacheKey;
            if (message.route) {
              dispatch(
                setAnsweredRoute({
                  model: selectedChatModel.title,
                  route: message.route,
                }),
              );
            }
            // A model with routes: the account that answered, priced as
            // that account's provider and model id
            const usageProvider =
              message.routeProvider ?? selectedChatModel.provider;
            const usageModel = message.routeModel ?? selectedChatModel.model;
            const cached = message.usage.promptTokensDetails?.cachedTokens;
            if (localCache && cached === undefined) {
              deferredUsage = {
                usage: message.usage,
                key,
                provider: usageProvider,
                model: usageModel,
              };
            } else {
              recordUsage(
                message.usage,
                key,
                usageProvider,
                usageModel,
                cached ?? 0,
              );
            }
            dispatch(
              addRequestUsageToSession({
                provider: usageProvider,
                model: usageModel,
                usage: message.usage,
              }),
            );
          }
        }
        next = await readNext();
      }
      dispatch(noteStreamEnded());
      if (getState().session.promptProgress) {
        dispatch(setPromptProgress(undefined));
      }
      if (getState().session.recoveryHold) dispatch(setRecoveryHold(false));
      if (getState().session.retryNotice) dispatch(setRetryNotice(undefined));

      if (next.done) {
        void checkToolDialectLeak(getState(), dispatch, extra.ideMessenger);
      }
      if (deferredUsage) {
        const serverCache = next.done ? next.value?.serverCache : undefined;
        recordUsage(
          // The ledger counts what the server reused, as for a usage with it
          serverCache
            ? {
                ...deferredUsage.usage,
                promptTokensDetails: {
                  ...deferredUsage.usage.promptTokensDetails,
                  cachedTokens: serverCache.reused,
                },
              }
            : deferredUsage.usage,
          deferredUsage.key,
          deferredUsage.provider,
          deferredUsage.model,
          serverCache?.reused ?? 0,
        );
      }

      // Attach prompt log and end thinking for reasoning models
      if (next.done && next.value) {
        dispatch(addPromptCompletionPair([next.value]));

        try {
          extra.ideMessenger.post("devdata/log", {
            name: "chatInteraction",
            data: {
              prompt: next.value.prompt,
              completion: next.value.completion,
              modelProvider: selectedChatModel.underlyingProviderName,
              modelName: selectedChatModel.title,
              modelTitle: selectedChatModel.title,
              sessionId: state.session.id,
              // Core keeps sizes, these counts and a hash locally, not the
              // texts (STOR4); the debug prompt log, when on, keeps the texts
              ...(lastUsage.promptTokens !== undefined && {
                promptTokens: lastUsage.promptTokens,
              }),
              ...(lastUsage.completionTokens !== undefined && {
                completionTokens: lastUsage.completionTokens,
              }),
              ...(!!activeTools.length && {
                tools: activeTools.map((tool) => tool.function.name),
              }),
              ...(appliedRules.length > 0 && {
                rules: appliedRules.map((rule) => ({
                  id: getRuleId(rule),
                  slug: rule.slug,
                })),
              }),
            },
          });
        } catch (e) {
          console.error("Failed to send dev data interaction log", e);
        }
      }
    } catch (e) {
      dispatch(noteStreamEnded());
      const toolCallsToCancel = selectCurrentToolCalls(getState());
      if (
        toolCallsToCancel.length > 0 &&
        e instanceof Error &&
        e.message.toLowerCase().includes("premature close")
      ) {
        const before = toolStepsOf(
          getState().session.history,
          new Set(toolCallsToCancel.map((tc) => tc.toolCallId)),
        );
        for (const tc of toolCallsToCancel) {
          const name = tc.toolCall.function.name;
          // Calls to this tool cut off this way in a row: the second says stop
          const count = failuresInARow(before, name, (result) =>
            result.startsWith(interruptedResultPrefix(name)),
          );
          dispatch(
            errorToolCall({
              toolCallId: tc.toolCallId,
              output: [
                {
                  name: "Tool Call Error",
                  description: "Premature Close",
                  content: interruptedToolCallResult(name, count),
                  icon: "problems",
                },
              ],
            }),
          );
        }
      } else {
        // The text-format parser gave up: the shapes it was given go in the
        // record before the error reaches the person
        if (isTextFormatParseError(e)) {
          const calls = selectCurrentToolCalls(getState());
          recordToolCallEvidence(dispatch, {
            before: snapshotCalls(calls),
            after: calls,
            recorder: evidenceRecorder,
            meta: evidenceMeta(),
            parseError: e,
          });
        }
        throw e;
      }
    } finally {
      slot.release();
    }

    // Tool call sequence:
    // 1. Mark generating tool calls as generated
    const state1 = getState();
    if (streamAborter.signal.aborted || !state1.session.isStreaming) {
      noteAgentCut(
        streamAborter.signal.aborted
          ? "The reply was cut off before its tool calls ran."
          : "Streaming was already off before the tool calls ran.",
      );
      return;
    }
    // A call with no name and no arguments is a stray delta: it goes before
    // anything answers or counts it, and a reply left with no call is a
    // reply with no tool call
    const callsAsMerged = snapshotCalls(selectCurrentToolCalls(state1));
    if (
      selectCurrentToolCalls(state1).some(
        (tc) =>
          tc.status === "generating" &&
          isPhantomToolCall(
            tc.toolCall.function.name,
            tc.toolCall.function.arguments,
          ),
      )
    ) {
      dispatch(dropPhantomToolCalls());
    }
    const originalToolCalls = selectCurrentToolCalls(getState());
    const generatingCalls = originalToolCalls.filter(
      (tc) => tc.status === "generating",
    );
    for (const { toolCallId } of generatingCalls) {
      dispatch(
        setToolGenerated({
          toolCallId,
          tools: state1.config.config.tools,
        }),
      );
    }

    // Broken argument text is repaired, and recorded, before anything reads it
    for (const call of selectPendingToolCalls(getState())) {
      const { recoveries } = arrivalRepair(call);
      if (recoveries.length > 0) {
        dispatch(noteArrivedToolCall({ toolCallId: call.toolCallId }));
      }
    }

    // A call written in the text tool format that could not be read is
    // answered with what to write instead, and not run
    refuseUnreadableTextToolCalls(dispatch, selectPendingToolCalls(getState()));

    // A call cut off at the output limit must not run with partial arguments;
    // the stop reason tells a real cut from arguments that arrived incomplete
    const pendingCalls = selectPendingToolCalls(getState());
    refuseTruncatedToolCalls(
      dispatch,
      pendingCalls,
      budget.maxTokens,
      lastStopReason,
      // The session before this reply, so a run of broken calls is counted
      toolStepsOf(
        getState().session.history,
        new Set(pendingCalls.map((tc) => tc.toolCallId)),
      ),
    );
    // A local server stopped at a limit the person set: say so, once
    noteSymptom(
      outputLimitSymptom({
        model: selectedChatModel.title,
        stopReason: lastStopReason,
        maxTokens: budget.maxTokens,
        askedMaxTokens: budget.asked,
        maxTokensSource: selectedChatModel.maxTokensSource,
        local:
          !!selectedChatModel.apiBase &&
          isLocalApiBase(selectedChatModel.apiBase),
      }),
    );

    // A turn that finishes with no answer and no tool call used to look like
    // the prompt did nothing. An output-limit stop names the cap. Any other
    // stop, including one whose only text was reasoning, says so.
    const detail = emptyStopDetail({
      history: getState().session.history,
      stopReason: lastStopReason,
      stopDetail: lastStopDetail,
      maxTokens: budget.maxTokens,
      askedMaxTokens: budget.asked,
      contextLength: selectedChatModel.contextLength,
    });
    if (detail) {
      if (stopWasOutputLimit(lastStopReason)) {
        noteContextWindow(detail);
      }
      dispatch(
        setInlineErrorMessage({
          kind: "out-of-context",
          detail,
          // Asking again can help unless a limit or a filter stopped it
          retry: stopAllowsEmptyRetry(lastStopReason),
        }),
      );
    }

    // A name no tool answers to: the other surface's name for a tool on
    // offer runs as that tool, any other gets the list of tools
    resolveUnknownToolCalls(dispatch, selectPendingToolCalls(getState()), {
      offered: activeTools,
      known: [...state1.config.config.tools, ...toolList.tools],
    });

    // What arrived, if it was malformed: one record, shapes only
    recordToolCallEvidence(dispatch, {
      before: callsAsMerged,
      after: selectCurrentToolCalls(getState()),
      recorder: evidenceRecorder,
      meta: evidenceMeta(),
    });

    // A call to a tool the mode's role may not use is refused, offered or not
    refuseRoleCalls(dispatch, selectPendingToolCalls(getState()), {
      mode: state1.session.mode,
      tools: state1.config.config.tools,
      planMcpTools: state1.ui.policyExtras.planMcpTools,
      trustedMcpServers: state1.ui.policyExtras.trustedMcpServers,
      backgroundMcpTools: state1.ui.policyExtras.backgroundMcpTools,
      approvalWaived: !builtinIsOn(
        state1.ui.policyExtras.builtin,
        "approve-mcp-tools",
      ),
    });

    // From here to the first tool starting, each step is named on the
    // activity line and timed; a slow check is recorded (toolCheck.ts)
    const checkClock = new ToolCheckClock(
      (step) => dispatch(noteToolCheckStep(step)),
      extra.ideMessenger,
    );
    const checkedTools = () =>
      originalToolCalls.map((tc) => tc.toolCall.function.name);
    const endCheck = (outcome: string) =>
      checkClock.finish(outcome, checkedTools());
    try {
      // A tool turned off while the cache was warm is still offered; a call to
      // it is refused, and says why (C88)
      await refuseWithheldCalls(
        dispatch,
        extra.ideMessenger,
        selectPendingToolCalls(getState()),
        withheldTools(toolList, state1.config.config.tools),
        {
          sessionId: state1.session.id,
          agent: mainAuditAgent(state1.session.id, state1.session.mode),
        },
        (step) => checkClock.step(step),
      );

      // 2. Pre-process args to catch invalid args before checking policies
      const state2 = getState();
      if (streamAborter.signal.aborted || !state2.session.isStreaming) {
        noteAgentCut(
          "The reply was cut off while its tool calls were being checked.",
        );
        endCheck("cut off");
        return;
      }
      const generatedCalls2 = selectPendingToolCalls(state2);
      await preprocessToolCalls(
        dispatch,
        extra.ideMessenger,
        generatedCalls2,
        allowOutsideWorkspaceOf(state2),
        // The session before this reply: an edit identical to the one that
        // just failed is answered as a repeat (core/edit/editRepeat.ts)
        toolStepsOf(
          state2.session.history,
          new Set(selectCurrentToolCalls(state2).map((tc) => tc.toolCallId)),
        ),
        (step) => checkClock.step(step),
      );

      // 3. Security check: evaluate updated policies based on args
      const state3 = getState();
      if (streamAborter.signal.aborted || !state3.session.isStreaming) {
        noteAgentCut(
          "The reply was cut off while its tool calls were being checked.",
        );
        endCheck("cut off");
        return;
      }
      const generatedCalls3 = selectPendingToolCalls(state3);
      const toolPolicies = state3.ui.toolSettings;
      const evaluated = await evaluateToolPolicies(
        dispatch,
        extra.ideMessenger,
        activeTools,
        generatedCalls3,
        toolPolicies,
        selectAutoApproval(state3).active
          ? {
              sessionId: state3.session.id,
              history: buildReviewHistory(state3.session.history),
              onceGrants: state3.blockedCalls.grants,
              agent: mainAuditAgent(state3.session.id, state3.session.mode),
            }
          : undefined,
        selectApprovalSettings(state3),
        state3.session.mode,
        state3.session.id,
        mainAuditAgent(state3.session.id, state3.session.mode),
        buildReviewHistory(state3.session.history),
        (step) => checkClock.step(step),
      );
      // Loop mode: a run past its turn limit that keeps calling tools ends here
      if (endRunAtTurnLimit(dispatch, getState)) {
        endCheck("the Loop run reached its turn limit");
        await dispatch(cancelStream({ loop: "keep" }));
        return;
      }
      // Loop mode holds calls that would ask instead of waiting (loopHolds.ts)
      const policies = applyLoopHolds(dispatch, getState, evaluated);
      // A hold can end the run (a call repeated after it was refused, or one
      // that would ask when no more questions can be held)
      if (getState().session.loop?.current?.report) {
        endCheck("a Loop hold ended the run");
        await dispatch(cancelStream({ loop: "keep" }));
        return;
      }
      // A heads-up window holds an allowed call for a countdown (headsUp.ts): it
      // waits like an ask, in the same toolbar, and runs when the window ends
      const heldForHeadsUp = holdForHeadsUp(
        getState(),
        dispatch,
        policies.filter(({ policy }) => policy === "allowedWithoutPermission"),
      );
      const autoApprovedPolicies = policies.filter(
        ({ policy, toolCallState }) =>
          policy === "allowedWithoutPermission" &&
          !heldForHeadsUp.has(toolCallState.toolCallId),
      );
      const needsApprovalPolicies = policies.filter(
        ({ policy }) => policy === "allowedWithPermission",
      );
      endCheck(
        needsApprovalPolicies.length > 0 || heldForHeadsUp.size > 0
          ? `${autoApprovedPolicies.length} run, ${needsApprovalPolicies.length + heldForHeadsUp.size} wait for the person`
          : `${autoApprovedPolicies.length} run`,
      );

      // 4. Execute remaining tool calls
      if (originalToolCalls.length === 0) {
        // The model answered a tool result with nothing: ask once more, the way
        // typing "resume" did, before the turn is shown as ended
        if (
          shouldRetryEmptyTurn({
            history: getState().session.history,
            stopReason: lastStopReason,
            alreadyRetried: emptyRetry,
          })
        ) {
          console.debug(
            `The model returned no reply after a tool result (stop reason: ${lastStopReason ?? "not given"}); asking again once`,
          );
          dispatch(dropTrailingEmptyAssistant());
          dispatch(setInlineErrorMessage(undefined));
          // Pause: the retry is a new request, so it waits for Resume
          if (await holdAtBoundary({ dispatch, getState, extra }, "request")) {
            return;
          }
          unwrapResult(
            await dispatch(
              streamNormalInput({ depth: depth + 1, emptyRetry: true }),
            ),
          );
          return;
        }
        // A tool call written as text did nothing: tell the model once, then
        // let it answer in the same turn (H13)
        if (
          await nudgeLeakedToolCall({
            state: getState(),
            toolNames: activeTools.map((t) => t.function.name),
            dispatch,
            getState,
            ideMessenger: extra.ideMessenger,
          })
        ) {
          // Pause: the nudge is in the history; the request that answers it
          // waits
          if (await holdAtBoundary({ dispatch, getState, extra }, "request")) {
            return;
          }
          unwrapResult(await dispatch(streamNormalInput({ depth: depth + 1 })));
          return;
        }
        markUnrunTextToolCall({
          state: getState(),
          toolNames: activeTools.map((t) => t.function.name),
          dispatch,
        });
        noteTurnEnded({
          history: getState().session.history,
          stopReason: lastStopReason,
          promptTokens: lastUsage.promptTokens,
          completionTokens: lastUsage.completionTokens,
          why: "no-tool-call",
        });
        dispatch(setInactive());
        // A reply without tool calls ends the agent's turn: messages queued
        // while it worked can go now (waiting for approval is not an end)
        dispatch(requestQueuedMessagesSend());
      } else if (needsApprovalPolicies.length > 0 || heldForHeadsUp.size > 0) {
        // What needs no approval runs now; only the rest waits for the person
        if (autoApprovedPolicies.length > 0) {
          const state4 = getState();
          if (streamAborter.signal.aborted || !state4.session.isStreaming) {
            noteAgentCut("The reply was cut off before an approved tool ran.");
            return;
          }
          await Promise.all(
            autoApprovedPolicies.map(async ({ toolCallState }) => {
              unwrapResult(
                await dispatch(
                  callToolById({
                    toolCallId: toolCallState.toolCallId,
                    isAutoApproved: true,
                    depth: depth + 1,
                  }),
                ),
              );
            }),
          );
        }

        noteTurnEnded({
          history: getState().session.history,
          stopReason: lastStopReason,
          promptTokens: lastUsage.promptTokens,
          completionTokens: lastUsage.completionTokens,
          why: "approval",
        });
        dispatch(setInactive());
      } else {
        // auto stream cases increase thunk depth by 1 for debugging
        const state4 = getState();
        const generatedCalls4 = selectPendingToolCalls(state4);
        if (streamAborter.signal.aborted || !state4.session.isStreaming) {
          noteAgentCut("The reply was cut off before its tool calls ran.");
          return;
        }
        if (generatedCalls4.length > 0) {
          await Promise.all(
            generatedCalls4.map(async ({ toolCallId }) => {
              unwrapResult(
                await dispatch(
                  callToolById({
                    toolCallId,
                    isAutoApproved: true,
                    depth: depth + 1,
                  }),
                ),
              );
            }),
          );
        } else {
          for (const { toolCallId } of originalToolCalls) {
            unwrapResult(
              await dispatch(
                streamResponseAfterToolCall({
                  toolCallId,
                  depth: depth + 1,
                }),
              ),
            );
          }
        }
      }
    } finally {
      // An exception on the way: the check still ends (and clears its step)
      endCheck("ended by an error");
    }
  },
);
