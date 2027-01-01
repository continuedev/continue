import type { LLMFullCompletionOptions, ModelDescription, Tool } from "core";
import type { ChatMessage, RuleMetadata } from "core";
import { isLocalModel, modelSupportsReasoning } from "core/llm/autodetect";
import { modelSupportsNativeTools } from "core/llm/toolSupport";
import {
  promptChoiceFor,
  tailFor,
  withTurnTail,
} from "core/llm/prompts/usePrompts";
import { rulesEnabledForUse } from "core/llm/rules/rulesByMode";
import { applyToolOverrides } from "core/tools/applyToolOverrides";
import { addSystemMessageToolsToSystemMessage } from "core/tools/systemMessageTools/buildToolsSystemMessage";
import { SystemMessageToolCodeblocksFramework } from "core/tools/systemMessageTools/toolCodeblocks";
import { BuiltInToolNames } from "core/tools/builtIn";
import {
  outputFilterShellOf,
  withTerminalToolSentence,
} from "core/tools/definitions/terminalToolText";
import {
  placeEnvironment,
  withLeadingText,
  withTrailingText,
} from "core/util/environmentMessages";
import { loopRunPlanBlock, withLoopPlanBlock } from "core/util/loopMode";
import { resultIdsByCallId, stampResultIds } from "core/util/historyIndex";
import { renderChatMessage } from "core/util/messageContent";
import { expandOrphanedReadNotes } from "core/tools/readDedupWindow";
import { taskPlanTailMessage } from "core/util/taskPlan";
import {
  getModeReasoningEffort,
  reasoningOptionsForEffort,
} from "../../util/modeModels";
import {
  functionFingerprint,
  sameToolList,
  thinkingCutAfterCompaction,
  thinkingCutAfterToolChange,
} from "core/tools/toolListHold";
import {
  heldToolList,
  toolListKey,
  type ToolListHoldStatus,
} from "../../util/toolListHold";
import { applyToolSearch } from "./applyToolSearch";
import { selectModelUse } from "../selectors/selectModelUse";
import { selectSelectedChatModel } from "../slices/configSlice";
import type { RootState } from "../store";
import { constructMessages, summaryIndexOf } from "./constructMessages";
import { restoreEnvironmentCheckpoint } from "./environmentCheckpoint";
import { environmentInUse } from "./environmentInUse";
import { getBaseSystemMessage } from "./getBaseSystemMessage";

const NOTICE_SEPARATOR = "\n\n";

/** The plan block of the running item's run, kept between its requests. */
const runPlanMemo: { key?: string; block?: string } = {};

/**
 * Builds completion options with reasoning configuration based on session state and model capabilities.
 *
 * @param baseOptions - Base completion options to extend
 * @param hasReasoningEnabled - Whether reasoning is enabled in the session
 * @param model - The selected model with provider and completion options
 * @returns Completion options with reasoning configuration
 */
export function buildReasoningCompletionOptions(
  baseOptions: LLMFullCompletionOptions,
  hasReasoningEnabled: boolean | undefined,
  model: ModelDescription,
): LLMFullCompletionOptions {
  if (hasReasoningEnabled === undefined) {
    return baseOptions;
  }
  // A local model the rules do not know to think: "off" here is no one's
  // choice (the Thinking menu's Off is a mode effort, sent on its own). Saying
  // nothing leaves the server's own default: telling it off sent
  // `enable_thinking: false`, and a thinking model it did not recognise never
  // showed any thinking (issue #1072). Ollama with no address set counts.
  if (
    !hasReasoningEnabled &&
    !modelSupportsReasoning(model) &&
    isLocalModel(model)
  ) {
    return baseOptions;
  }

  const reasoningOptions: LLMFullCompletionOptions = {
    ...baseOptions,
    reasoning: !!hasReasoningEnabled,
  };

  // Add reasoning budget tokens if reasoning is enabled and provider supports it
  if (hasReasoningEnabled && model.underlyingProviderName !== "ollama") {
    // Ollama doesn't support limiting reasoning tokens at this point
    reasoningOptions.reasoningBudgetTokens =
      model.completionOptions?.reasoningBudgetTokens ?? 2048;
  }

  return reasoningOptions;
}

