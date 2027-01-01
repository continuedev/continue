import type { ModelConfig } from "@continuedev/config-yaml";
import type {
  ChatHistoryItem,
  ReadDedupNoteMeta,
  ToolStatus,
} from "core/index.js";
import {
  recordResult,
  resultSteer,
} from "core/tools/permissions/repeatGuard.js";
import { builtinSwitchOff } from "core/tools/permissions/secretSwitch.js";
import { nearContextLimit } from "core/tools/readDedup.js";
import { stripImages } from "core/util/messageContent.js";
import { createHistoryItem } from "core/util/messageConversion.js";

import {
  isAutoReviewEnabled,
  liftAtIdgaf,
  levelOfCliCall,
  ownRulesAreOff,
} from "src/permissions/coreRules.js";
import { headlessLegacyAllow } from "src/permissions/headlessPolicy.js";
import { checkToolPermission } from "src/permissions/permissionChecker.js";
import { approvalExtras } from "src/permissions/policyLevels.js";
import { withReadOnlyMcp } from "src/permissions/readOnlyMcp.js";

import { cliAuditSession, cliAuditTrail } from "../audit/cliAudit.js";
import { loopRunEndedAtCap } from "../loop/loopHolds.js";
import { loopItemRunning } from "../loop/loopSession.js";
import {
  SERVICE_NAMES,
  serviceContainer,
  services,
} from "../services/index.js";
import type { ToolPermissionServiceState } from "../services/ToolPermissionService.js";
import {
  convertToolToChatCompletionTool,
  getAllAvailableTools,
  Tool,
  ToolCall,
} from "../tools/index.js";
import { cliReadWindow } from "../tools/readDedup.js";
import { logger } from "../util/logger.js";
import { getModelContextLimit } from "../util/tokenizer.js";

import type { StreamedReasoning } from "./reasoning.js";
import { recordRefusals } from "./refusalCap.js";
import {
  checkRepeatedCall,
  recordInvalidCalls,
  recordRepeatOutcome,
  startRepeatRound,
} from "./repeatGuard.js";
import {
  executeStreamedToolCalls,
  preprocessStreamedToolCalls,
} from "./streamChatResponse.helpers.js";
import { StreamCallbacks } from "./streamChatResponse.types.js";
import { modelIsLocal } from "./streamStall.js";
import {
  auditRecordsOf,
  auditStepsOf,
  stuckNoteForHistory,
} from "./stuckNotes.js";
import { keepRecoveries } from "./toolCallRecoveries.js";

interface HandleToolCallsOptions {
  toolCalls: ToolCall[];
  chatHistory: ChatHistoryItem[];
  content: string;
  callbacks: StreamCallbacks | undefined;
  isHeadless: boolean;
  usage?: any;
  /** The reply's reasoning, kept on its history item. */
  reasoning?: StreamedReasoning;
  /** The turn's signal, passed on to tool runs. */
  abortSignal?: AbortSignal;
  /** The web content store's session, passed on to tool runs. */
  sessionId?: string;
  /** The model the request went to: its window decides when reads stay whole. */
  model?: ModelConfig;
}

/** Records a tool's result on the local history's assistant message. */
function setLocalToolResult(
  chatHistory: ChatHistoryItem[],
  toolCallId: string,
  content: string,
  status: ToolStatus,
  readDedup?: ReadDedupNoteMeta,
): void {
  const owner = chatHistory.findLast(
    (item) =>
      item.message.role === "assistant" &&
      item.toolCallStates?.some((ts) => ts.toolCallId === toolCallId),
  );
  const toolState = owner?.toolCallStates?.find(
    (ts) => ts.toolCallId === toolCallId,
  );
  if (toolState) {
    toolState.status = status;
    toolState.output = [
      {
        content,
        name: `Tool Result`,
        description: "Tool execution result",
        ...(readDedup && { readDedup }),
      },
    ];
  }
}

/**
 * The argument text kept on the stored turn. For a call whose arguments did
 * not parse it is the text the model sent, so the session shows what was
 * received; the request sends `{}` in its place (requestBody.ts).
 */