export interface ChatRequest {
  model: ModelDescription;
  activeTools: Tool[];
  /** Tools, reasoning and nothing else: the caller adds the cache options. */
  completionOptions: LLMFullCompletionOptions;
  /** The final system message first, then the conversation. */
  messages: ChatMessage[];
  /**
   * The session's task list as a message to send after `messages`, when the
   * task list tool is offered. Kept apart so that the cache-miss key and the
   * compaction request see only the conversation: the list changes at the
   * tail of every request and must not count as an edit to it.
   */
  taskListMessage: ChatMessage | undefined;
  appliedRules: RuleMetadata[];
  appliedRuleIndex: number;
  /** Set when the model takes tools as text in the system message. */
  systemToolsFramework: SystemMessageToolCodeblocksFramework | undefined;
  /**
   * The tool list before model overrides and tool search, with its context
   * key: what the request records as sent (setSentToolList). `held` is true
   * when a change to the list is waiting for the prompt cache to go cold;
   * `pending.removed` are then withheld tools, refused if called (C88).
   */
  toolList: ToolListHoldStatus & { key: string };
  /**
   * On a model whose preserved thinking breaks when `tools[]` changes, the
   * history index before which reasoning is not sent: set by the request
   * that changes the list, kept for the later ones (thinkingCutAt).
   */
  thinkingCut: number | undefined;
  /** How many user messages the request's history has (for the date notice). */
  userTurns: number;
}

/**
 * Everything about a chat request that comes from the session and config: the
 * tools, the reasoning options, the system message (base message, matched
 * rules, any summary) and the messages. Pure: it dispatches nothing. Used for
 * the chat request and for the compaction request that has to start with the
 * same bytes, so the two cannot drift apart.
 *
 * `history` defaults to the whole session; a shorter one builds the request as
 * it would have been after that many items.
 *
 * Loop mode runs each item and re-plan in a fresh context (LoopState
 * freshContext): the request carries only the turns since that run started,
 * while the chat still shows everything.
 */
/**
 * Where the history a request is built from starts: a Loop run with a fresh
 * context (the default) starts at its prompt, anything else at the start.
 * Shared with the read dedup (callToolById), so a note only ever points at
 * a copy the next request sends.
 */
export function requestContextStart(
  state: RootState,
  history: RootState["session"]["history"] = state.session.history,
): number {
  const loop = state.session.loop;
  const start =
    history === state.session.history &&
    loop?.current &&
    loop.freshContext !== false
      ? Math.min(loop.current.historyIndex, history.length)
      : 0;
  // The summary item must stay in the slice constructMessages reads, or the
  // request is built from the unsummarised tail.
  for (let i = history.length - 1; i >= 0; i--) {
    if (history[i].conversationSummary) return Math.min(start, i);
  }
  return start;
}