function storedArguments(tc: ToolCall): string {
  return tc.unparsedArguments ? tc.argumentsStr : JSON.stringify(tc.arguments);
}

/**
 * The repeat guard's first pass: calls identical to the ones before them are
 * answered with a refusal (written as a canceled tool result) and left out
 * of `toRun`; `endTurn` says the repeats have reached the cap.
 */
function refuseRepeatedCalls(
  toolCalls: ToolCall[],
  ctx: {
    callbacks: HandleToolCallsOptions["callbacks"];
    useService: boolean;
    chatHistorySvc: typeof services.chatHistory;
    chatHistory: ChatHistoryItem[];
  },
): { toRun: ToolCall[]; endTurn: boolean } {
  startRepeatRound();
  let endTurn = false;
  const toRun: ToolCall[] = [];
  for (const tc of toolCalls) {
    // Calls whose arguments did not parse all look alike (`{}`) and are
    // answered in preprocessing, which counts them as an invalid round
    if (tc.unparsedArguments) {
      toRun.push(tc);
      continue;
    }
    const verdict = checkRepeatedCall(tc);
    endTurn ||= verdict.endTurn;
    if (!verdict.refusal) {
      toRun.push(tc);
      continue;
    }
    ctx.callbacks?.onToolStart?.(tc.name, tc.arguments, tc.id);
    ctx.callbacks?.onToolResult?.(verdict.refusal, tc.name, "canceled", tc.id);
    if (ctx.useService) {
      ctx.chatHistorySvc.addToolResult(tc.id, verdict.refusal, "canceled");
    } else {
      setLocalToolResult(ctx.chatHistory, tc.id, verdict.refusal, "canceled");
    }
  }
  return { toRun, endTurn };
}

/**
 * A round of calls that fail validation (missing parameters, an unknown
 * tool) counts like a repeat, whatever the arguments: a model whose tool
 * input arrives truncated sends a different broken call every time. The
 * guard's note is appended to each error so the model reads it; returns
 * whether the cap ends the turn.
 */
function noteInvalidRound(
  errorChatEntries: { tool_call_id: string; content: unknown }[],
  toRun: ToolCall[],
): boolean {
  const invalid = recordInvalidCalls(errorChatEntries.length > 0);
  for (const errorEntry of errorChatEntries) {
    const call = toRun.find((tc) => tc.id === errorEntry.tool_call_id);
    if (call) recordRepeatOutcome(call, true, String(errorEntry.content));
    if (invalid.refusal && typeof errorEntry.content === "string") {
      errorEntry.content = `${errorEntry.content}\n\n${invalid.refusal}`;
    }
  }
  return invalid.endTurn;
}

/**
 * How each call went, so a refusal of the next repeat can say whether the
 * earlier identical calls failed or succeeded.
 */
function recordRunOutcomes(
  chatHistoryEntries: { tool_call_id: string; status: string }[],
  toRun: ToolCall[],
): void {
  for (const entry of chatHistoryEntries) {
    const call = toRun.find((tc) => tc.id === entry.tool_call_id);
    if (call) recordRepeatOutcome(call, entry.status !== "done");
  }
}

/**
 * The same call, with the same result, again and again: say so at the end of
 * the result, and tell the model not to send that call again (core's repeat
 * guard, which the editor uses too). The note is in the result the model reads.
 * Off with the "Tell the agent when it repeats a call" switch.
 */
function noteRepeatedResults(
  chatHistoryEntries: {
    tool_call_id: string;
    status: string;
    content?: unknown;
    readDedup?: ReadDedupNoteMeta;
  }[],
  toRun: ToolCall[],
  ctx: {
    useService: boolean;
    chatHistorySvc: typeof services.chatHistory;
    chatHistory: ChatHistoryItem[];
  },
): void {
  if (builtinSwitchOff("steer-repeated-calls")) return;
  for (const entry of chatHistoryEntries) {
    if (entry.status !== "done" && entry.status !== "errored") continue;
    const call = toRun.find((tc) => tc.id === entry.tool_call_id);
    if (!call || typeof entry.content !== "string") continue;
    const note = resultSteer(
      recordResult(
        cliAuditSession(),
        call.name,
        call.arguments,
        entry.content,
        call.id,
      ),
      call.name,
    );
    if (!note) continue;
    const text = `${entry.content}\n\n${note}`;
    const status = entry.status as ToolStatus;
    if (ctx.useService) {
      ctx.chatHistorySvc.addToolResult(
        entry.tool_call_id,
        text,
        status,
        entry.readDedup,
      );
    } else {
      setLocalToolResult(
        ctx.chatHistory,
        entry.tool_call_id,
        text,
        status,
        entry.readDedup,
      );
    }
  }
}

/**
 * L1 of the stuck ladder: when a shared signal has reached `note`, append one
 * line to the newest result of this round. Only that result changes, so the
 * system prompt and the earlier messages stay as they were (cache-safe).
 */
function noteStuckRound(
  chatHistoryEntries: { tool_call_id: string; status: string }[],
  ctx: {
    useService: boolean;
    chatHistorySvc: typeof services.chatHistory;
    chatHistory: ChatHistoryItem[];
  },
): void {
  const last = chatHistoryEntries.findLast(
    (e) => e.status === "done" || e.status === "errored",
  );
  if (!last) return;
  const history = ctx.useService
    ? ctx.chatHistorySvc.getHistory?.()
    : ctx.chatHistory;
  if (!history) return;
  const note = stuckNoteForHistory(
    history,
    () => auditStepsOf(cliAuditTrail().dir, cliAuditSession()),
    () => {
      const trail = cliAuditTrail();
      return trail.enabled ? auditRecordsOf(trail.dir, cliAuditSession()) : [];
    },
  );
  if (!note) return;
  const owner = history.findLast((item) =>
    item.toolCallStates?.some((ts) => ts.toolCallId === last.tool_call_id),
  );
  const state = owner?.toolCallStates?.find(
    (ts) => ts.toolCallId === last.tool_call_id,
  );
  const text = state?.output?.[0]?.content;
  if (typeof text !== "string") return;
  const status = last.status as ToolStatus;
  const meta = state?.output?.[0]?.readDedup;
  if (ctx.useService) {
    ctx.chatHistorySvc.addToolResult(
      last.tool_call_id,
      text + note,
      status,
      meta,
    );
  } else {
    setLocalToolResult(
      ctx.chatHistory,
      last.tool_call_id,
      text + note,
      status,
      meta,
    );
  }
}

/** A reply's reasoning as its history item keeps it (ChatHistoryItem.reasoning). */
function historyReasoning(
  reasoning: StreamedReasoning | undefined,
): ChatHistoryItem["reasoning"] | undefined {
  if (!reasoning) return undefined;
  return {
    active: false,
    text: reasoning.text,
    startAt: reasoning.startAt,
    endAt: reasoning.endAt,
    ...(reasoning.details.length > 0 && { details: reasoning.details }),
  };
}