export function buildChatRequest(
  state: RootState,
  history = state.session.history,
  /** For the prompt cache's age: whether a tool change still waits (C80) */
  now: number = Date.now(),
): ChatRequest {
  const model = selectSelectedChatModel(state);
  if (!model) {
    throw new Error("No chat model selected");
  }

  // The tools the settings give, or while the prompt cache is warm the list
  // the last request offered (core/tools/toolListHold.ts), then the
  // model-level overrides (disabled, description, etc.)
  const toolList = { ...heldToolList(state, now), key: toolListKey(state) };
  let activeTools = toolList.tools;
  // The session's environment texts, rendered once by core and frozen with
  // the session (core/util/environmentSession.ts); absent until core answers.
  // The terminal tool names the shell the session's executor runs; the sent
  // list above is recorded without it, as it is without the overrides.
  const environment = environmentInUse(state.session);
  const environmentStrings = environment?.strings;
  if (environmentStrings?.toolSentence) {
    activeTools = withTerminalToolSentence(
      activeTools,
      environmentStrings.toolSentence,
      outputFilterShellOf(environment?.snapshot?.shell?.shell?.kind),
    );
  }
  // A changed tool list invalidates the reasoning minted under the old one on
  // models with preserved thinking's prefix check, and sending it back is a
  // 400 (plans/research/mid-session-tool-changes.md 6.5): from this request
  // on, the reasoning before the change is left out
  const sent = state.session.sentToolList;
  const thinkingCut = thinkingCutAfterToolChange({
    modelId: model.model,
    listChanged:
      !!sent &&
      sent.key === toolList.key &&
      !sameToolList(sent.tools, toolList.tools, functionFingerprint),
    historyLength: history.length,
    previous: state.session.thinkingCutAt,
  });
  if (model.toolOverrides?.length) {
    const { tools: overriddenTools, errors } = applyToolOverrides(
      activeTools,
      model.toolOverrides,
    );
    activeTools = overriddenTools;
    for (const error of errors) {
      if (!error.fatal) {
        console.warn(`Tool override warning: ${error.message}`);
      }
    }
  }

  // experimental.toolSearch: "auto" defers MCP tools above a token budget
  activeTools = applyToolSearch(activeTools, {
    setting: state.config.config.experimental?.toolSearch,
    mode: state.session.mode,
    family: model.model,
    history,
  });

  // Use the centralized selector to determine if system message tools should be used
  const useNativeTools = state.config.config.experimental
    ?.onlyUseSystemMessageTools
    ? false
    : modelSupportsNativeTools(model);
  const systemToolsFramework = !useNativeTools
    ? new SystemMessageToolCodeblocksFramework()
    : undefined;

  // Construct completion options
  let completionOptions: LLMFullCompletionOptions = {};
  if (useNativeTools && activeTools.length > 0) {
    completionOptions = {
      tools: activeTools,
    };
  }

  // An explicit reasoning toggle wins; otherwise use the configured reasoning
  // effort for what this request is (`modeModels.<use>.reasoningEffort`: the
  // mode, or a Loop item or re-plan).
  const use = selectModelUse(state);
  const modeReasoning =
    state.session.hasReasoningEnabled === undefined && use
      ? reasoningOptionsForEffort(
          getModeReasoningEffort(state.config.config, use),
        )
      : undefined;
  completionOptions = modeReasoning
    ? { ...completionOptions, ...modeReasoning }
    : buildReasoningCompletionOptions(
        completionOptions,
        state.session.hasReasoningEnabled,
        model,
      );

  // Construct messages (excluding system message). The use's prompt choice
  // (`modeModels.<use>.prompt`) picks the turn text: a Loop item may run on
  // the short text while Agent mode keeps the full one.
  // The system line (the platform and where the session facts are) goes
  // last, the same bytes in chat, agent and plan, and in every folder.
  const modeSystemMessage = getBaseSystemMessage(
    state.session.mode,
    model,
    activeTools,
    use ? promptChoiceFor(state.config.config.modeModels, use) : undefined,
  );
  const baseSystemMessage = environmentStrings?.systemLine
    ? `${modeSystemMessage}\n\n${environmentStrings.systemLine}`
    : modeSystemMessage;

  const systemMessage = systemToolsFramework
    ? addSystemMessageToolsToSystemMessage(
        systemToolsFramework,
        baseSystemMessage,
        activeTools,
      )
    : baseSystemMessage;

  const loop = state.session.loop;
  const contextStart = requestContextStart(state, history);

  // Loop mode: an item's run gets the plan block (its slots, the notes and
  // the person's standing instructions) after its prompt, fixed for the run,
  // while the task list tool is hidden from it. Every request of the run then
  // only extends the one before it, so a prompt cache keeps matching
  // (core's loopRunPlanBlock).
  const loopBlock =
    history === state.session.history &&
    loop?.current?.kind === "item" &&
    state.session.taskPlan
      ? loopRunPlanBlock(runPlanMemo, { loop, plan: state.session.taskPlan })
      : "";
  const promptIndex = loopBlock ? loop?.current?.historyIndex : undefined;

  const withoutMessageIds = history.slice(contextStart).map((item, i) => {
    const { id, ...messageWithoutId } = item.message as typeof item.message & {
      id?: string;
    };
    if (i + contextStart === promptIndex) {
      return {
        ...item,
        message: {
          ...messageWithoutId,
          content: withLoopPlanBlock(messageWithoutId.content, loopBlock),
        } as typeof messageWithoutId,
      };
    }
    return { ...item, message: messageWithoutId };
  });

  // The use's tail (`modeModels.<use>.tail`): a one-line reminder at the end
  // of every user message of the request, after the Loop plan block on the
  // item prompt. On every user message, not the newest only, so that each
  // request is an extension of the one before: the system message is the
  // same bytes with or without it, and a message's bytes never change once
  // sent (core/llm/prompts/usePrompts.ts). A per-use line in the system
  // message would break the whole conversation's cache instead. It goes on
  // the history's user messages before constructMessages, so the user-role
  // messages that carry tool output for a model without native tools get
  // none: the line is for the person's messages.
  const tail = use
    ? tailFor(state.config.config.modeModels, use, model.model)
    : undefined;
  // After a compaction that kept later turns, their reasoning was minted with
  // the summarised turns in front of it: on a model with the prefix check it
  // is not sent again either (core/tools/toolListHold.ts)
  const summaryAt = summaryIndexOf(history);
  const compactionCut = thinkingCutAfterCompaction({
    modelId: model.model,
    summaryIndex: summaryAt,
    historyLengthAtCompaction:
      summaryAt >= 0
        ? history[summaryAt].conversationSummaryHistoryLength
        : undefined,
  });
  const reasoningCut =
    thinkingCut === undefined
      ? compactionCut
      : Math.max(thinkingCut, compactionCut ?? 0);
  // Each sent item's index in the history, for the applied rules below. The
  // item that carries the summary always stays: without it the whole
  // history would be sent.
  const sentIndex = withoutMessageIds
    .map((_, i) => i + contextStart)
    .filter(
      (at) =>
        reasoningCut === undefined ||
        history[at].message.role !== "thinking" ||
        at >= reasoningCut ||
        at === summaryAt,
    );
  const sentItems =
    sentIndex.length === withoutMessageIds.length
      ? withoutMessageIds
      : sentIndex.map((at) => withoutMessageIds[at - contextStart]);
  // The first-message block goes before the first user message's text, the
  // frozen bytes of the session's start, so every request extends the last.
  // A date notice (ENV32) rides at the end of the user message it was first
  // added to, so it never moves and earlier bytes never change.
  const notices = environment?.notices ?? [];
  const withEnvironment =
    environmentStrings?.firstMessageBlock || notices.length
      ? placeEnvironment(
          sentItems,
          (item) => item.message.role === "user",
          (item, add) => ({
            ...item,
            message: {
              ...item.message,
              content: withTrailingText(
                withLeadingText(item.message.content, add.first ?? ""),
                add.notices.join(NOTICE_SEPARATOR),
              ),
            } as typeof item.message,
          }),
          environmentStrings?.firstMessageBlock,
          notices,
          // An old turn removed with Choose what to keep is not sent: the
          // block and the notices it carried go on the first turn that is
          (item) => !!item.removedByUser?.turn,
        )
      : sentItems;
  const userTurns = sentItems.filter(
    (item) => item.message.role === "user",
  ).length;

  const withTail = tail
    ? withEnvironment.map((item) =>
        item.message.role === "user"
          ? { ...item, message: withTurnTail([item.message], tail)[0] }
          : item,
      )
    : withEnvironment;

  const {
    messages: constructed,
    appliedRules,
    appliedRuleIndex: runRuleIndex,
  } = constructMessages(
    // A read note whose copy this request does not hold goes as the full
    // text it carries (core/tools/readDedupWindow.ts)
    expandOrphanedReadNotes(withTail) as any,
    systemMessage,
    // The per-use global rules switch (rulesByMode): off for this use means
    // no rules are matched at all. A Loop item follows Agent, a re-plan Plan,
    // unless given a switch of its own.
    rulesEnabledForUse(state.config.config.rulesByMode, use)
      ? state.config.config.rules
      : [],
    state.ui.ruleSettings,
    systemToolsFramework,
  );
  // A summary replaces the first message, which carried the environment, and
  // in a Loop run the item prompt with its plan block: they go with it
  const summarisedPrompt =
    promptIndex !== undefined && summaryAt >= promptIndex
      ? withoutMessageIds[promptIndex - contextStart]?.message
      : undefined;
  const messages = restoreEnvironmentCheckpoint(
    constructed,
    sentItems.filter(
      (item, n) => sentIndex[n] <= summaryAt && item.message.role === "user",
    ).length,
    environmentStrings?.firstMessageBlock,
    notices,
    summarisedPrompt ? renderChatMessage(summarisedPrompt) : undefined,
  );

  const appliedRuleIndex =
    runRuleIndex >= 0
      ? (sentIndex[runRuleIndex] ?? runRuleIndex + contextStart)
      : runRuleIndex;

  const taskListMessage: ChatMessage | undefined = loopBlock
    ? undefined
    : activeTools.some((t) => t.function.name === BuiltInToolNames.TaskList)
      ? taskPlanTailMessage(state.session.taskPlan)
      : undefined;

  return {
    model,
    activeTools,
    completionOptions,
    // With history ageing on, each tool result carries its id in the saved
    // session (rN), so a masked result's stub names an id that recall still
    // answers after a compaction or a reload. Metadata is not sent.
    messages:
      state.config.config.historyAgeing && history === state.session.history
        ? stampResultIds(messages, resultIdsByCallId(history))
        : messages,
    taskListMessage,
    appliedRules,
    appliedRuleIndex,
    systemToolsFramework,
    toolList,
    thinkingCut,
    userTurns,
  };
}