export async function handleToolCalls(
  options: HandleToolCallsOptions,
): Promise<boolean> {
  const {
    toolCalls,
    chatHistory,
    content,
    callbacks,
    isHeadless,
    usage,
    reasoning,
    abortSignal,
    sessionId,
    model,
  } = options;
  const itemReasoning = historyReasoning(reasoning);
  const chatHistorySvc = services.chatHistory;
  const useService =
    typeof chatHistorySvc?.isReady === "function" && chatHistorySvc.isReady();
  if (toolCalls.length === 0) {
    if (content) {
      if (useService) {
        // Service-driven: write assistant message via service
        chatHistorySvc.addAssistantMessage(
          content,
          undefined,
          usage,
          itemReasoning,
        );
      } else {
        // Fallback only when service is unavailable
        const message: any = {
          role: "assistant",
          content,
        };
        if (usage) {
          message.usage = usage;
        }
        chatHistory.push({
          ...createHistoryItem(message),
          ...(itemReasoning && { reasoning: itemReasoning }),
        });
      }
    }
    return false;
  }

  // Create tool call states for the ChatHistoryItem
  const toolCallStates = toolCalls.map((tc) => ({
    toolCallId: tc.id,
    toolCall: {
      id: tc.id,
      type: "function" as const,
      function: {
        name: tc.name,
        arguments: storedArguments(tc),
      },
    },
    status: "generated" as ToolStatus,
    parsedArgs: tc.arguments,
  }));

  // Create assistant message with tool calls
  const assistantMessage = {
    role: "assistant" as const,
    content: content || "",
    toolCalls: toolCalls.map((tc) => ({
      id: tc.id,
      type: "function" as const,
      function: {
        name: tc.name,
        arguments: storedArguments(tc),
      },
      ...(tc.extra_content && { extra_content: tc.extra_content }),
    })),
  };

  if (useService) {
    // Important: pass ChatCompletion-style toolCalls, not internal ToolCall[]
    chatHistorySvc.addAssistantMessage(
      assistantMessage.content || "",
      assistantMessage.toolCalls,
      usage,
      itemReasoning,
    );
  } else {
    // Fallback only when service is unavailable
    const messageWithUsage = usage
      ? { ...assistantMessage, usage }
      : assistantMessage;
    chatHistory.push({
      ...createHistoryItem(messageWithUsage, [], toolCallStates),
      ...(itemReasoning && { reasoning: itemReasoning }),
    });
  }

  // The repeat guard: a call identical to the ones before it is refused
  // without running, and enough repeats end the turn (repeatGuard.ts).
  const repeats = refuseRepeatedCalls(toolCalls, {
    callbacks,
    useService,
    chatHistorySvc,
    chatHistory,
  });
  const { toRun } = repeats;
  let repeatEndsTurn = repeats.endTurn;

  // First preprocess the tool calls
  const { preprocessedCalls, errorChatEntries } =
    await preprocessStreamedToolCalls(isHeadless, toRun, callbacks);

  repeatEndsTurn ||= noteInvalidRound(errorChatEntries, toRun);

  const recordCtx = { useService, chatHistorySvc, chatHistory };
  keepRecoveries(preprocessedCalls, recordCtx);

  // Add any preprocessing errors to the toolCallStates on the assistant message
  // (NOT as separate history items, which would cause duplicate tool_result messages)
  errorChatEntries.forEach((errorEntry) => {
    const errorContent = stripImages(errorEntry.content) || "";
    if (useService) {
      chatHistorySvc.addToolResult(
        errorEntry.tool_call_id,
        errorContent,
        "errored",
      );
    } else {
      // Fallback only when service is unavailable: update local tool state
      setLocalToolResult(
        chatHistory,
        errorEntry.tool_call_id,
        errorContent,
        "errored",
      );
    }
  });

  // Execute the valid preprocessed tool calls
  // Note: executeStreamedToolCalls adds tool results to toolCallStates via
  // services.chatHistory.addToolResult() internally
  const { hasRejection, chatHistoryEntries } = await executeStreamedToolCalls(
    preprocessedCalls,
    callbacks,
    isHeadless,
    abortSignal,
    {
      sessionId,
      // Exactly what the next request is built from (sentHistory.ts): the
      // newest summary on, a Loop run's own turns with a fresh context, or a
      // subagent's own history, so a Read note never points at a copy the
      // request does not send
      heldHistory: () =>
        cliReadWindow(useService ? chatHistorySvc.getHistory() : chatHistory),
      ...(model && {
        nearLimit: (history: readonly ChatHistoryItem[]) =>
          nearContextLimit(
            history,
            getModelContextLimit(model),
            modelIsLocal(model) ? "local" : "cloud",
          ),
      }),
    },
  );

  // A hook's rewrite was recorded while running
  if (!useService) keepRecoveries(preprocessedCalls, recordCtx);

  // A subagent keeps its own history and turns the service off, so the results
  // written to the service never reached it: it saw every call as unanswered.
  if (!useService) {
    for (const entry of chatHistoryEntries) {
      setLocalToolResult(
        chatHistory,
        entry.tool_call_id,
        stripImages(entry.content) || "",
        entry.status,
        entry.readDedup,
      );
    }
  }

  recordRunOutcomes(chatHistoryEntries, toRun);
  noteRepeatedResults(chatHistoryEntries, toRun, recordCtx);
  noteStuckRound(chatHistoryEntries, recordCtx);
  if (repeatEndsTurn) {
    logger.debug("Repeat guard reached; ending the turn");
    return true;
  }
  // Loop mode: a call that would ask when the item can hold no more questions
  // ended the run (loopHolds.ts), so no further request is made. A subagent's
  // turn ends the same way, and then the item's own.
  if (loopRunEndedAtCap()) {
    logger.debug("Loop question cap reached; ending the turn");
    return true;
  }

  // A refusal is a tool result the model reads and carries on from ("do what
  // else the request needs, then say what you could not do"): the turn goes
  // on. What ends it is the refusal cap, so that a model cannot spend the
  // turn retrying around a rule. Headless used to end the turn on the first
  // refusal, which made the refusal text unreachable
  // (policy-areas-test-findings.md, agent-deny).
  if (isHeadless) {
    const refused = hasRejection
      ? chatHistoryEntries.filter((e) => e.status === "canceled").length
      : 0;
    if (recordRefusals(refused, hasRejection)) {
      logger.debug("Refusal cap reached in headless mode; ending the turn");
      return true; // Signal early return needed
    }
  }

  // Tool results are already added to toolCallStates in executeStreamedToolCalls
  // via services.chatHistory.addToolResult() - no need to add them again here.
  // Adding them again would be redundant (and previously caused duplicate tool_result messages
  // when combined with separate tool history items).
  return false;
}

/**
 * The CLI's own ask and exclude lists are not read for this tool (apply-rules
 * off, or the tool's area at IDGAF); never throws.
 */
function safeOwnRulesOff(
  mode: Parameters<typeof ownRulesAreOff>[0],
  tool: { name: string; readonly?: boolean },
): boolean {
  try {
    return ownRulesAreOff(
      mode,
      approvalExtras(mode).builtin,
      levelOfCliCall(
        { name: tool.name, arguments: {}, readonly: tool.readonly },
        mode,
      ),
    );
  } catch {
    return false;
  }
}

/** Headless, an "ask" tool is offered in normal mode unless the legacy hatch is on. */
function offersAskToolsHeadless(mode: string | undefined): boolean {
  return mode !== "plan" && !headlessLegacyAllow();
}

export async function getRequestTools(isHeadless: boolean) {
  const availableTools = await getAllAvailableTools(isHeadless);

  const permissionsState =
    await serviceContainer.get<ToolPermissionServiceState>(
      SERVICE_NAMES.TOOL_PERMISSIONS,
    );

  const mode = permissionsState.currentMode;
  const allowedTools: Tool[] = [];
  for (const tool of availableTools) {
    // With the CLI's own rules not read (apply-rules off), a tool its policy
    // asks about or excludes is offered, headless too, and runs; a structural
    // limit stays
    const result = liftAtIdgaf(
      withReadOnlyMcp(
        checkToolPermission(
          { name: tool.name, arguments: {} },
          permissionsState.permissions,
        ),
        tool,
      ),
      safeOwnRulesOff(mode, tool),
    );

    // An "ask" tool is offered headless too (CO2): the levels and the rules
    // can still allow a given call (a read-only command, an allow rule, a
    // looser --policy), and a call that would ask is refused with a result
    // that says how to allow it. With --auto-review the reviewer answers;
    // under Loop mode an ask is held as a question for the person
    // (src/loop/loopHolds.ts). Plan mode headless and the legacy hatch keep
    // the old rule: an "ask" tool is not offered.
    if (
      result.permission === "allow" ||
      (result.permission === "ask" &&
        (!isHeadless ||
          offersAskToolsHeadless(mode) ||
          isAutoReviewEnabled() ||
          loopItemRunning()))
    ) {
      allowedTools.push(tool);
    }
  }

  return allowedTools.map(convertToolToChatCompletionTool);
}
