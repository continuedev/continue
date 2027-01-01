// Helper functions extracted from streamChatResponse.ts to reduce file size
/* eslint-disable max-lines */

import { randomUUID } from "node:crypto";

import type {
  ChatHistoryItem,
  ReadDedupNoteMeta,
  ToolStatus,
  Usage,
} from "core/index.js";
import { totalInputTokens } from "core/llm/utils/cacheStats.js";
import {
  calculateRequestCost,
  type CostBreakdown,
} from "core/llm/utils/calculateRequestCost.js";
import {
  argumentShapeRecoveries,
  argumentTypeRecoveries,
  textCallRecovery,
  toolNameRecovery,
} from "core/tools/callRecovery.js";
import { readArgsForTool } from "core/tools/parseArgs.js";
import {
  modelNote,
  type Proposal,
  type Resolved,
} from "core/tools/permissions/decisionTimer.js";
import { holdProposal } from "core/tools/permissions/holdProposal.js";
import {
  flagToolText,
  stripsHiddenCharacters,
} from "core/tools/permissions/injection.js";
import {
  recordRefusal,
  refusalSteer,
} from "core/tools/permissions/repeatGuard.js";
import { noChecksOn } from "core/tools/permissions/safetyDegrees.js";
import { builtinSwitchOff } from "core/tools/permissions/secretSwitch.js";
import { hostAllowRules } from "core/tools/permissions/webHostRules.js";
import { effectiveWebLevel } from "core/tools/permissions/webPolicy.js";
import { refusalText } from "core/tools/refusalText.js";
import {
  isPhantomToolCall,
  matchStreamedToolCall,
} from "core/tools/streamedToolCalls.js";
import { resolveToolAlias, unknownToolResult } from "core/tools/unknownTool.js";
import { costOf } from "core/util/costOf.js";
import { ContinueError, ContinueErrorReason } from "core/util/errors.js";
import { type PricedModel, userPriceOf } from "core/util/modelPrice.js";
import { getWebConfig } from "core/util/webConfig.js";
import { ChatCompletionToolMessageParam } from "openai/resources/chat/completions.mjs";

import { ToolPermissionServiceState } from "src/services/ToolPermissionService.js";
import type { ModelServiceState } from "src/services/types.js";

import { takeBashEnd } from "../audit/bashExit.js";
import {
  cliAuditSession,
  recordCliDecision,
  recordCliOutcome,
  type ApprovalTrace,
} from "../audit/cliAudit.js";
import { startShadowReview } from "../audit/shadowHook.js";
import { firePermissionRequest } from "../hooks/fireHook.js";
import { notifyAttention } from "../hooks/lifecycleHooks.js";
import { itemBudgetNoteNow } from "../loop/loopBudget.js";
import {
  holdLoopCall,
  loopRepeatGuard,
  loopRunEndedResult,
} from "../loop/loopHolds.js";
import {
  forgetRequest,
  markHeadsUp,
  onKeepWaiting,
  proposalForAsk,
  publishCountdown,
  spendTurnBudget,
} from "../permissions/askCountdown.js";
import type { AskWhy } from "../permissions/askWhy.js";
import { removalsOfCliCall } from "../permissions/cliRemovals.js";
import { noteCliToolResult } from "../permissions/cliTaint.js";
import {
  evaluateWithCoreRules,
  cliWebContext,
  keepCoreVerdict,
  getReviewer,
  isAutoReviewEnabled,
  liftAtIdgaf,
  levelOfCliCall,
  ownRulesAreOff,
  type CoreVerdict,
} from "../permissions/coreRules.js";
import { explainAsk } from "../permissions/explainAsk.js";
import {
  headlessAskRefusal,
  noteHeadlessRefusal,
  noteHeadlessFetchTransition,
  webFetchDefault,
} from "../permissions/headlessPolicy.js";
import { announceIdgaf } from "../permissions/idgafNotices.js";
import { checkToolPermission } from "../permissions/permissionChecker.js";
import { toolPermissionManager } from "../permissions/permissionManager.js";
import {
  effectiveLevels,
  policyIsDefault,
  approvalExtras,
} from "../permissions/policyLevels.js";
import { withReadOnlyMcp } from "../permissions/readOnlyMcp.js";
import { ToolCallRequest, ToolPermissions } from "../permissions/types.js";
import {
  SERVICE_NAMES,
  serviceContainer,
  services,
} from "../services/index.js";
import { getCurrentSession, trackSessionUsage } from "../session.js";
import { telemetryService } from "../telemetry/telemetryService.js";
import {
  executeToolCall,
  getAllAvailableTools,
  Tool,
  TOOL_ALIASES,
  validateToolCallArgsPresent,
} from "../tools/index.js";
import { type CliReadResult, dedupCliReadResult } from "../tools/readDedup.js";
import { cliRoleRefusal, cliToolRole } from "../tools/roleGate.js";
import { cliWithheldRefusal } from "../tools/toolListHold.js";
import { PreprocessedToolCall, ToolCall } from "../tools/types.js";
import { recordCacheOutcome } from "../util/cacheMiss.js";
import { recordCacheTally } from "../util/cacheTally.js";
import { logger } from "../util/logger.js";

import { StreamCallbacks } from "./streamChatResponse.types.js";
import { noteHookRewrite } from "./toolCallRecoveries.js";
import {
  runPostToolUseFailureHooks,
  runPostToolUseHooks,
  runPreToolUseHooks,
} from "./toolHooks.js";

/**
 * A tool result with the injection notice in front when it reads like
 * instructions. An MCP result or a file read flagged for hidden characters
 * also has them removed; other output is returned as it was.
 */
export function flagToolResult(
  result: string,
  call?: { name: string; tool?: { mcpServer?: string } },
): string {
  if (typeof result !== "string") return result;
  const stripHidden =
    !!call &&
    (!!call.tool?.mcpServer || stripsHiddenCharacters(call.name, undefined));
  return flagToolText(result, { stripHidden }).text;
}

/** A Read's result, or a note when the history it is sent with holds the file. */
function dedupReadResult(
  call: { name: string; arguments: Record<string, unknown> },
  result: string,
  run: ToolRun,
): CliReadResult {
  if (typeof result !== "string" || !run.heldHistory) {
    return { content: result };
  }
  try {
    const history = run.heldHistory();
    return dedupCliReadResult(call, result, history, {
      nearLimit: run.nearLimit?.(history),
    });
  } catch (error) {
    logger.debug("Read dedup failed; the full text is kept", { error });
    return { content: result };
  }
}

/**
 * A result with the injection notice when it reads like instructions; a
 * Read whose text is not flagged may become a note or diff, which is checked
 * again (its lines are file text). A flagged read stays whole.
 */
function checkedResult(
  call: PreprocessedToolCall,
  raw: string,
  run: ToolRun,
): CliReadResult {
  const flagged = flagToolResult(raw, call);
  if (flagged !== raw) return { content: flagged };
  const read = dedupReadResult(call, raw, run);
  return read.readDedup
    ? { ...read, content: flagToolResult(read.content, call) }
    : read;
}

/** What a batch of tool runs shares (executeStreamedToolCalls). */
export interface ToolRun {
  /** The web content store's session for these calls (ToolRunContext). */
  sessionId?: string;
  /**
   * The history the next request is built from, read when a result arrives:
   * a Read of a file it holds unchanged returns a note (tools/readDedup.ts).
   */
  heldHistory?: () => readonly ChatHistoryItem[];
  /** Whether that history is near the model's compaction threshold. */
  nearLimit?: (history: readonly ChatHistoryItem[]) => boolean;
}

export interface ToolResultWithStatus extends ChatCompletionToolMessageParam {
  status: ToolStatus;
  /** The result is a read note or diff (ContextItem.readDedup). */
  readDedup?: ReadDedupNoteMeta;
}

/**
 * The tool result for a policy denial. A shell-hint parse failure already
 * says the command was not run and how to fix it. Wrapping that as a
 * security-policy refusal tells the model not to retry, which is the
 * opposite of the hint.
 */
export function policyDenialContent(
  denialMessage: string | undefined,
  source?: string,
  toolName = "This tool",
): string {
  if (
    source === "shell-hint" ||
    source === "web-secret" ||
    (denialMessage?.includes("The command was not run") ?? false)
  ) {
    return denialMessage ?? "";
  }
  // No reason given: the tool is excluded for the run
  if (!denialMessage) return refusalText.excluded(toolName);
  return refusalText.blockedByPolicy(denialMessage);
}

/**
 * A call the policy refused that comes back, or comes back rewritten a little:
 * the refusal says so and tells the model not to send that call again (core's
 * repeat guard, which the editor uses too). Only a policy refusal counts; a
 * person's "no" and a Loop hold are not the model repeating itself. Off with
 * the "Tell the agent when it repeats a call" switch.
 */
function withRepeatedRefusalNote(
  message: string,
  denialReason: string,
  call: { id: string; name: string; arguments?: unknown },
): string {
  if (denialReason !== "policy") return message;
  if (builtinSwitchOff("steer-repeated-calls")) return message;
  const note = refusalSteer(
    recordRefusal(cliAuditSession(), call.name, call.arguments, call.id),
  );
  return note ? `${message}\n\n${note}` : message;
}

function deniedToolMessage(
  toolName: string,
  denialReason: string,
  denialMessage: string | undefined,
  denialSource: string | undefined,
): string {
  if (denialReason === "loop") {
    return denialMessage ?? "Held for the person.";
  }
  if (denialReason === "timer") {
    return (
      denialMessage ??
      "No answer within the time allowed, so the call was refused."
    );
  }
  if (denialReason === "policy") {
    return policyDenialContent(denialMessage, denialSource, toolName);
  }
  return refusalText.declined(toolName);
}

// Helper function to handle permission denied
export function handlePermissionDenied(
  toolCall: PreprocessedToolCall,
  chatHistoryEntries: ChatCompletionToolMessageParam[],
  callbacks?: StreamCallbacks,
  reason: "user" | "policy" = "user",
): void {
  const deniedMessage =
    reason === "policy"
      ? refusalText.excluded(toolCall.name)
      : refusalText.declined(toolCall.name);

  logger.info("Tool call denied", {
    name: toolCall.name,
    arguments: toolCall.arguments,
    reason,
  });

  chatHistoryEntries.push({
    role: "tool",
    tool_call_id: toolCall.id,
    content: deniedMessage,
  });

  callbacks?.onToolResult?.(
    deniedMessage,
    toolCall.name,
    "canceled",
    toolCall.id,
  );
  logger.debug(`Tool call rejected (${reason}) - stopping stream`);
}

let permissionPrompts: Promise<unknown> = Promise.resolve();

/** How a held ask ended, for the model's note and the audit trail. */
export interface TimedAsk {
  approved: boolean;
  /** Set when a decision timer ran for this ask */
  timer?: {
    resolved: Resolved;
    held: { proposed: "allow" | "refuse"; seconds: number };
  };
}

interface TimedAskOptions {
  note?: string;
  mode?: "normal" | "plan" | "auto";
  verdictSource?: string;
  /** Why the call asks and where that was decided, for the prompt to show */
  why?: AskWhy;
  /**
   * The prompt is a heads-up, not an ask: the call runs when this window ends
   * unless the person answers (requestHeadsUp)
   */
  headsUp?: Proposal;
}

/**
 * A heads-up on a call that runs only because of its level: IDGAF ran it past
 * an ask or a refusal, and a window is set for that level. The prompt shows a
 * countdown and what a lower level would have done; the call runs when the
 * window ends, and "Don't run" declines it. No PermissionRequest hook and no
 * "approval needed" notice: nothing is asked, and silence runs the call.
 */
export function requestHeadsUp(
  toolCall: PreprocessedToolCall,
  callbacks: StreamCallbacks,
  proposal: Proposal,
): Promise<TimedAsk> {
  const prompt = permissionPrompts.then(() =>
    promptTimed(toolCall, callbacks, { headsUp: proposal }),
  );
  permissionPrompts = prompt.catch(() => undefined);
  return prompt;
}

/**
 * Like requestUserPermission, with the decision timer: when a window is set for
 * the call's level, the prompt shows a countdown and the ask is refused if it
 * runs out, as the policy does when nobody can answer. The window starts when
 * the prompt is shown, not when the ask is queued behind another.
 */
export function requestUserPermissionTimed(
  toolCall: PreprocessedToolCall,
  callbacks: StreamCallbacks | undefined,
  options: TimedAskOptions = {},
): Promise<TimedAsk> {
  if (!callbacks?.onToolPermissionRequest) {
    return Promise.resolve({ approved: false });
  }
  const prompt = permissionPrompts.then(() =>
    askTimed(toolCall, callbacks, options),
  );
  permissionPrompts = prompt.catch(() => undefined);
  return prompt;
}

async function askTimed(
  toolCall: PreprocessedToolCall,
  callbacks: StreamCallbacks,
  options: TimedAskOptions,
): Promise<TimedAsk> {
  const hooked = await firePermissionRequest(
    toolCall.name,
    toolCall.preprocessResult?.args ?? toolCall.arguments,
    toolCall.tool?.mcpServer,
  );
  if (hooked.blocked) return { approved: false };
  notifyAttention(
    `Approval needed for ${toolCall.name}`,
    "permission_prompt",
    "Permission needed",
  );
  return promptTimed(toolCall, callbacks, options);
}

/**
 * Ask the person about a tool call. Prompts are shown one at a time: a
 * subagent's call can ask while the parent's permission loop is asking about
 * its next call, and the UI holds a single request, so a second prompt
 * would replace the first and leave it unanswered.
 */
export function requestUserPermission(
  toolCall: PreprocessedToolCall,
  callbacks?: StreamCallbacks,
  /** Shown with the command, so a shell-hint ask is a warning the person reads. */
  note?: string,
): Promise<boolean> {
  if (!callbacks?.onToolPermissionRequest) {
    return Promise.resolve(false);
  }
  const prompt = permissionPrompts.then(() =>
    askWithHooks(toolCall, callbacks, note),
  );
  permissionPrompts = prompt.catch(() => undefined);
  return prompt;
}

/**
 * PermissionRequest hooks run before the person is asked: a hook that denies
 * answers for them. An `allow` from a hook does not skip the question, because
 * the question here can be one a rule insisted on; only a deny is honoured.
 * Notification hooks hear that an approval is waiting.
 */
async function askWithHooks(
  toolCall: PreprocessedToolCall,
  callbacks: StreamCallbacks,
  note?: string,
): Promise<boolean> {
  const hooked = await firePermissionRequest(
    toolCall.name,
    toolCall.preprocessResult?.args ?? toolCall.arguments,
    toolCall.tool?.mcpServer,
  );
  if (hooked.blocked) return false;
  notifyAttention(
    `Approval needed for ${toolCall.name}`,
    "permission_prompt",
    "Permission needed",
  );
  return promptForPermission(toolCall, callbacks, note);
}

/**
 * The prompt with a decision timer. The window starts when the prompt is shown
 * (the permissionRequested event). The person's answer, a keep-waiting key, or
 * the end of the window decides, whichever comes first; at the end the ask is
 * refused through the same manager call a "no" uses, which also clears the
 * prompt from the screen.
 */
async function promptTimed(
  toolCall: PreprocessedToolCall,
  callbacks: StreamCallbacks,
  options: TimedAskOptions,
): Promise<TimedAsk> {
  const preview = toolCall.preprocessResult?.preview;
  const request: ToolCallRequest = {
    name: toolCall.name,
    arguments: toolCall.preprocessResult?.args ?? toolCall.arguments,
    preview: options.note
      ? [
          ...(preview ?? []),
          { type: "text", content: options.note, color: "yellow" },
        ]
      : preview,
    ...(options.why ? { why: options.why } : {}),
  };

  let held: Promise<Resolved | undefined> | undefined;
  let proposal: Proposal | undefined;
  let requestId: string | undefined;
  const stop = new AbortController();
  let release: (() => void) | undefined;
  let unlisten: (() => void) | undefined;

  const onRequested = (event: {
    requestId: string;
    toolCall: ToolCallRequest;
  }) => {
    if (event.toolCall.name !== toolCall.name) return;
    toolPermissionManager.off("permissionRequested", onRequested);
    requestId = event.requestId;
    const ranPast = options.headsUp?.decision.override;
    if (ranPast) markHeadsUp(event.requestId, ranPast);
    callbacks.onToolPermissionRequest!(
      event.toolCall.name,
      event.toolCall.arguments,
      event.requestId,
      event.toolCall.preview,
      toolCall.id,
    );
    proposal = options.headsUp
      ? // The window starts when the prompt is shown, as an ask's does
        { ...options.headsUp, startedAt: Date.now() }
      : proposalForAsk(
          {
            name: toolCall.name,
            arguments: toolCall.arguments,
            readonly: toolCall.tool?.readonly,
          },
          options.mode,
          options.verdictSource,
        );
    if (!proposal) return;
    const id = event.requestId;
    const p = proposal;
    const answered = new Promise<"allow" | "deny">((resolve) => {
      const onResponse = (e: { requestId: string; approved: boolean }) => {
        if (e.requestId !== id) return;
        toolPermissionManager.off("permissionResponse", onResponse);
        resolve(e.approved ? "allow" : "deny");
      };
      toolPermissionManager.on("permissionResponse", onResponse);
      unlisten = () =>
        toolPermissionManager.off("permissionResponse", onResponse);
    });
    release = onKeepWaiting(id, () => stop.abort());
    held = holdProposal(p, {
      answered,
      signal: stop.signal,
      onTick: (secondsLeft) =>
        publishCountdown({
          requestId: id,
          secondsLeft,
          seconds: p.seconds,
          proposed: p.proposed,
        }),
    }).then((r) => {
      // The window ended with no answer: the proposal applies, through the
      // same manager calls a "no" and a "yes" use
      if (r?.outcome === "default-applied") {
        if (r.final === "refuse") toolPermissionManager.rejectRequest(id);
        else toolPermissionManager.approveRequest(id);
      }
      return r;
    });
  };
  toolPermissionManager.on("permissionRequested", onRequested);

  try {
    const result = await toolPermissionManager.requestPermission(request);
    const resolved = held ? await held : undefined;
    // Only the time actually held counts against this turn's budget
    if (resolved && proposal) {
      spendTurnBudget(
        Math.min(proposal.seconds, (Date.now() - proposal.startedAt) / 1000),
      );
    }
    return {
      approved: result.approved,
      ...(resolved && proposal
        ? {
            timer: {
              resolved,
              held: { proposed: proposal.proposed, seconds: proposal.seconds },
            },
          }
        : {}),
    };
  } finally {
    toolPermissionManager.off("permissionRequested", onRequested);
    unlisten?.();
    release?.();
    if (requestId) forgetRequest(requestId);
  }
}

async function promptForPermission(
  toolCall: PreprocessedToolCall,
  callbacks: StreamCallbacks,
  note?: string,
): Promise<boolean> {
  const preview = toolCall.preprocessResult?.preview;
  const toolCallRequest: ToolCallRequest = {
    name: toolCall.name,
    arguments: toolCall.preprocessResult?.args ?? toolCall.arguments,
    preview: note
      ? [...(preview ?? []), { type: "text", content: note, color: "yellow" }]
      : preview,
  };

  // Set up listener for permissionRequested event
  const handlePermissionRequested = (event: {
    requestId: string;
    toolCall: ToolCallRequest;
  }) => {
    if (event.toolCall.name === toolCall.name) {
      toolPermissionManager.off(
        "permissionRequested",
        handlePermissionRequested,
      );
      // Notify UI about permission request
      callbacks.onToolPermissionRequest!(
        event.toolCall.name,
        event.toolCall.arguments,
        event.requestId,
        event.toolCall.preview,
        toolCall.id,
      );
    }
  };

  toolPermissionManager.on("permissionRequested", handlePermissionRequested);

  // Request permission using the proper API
  const permissionResult =
    await toolPermissionManager.requestPermission(toolCallRequest);

  // Clean up listener in case the condition above was never met
  // This is a safety net to ensure no listeners are left behind
  toolPermissionManager.off("permissionRequested", handlePermissionRequested);

  return permissionResult.approved;
}

/**
 * The `toolPermissions` rules from config.yaml and the Auto reviewer (`--auto-review`),
 * run by core's engine. A failure here is never an allow: the call asks, and
 * is refused when headless (see the catch in coreRulesVerdict).
 */
/**
 * At the start of the main session's turn: the IDGAF line, once per session
 * (D-001, D-002), and the mark a later `--resume` reads (ID 5). Never throws.
 */
export function announceIdgafAtTurnStart(): void {
  try {
    let session;
    try {
      session = getCurrentSession();
    } catch {
      session = undefined;
    }
    const mode = currentPermissionMode();
    announceIdgaf(
      effectiveLevels(mode ?? "normal"),
      approvalExtras(mode).builtin,
      session,
    );
  } catch (e) {
    logger.debug("IDGAF line not shown", { error: e });
  }
}

/** The permission mode, or the normal one when the service is not up yet. */
function currentPermissionMode(): "normal" | "plan" | "auto" {
  try {
    return services.toolPermissions.getCurrentMode();
  } catch {
    return "normal";
  }
}

/** Set when the server's tool or launch definition changed since approval (core pins). */
function mcpPinChange(server: string, tool: string) {
  try {
    return services.mcp?.getPinChange(server, tool);
  } catch {
    return undefined;
  }
}

/** The Web area's facts; a session without a chat history (a test, a worker) still gets web.enabled and grants. */
function webContextSafely(hostAllow: string[]) {
  let history;
  try {
    history = services.chatHistory?.getHistory?.();
  } catch {
    history = undefined;
  }
  return cliWebContext(Array.isArray(history) ? history : undefined, hostAllow);
}

/**
 * WB45: a Fetch only the product's default list allowed follows the Web
 * level at Cautious or stricter, so it asks; headless keeps the default
 * until 2.38 and says so once (webFetchDefault). Every other result is
 * returned as it is.
 */
function webFetchPermission(
  toolCall: PreprocessedToolCall,
  check: ReturnType<typeof liftAtIdgaf>,
  mode: "normal" | "plan" | "auto" | undefined,
  opts: { headless: boolean },
): ReturnType<typeof liftAtIdgaf>["permission"] {
  if (
    check.permission !== "allow" ||
    check.idgafLifted ||
    !check.matchedPolicy?.productDefault ||
    toolCall.name !== "Fetch"
  ) {
    return check.permission;
  }
  const fetchDefault = webFetchDefaultFor(mode, opts.headless);
  if (fetchDefault === "follow") return "ask";
  if (fetchDefault === "transition") noteHeadlessFetchTransition();
  return check.permission;
}

/** The Web level in force decides a default-allowed Fetch, or not; never throws. */
function webFetchDefaultFor(
  mode: "normal" | "plan" | "auto" | undefined,
  headless: boolean,
): ReturnType<typeof webFetchDefault> {
  try {
    const level = effectiveWebLevel(effectiveLevels(mode ?? "normal"), {
      enabled: getWebConfig().enabled,
    }).level;
    return webFetchDefault({ level, headless });
  } catch {
    return "keep";
  }
}

/** `host:` allow rules among the CLI's lists (permissions.yaml `allow:`, `--allow host:<h>`). */
function hostAllowOf(permissions: ToolPermissions): string[] {
  return hostAllowRules(
    permissions.policies
      .filter((p) => p.permission === "allow" && !p.argumentMatches)
      .map((p) => p.tool),
  );
}

async function coreRulesVerdict(
  toolCall: PreprocessedToolCall,
  cliPermission: "allow" | "ask",
  isHeadless?: boolean,
  hostAllow: string[] = [],
): Promise<CoreVerdict | undefined> {
  const autoReview = isAutoReviewEnabled();
  try {
    const modelState = await serviceContainer.get<ModelServiceState>(
      SERVICE_NAMES.MODEL,
    );
    const assistant = modelState?.assistant;
    const permissions = assistant?.toolPermissions;
    // The levels reach core's engine. At the defaults the engine may loosen
    // (Context Permissive lets a command that only reads run without asking).
    // A refusal, a floor rule or a protected path still tightens, including
    // in headless runs whose own policy would allow the call.
    const mode = currentPermissionMode();
    const levels = effectiveLevels(mode);
    const approval = { levels, ...approvalExtras(mode) };
    const defaultsOnly = policyIsDefault(levels, mode);
    const mcpServer = toolCall.tool?.mcpServer;
    const verdict = await evaluateWithCoreRules({
      cliToolName: toolCall.name,
      args: toolCall.arguments,
      cliPermission,
      evaluateToolCallPolicy: toolCall.tool?.evaluateToolCallPolicy,
      ...(toolCall.preprocessResult?.processedArgs
        ? { processedArgs: toolCall.preprocessResult.processedArgs }
        : {}),
      ...(toolCall.tool?.ownAskReason
        ? { ownAskReason: toolCall.tool.ownAskReason }
        : {}),
      assistantPermissions: permissions,
      approval,
      autoReview,
      reviewer:
        autoReview && modelState?.authConfig
          ? getReviewer(assistant, modelState.authConfig)
          : null,
      isHeadless: !!isHeadless,
      // Plan mode's hold is the engine's: what would run waits unless it only reads
      ...(mode === "plan"
        ? {
            planTurn: {
              planMode: true,
              readOnlyTool: toolCall.tool?.readonly === true,
            },
          }
        : {}),
      history: autoReview ? services.chatHistory.getHistory() : undefined,
      // WB45: web.enabled, the session's web grants, the URLs the person wrote
      web: webContextSafely(hostAllow),
      ...(mcpServer
        ? {
            mcp: {
              serverName: mcpServer,
              toolName: toolCall.tool?.mcpToolName ?? toolCall.name,
            },
            mcpSchema: toolCall.tool?.parameters as unknown as Record<
              string,
              unknown
            >,
            mcpDefinitionChange: mcpPinChange(
              mcpServer,
              toolCall.tool?.mcpToolName ?? toolCall.name,
            ),
          }
        : {}),
    });
    return keepCoreVerdict(verdict, {
      defaultsOnly,
      hasPermissions: !!permissions,
      autoReview,
    });
  } catch (e) {
    logger.warn("Could not apply toolPermissions rules", { error: e });
    // With no check on (the IDGAF preset, --auto) there is nothing for the
    // engine to decide: the call runs
    if (noCheckIsOn(currentPermissionMode())) {
      return {
        decision: "allow",
        by: "system",
        source: "permissive",
        reason: `${ENGINE_ERROR_REASON} No safety check is on, so it runs anyway.`,
      };
    }
    // Fail closed, at the default levels too: the engine also holds the
    // protected-path, floor and deny checks, so a call it could not look at
    // is never left to a list default (which allows Bash and unlisted tools
    // in a headless run). An ask goes to the person, is held by a loop, and
    // is a refusal when nobody can be asked. The audit trail gets the verdict.
    return { decision: "ask", by: "system", reason: ENGINE_ERROR_REASON };
  }
}

/** True when no safety check is on (and the mode is not Plan); never throws. */
function noCheckIsOn(mode: "normal" | "plan" | "auto" | undefined): boolean {
  try {
    return mode !== "plan" && noChecksOn(approvalExtras(mode).builtin);
  } catch {
    return false;
  }
}

/** The prompt's line about removed protections; nothing when it cannot be worked out. */
function removesFor(
  mode: "normal" | "plan" | "auto" | undefined,
  toolCall: PreprocessedToolCall,
) {
  try {
    const removes = removalsOfCliCall(
      {
        name: toolCall.name,
        arguments: toolCall.arguments,
        readonly: toolCall.tool?.readonly,
        mcp: !!toolCall.tool?.mcpServer,
      },
      mode,
    );
    return removes ? { removes } : {};
  } catch (e) {
    logger.debug(`Could not list the removed protections: ${e}`);
    return {};
  }
}

/**
 * True when the CLI's own ask and exclude lists are not read for this call
 * (apply-rules off, or the call's area at IDGAF); never throws.
 */
function ownRulesOff(
  mode: "normal" | "plan" | "auto" | undefined,
  call: Parameters<typeof levelOfCliCall>[0],
): boolean {
  try {
    return ownRulesAreOff(
      mode,
      approvalExtras(mode).builtin,
      levelOfCliCall(call, mode),
    );
  } catch {
    return false;
  }
}

/**
 * The approval result for an ask. Without a timer it is what it always was:
 * allowed, or refused by the person. With one, a refusal carries the note that
 * says who decided: nobody answered, or the person declined. It is given to the
 * model as it is, not wrapped as a security-policy refusal.
 */
export function askResult(
  toolCall: PreprocessedToolCall,
  timed: TimedAsk,
  trace: ApprovalTrace,
): {
  approved: boolean;
  denialReason?: "user" | "timer";
  denialMessage?: string;
} {
  if (timed.timer) trace.timer = timed.timer;
  if (timed.approved) return { approved: true };
  if (timed.timer) {
    return {
      approved: false,
      denialReason: "timer",
      denialMessage: modelNote(
        timed.timer.resolved,
        toolCall.name,
        timed.timer.held.seconds,
      ),
    };
  }
  return { approved: false, denialReason: "user" };
}

/** What the person, the model and the audit trail are told when the rule check itself failed. */
export const ENGINE_ERROR_REASON =
  "The permission rules could not be checked (internal error), so this call was not allowed automatically.";

// Helper function to check if tool permission is needed. The decision and who
// made it go to the audit trail; the outcome is written where the call ends.
export async function checkToolPermissionApproval(
  permissions: ToolPermissions,
  toolCall: PreprocessedToolCall,
  callbacks?: StreamCallbacks,
  isHeadless?: boolean,
  hookDecision?: "allow" | "ask",
): ReturnType<typeof decideToolApproval> {
  const trace: ApprovalTrace = {};
  const result = await decideToolApproval(permissions, toolCall, trace, {
    callbacks,
    isHeadless,
    hookDecision,
  });
  recordCliDecision(toolCall, trace, result);
  // Shadow mode (off unless the person's own config turned it on): fire and
  // forget; nothing it does reaches the decision above
  void startShadowReview(toolCall, trace, result);
  return result;
}

/** PreToolUse hooks tighten or relax ask/allow. An exclude always stands. */
function permissionAfterHook<T extends string>(
  permission: T,
  hookDecision: "allow" | "ask" | undefined,
): T {
  if (permission === "exclude" || hookDecision === undefined) return permission;
  if (hookDecision === "ask" && permission === "allow") return "ask" as T;
  if (hookDecision === "allow" && permission === "ask") return "allow" as T;
  return permission;
}

async function decideToolApproval(
  permissions: ToolPermissions,
  toolCall: PreprocessedToolCall,
  trace: ApprovalTrace,
  options: {
    callbacks?: StreamCallbacks;
    isHeadless?: boolean;
    /** What PreToolUse hooks asked for. They can tighten the policy, never loosen an exclude. */
    hookDecision?: "allow" | "ask";
  },
): Promise<{
  approved: boolean;
  /** "loop": Loop mode held the call as a question instead of asking */
  denialReason?: "user" | "policy" | "loop" | "timer";
  /** Why a rule, protected path or the reviewer refused it, to tell the model. */
  denialMessage?: string;
  /** Set when the refusal is a shell-hint parse failure. */
  denialSource?: string;
}> {
  const { callbacks, isHeadless, hookDecision } = options;
  // The role table first: a call the mode's role may not make never reaches a
  // prompt, a rule or the reviewer, so nothing there can loosen it
  const mode = services.toolPermissions?.getCurrentMode?.();
  trace.role = cliToolRole(mode);
  const roleRefusal = cliRoleRefusal(mode, toolCall.tool);
  if (roleRefusal) {
    trace.verdict = {
      decision: "deny",
      by: "system",
      source: "role",
      reason: roleRefusal,
    };
    return {
      approved: false,
      denialReason: "policy",
      denialMessage: roleRefusal,
    };
  }
  // Withheld, not removed (C88): turned off while the prompt cache was warm,
  // so still offered until it goes cold, and refused here
  const withheld = cliWithheldRefusal(toolCall.name, true);
  if (withheld) {
    trace.verdict = {
      decision: "deny",
      by: "system",
      source: "withheld",
      reason: withheld,
    };
    return { approved: false, denialReason: "policy", denialMessage: withheld };
  }
  // With "Apply my deny, ask and floor rules" off, or the call's area at
  // IDGAF, the CLI's own ask and exclude lists are not read (ownRulesAreOff)
  const idgaf = ownRulesOff(mode, {
    name: toolCall.name,
    arguments: toolCall.arguments,
    readonly: toolCall.tool?.readonly,
  });
  // A call that is allowed runs
  const run = async (): Promise<ReturnType<typeof askResult>> => ({
    approved: true,
  });
  const permissionCheck = liftAtIdgaf(
    withReadOnlyMcp(checkToolPermission(toolCall, permissions), toolCall.tool),
    idgaf,
  );
  if (permissionCheck.idgafLifted)
    trace.idgafLifted = permissionCheck.idgafLifted;
  let permission = webFetchPermission(toolCall, permissionCheck, mode, {
    headless: !!isHeadless,
  });

  const webLevelAsked =
    permissionCheck.permission === "allow" && permission === "ask";

  // PreToolUse hooks adjust the CLI policy first; the CLI's own exclude
  // always stands.
  permission = permissionAfterHook(permission, hookDecision);

  // What the prompt tells the person: why it asks and where that was decided
  const whyAsked = (verdict?: CoreVerdict) => ({
    ...explainAsk({
      toolName: toolCall.name,
      args: toolCall.arguments,
      tool: toolCall.tool,
      verdict,
      matchedPolicy: permissionCheck.matchedPolicy,
      hookAsked: hookDecision === "ask",
      webLevelAsked,
      builtin: approvalExtras(mode).builtin,
    }),
    ...removesFor(mode, toolCall),
  });

  // Then the rules in config.yaml (deny, protected paths, ask, allow) and the
  // reviewer may tighten the result, and an allow rule may loosen an "ask",
  // but not one a hook asked for: the hook wants the user to confirm.
  if (permission !== "exclude") {
    const verdict = await coreRulesVerdict(
      toolCall,
      permission,
      isHeadless,
      hostAllowOf(permissions),
    );
    trace.verdict = verdict;
    if (verdict?.decision === "allow" && hookDecision !== "ask") {
      return run();
    }
    // An allow over a hook's ask is the hook's to settle: it falls through to
    // the CLI's own ask below, with no reason of the engine's to quote
    if (verdict && verdict.decision !== "allow") {
      if (verdict.decision === "deny") {
        return {
          approved: false,
          denialReason: "policy",
          denialMessage: verdict.reason,
          ...(verdict.source === "shell-hint" || verdict.source === "web-secret"
            ? { denialSource: verdict.source }
            : {}),
        };
      }
      // "ask" (or an allow rule over a hook's ask): Loop mode holds it as a
      // question; otherwise nobody to ask when headless, so it is a refusal.
      const held = holdLoopCall(toolCall, verdict.reason);
      if (held) {
        trace.held = true;
        return held;
      }
      if (isHeadless) {
        noteHeadlessRefusal(toolCall.name);
        return {
          approved: false,
          denialReason: "policy",
          denialMessage: headlessAskRefusal(toolCall.name, verdict.reason),
        };
      }
      trace.askedPerson = true;
      return askResult(
        toolCall,
        await requestUserPermissionTimed(toolCall, callbacks, {
          note:
            verdict.source === "shell-hint" ||
            verdict.reason?.includes("This looks like")
              ? verdict.reason
              : undefined,
          mode,
          verdictSource: verdict.source,
          why: whyAsked(verdict),
        }),
        trace,
      );
    }
  }

  if (permission === "allow") {
    return run();
  } else if (permission === "ask") {
    const held = holdLoopCall(toolCall);
    if (held) {
      trace.held = true;
      return held;
    }
    if (isHeadless) {
      // Nobody to ask (CO2): refused, with how to allow it
      noteHeadlessRefusal(toolCall.name);
      return {
        approved: false,
        denialReason: "policy",
        denialMessage: headlessAskRefusal(toolCall.name),
      };
    }
    trace.askedPerson = true;
    return askResult(
      toolCall,
      await requestUserPermissionTimed(toolCall, callbacks, {
        mode,
        why: whyAsked(),
      }),
      trace,
    );
  } else if (permission === "exclude") {
    // Tool blocked by security policy
    return { approved: false, denialReason: "policy" };
  }

  return { approved: false, denialReason: "policy" };
}

// Helper function to track first token time
export function trackFirstTokenTime(
  firstTokenTime: number | null,
  chunk: any,
  requestStartTime: number,
  model: any,
  tools?: any[],
): number | null {
  if (
    firstTokenTime === null &&
    chunk.choices?.[0]?.delta &&
    (chunk.choices[0].delta.content || chunk.choices[0].delta.tool_calls)
  ) {
    const tokenTime = Date.now();
    telemetryService.recordResponseTime(
      tokenTime - requestStartTime,
      model.model,
      "time_to_first_token",
      (tools?.length || 0) > 0,
    );
    return tokenTime;
  }
  return firstTokenTime;
}

/**
 * The field the adapters' recovery stage sets on the empty chunk that says a
 * reply is held (RECOVERY_HOLD_FIELD in packages/openai-adapters; a test
 * there pins the two equal).
 */
const RECOVERY_HOLD_FIELD = "x_continue_recovery_hold";

/** Whether this chunk says a reply is held (true) or no longer held (false). */
export function recoveryHoldOf(chunk: unknown): boolean | undefined {
  const phase = (chunk as Record<string, unknown> | undefined)?.[
    RECOVERY_HOLD_FIELD
  ];
  if (phase === "start") return true;
  if (phase === "end") return false;
  return undefined;
}

// Helper function to process content from a chunk
export function processChunkContent(
  content: string,
  aiResponse: string,
  callbacks?: StreamCallbacks,
  isHeadless?: boolean,
): string {
  const updatedResponse = aiResponse + content;

  if (callbacks?.onContent) {
    callbacks.onContent(content);
  } else if (!isHeadless) {
    process.stdout.write(content);
  }

  return updatedResponse;
}

/**
 * The calls of a finished stream without the stray ones: no name and no
 * arguments is a delta that started nothing, and is neither answered nor
 * kept in history. A call with no name but with arguments stays, and is
 * answered by preprocessStreamedToolCalls with what came.
 */
export function withoutPhantomToolCalls(calls: ToolCall[]): ToolCall[] {
  return calls.filter((call) => {
    if (!isPhantomToolCall(call.name, call.argumentsStr)) return true;
    logger.debug("Dropped a tool call with no name and no arguments", {
      id: call.id,
    });
    return false;
  });
}

/** Ids made here for calls the provider sent without one (random, never reused). */
const generatedToolCallIds = new Set<string>();

// Helper function to handle tool call delta
export function processToolCallDelta(
  toolCallDelta: any,
  toolCallsMap: Map<string, ToolCall>,
  indexToIdMap: Map<number, string>,
): void {
  // Which call the delta continues, by the rules the IDE uses
  // (core/tools/streamedToolCalls.ts): a fragment with no name that matched
  // no id or index used to become a second call, with no name, while the
  // real call ran without its arguments
  const calls = [...toolCallsMap.values()];
  const indexOf = new Map<string, number>();
  for (const [index, id] of indexToIdMap) indexOf.set(id, index);
  const { at } = matchStreamedToolCall(
    toolCallDelta,
    calls.map((call) => ({
      id: generatedToolCallIds.has(call.id) ? "" : call.id,
      index: indexOf.get(call.id),
      name: call.name,
    })),
  );
  const providerId: string | undefined = toolCallDelta.id || undefined;
  const index: number | undefined =
    typeof toolCallDelta.index === "number" ? toolCallDelta.index : undefined;

  let toolCall: ToolCall;
  if (at >= 0) {
    toolCall = calls[at];
    // A call made before the provider sent its id takes that id
    if (providerId && generatedToolCallIds.has(toolCall.id)) {
      const madeId = toolCall.id;
      toolCall.id = providerId;
      generatedToolCallIds.delete(madeId);
      const entries = [...toolCallsMap.entries()].map(
        ([id, call]) => [id === madeId ? providerId : id, call] as const,
      );
      toolCallsMap.clear();
      for (const [id, call] of entries) toolCallsMap.set(id, call);
      for (const [i, id] of indexToIdMap) {
        if (id === madeId) indexToIdMap.set(i, providerId);
      }
    }
    if (index !== undefined && !indexOf.has(toolCall.id)) {
      indexToIdMap.set(index, toolCall.id);
    }
  } else {
    // Some servers stream a call with an index and never an id. Dropping
    // its deltas lost the call; an id made here lets it run and pairs it
    // with its result. Random, so ids never repeat within a session.
    const id = providerId ?? `call_${randomUUID().replace(/-/g, "")}`;
    if (!providerId) generatedToolCallIds.add(id);
    toolCall = {
      id,
      name: "",
      arguments: {},
      argumentsStr: "",
      startNotified: false,
    };
    toolCallsMap.set(id, toolCall);
    if (index !== undefined) indexToIdMap.set(index, id);
  }

  // Update name: in parts or in full each time
  const nameDelta: string = toolCallDelta.function?.name ?? "";
  if (nameDelta && !toolCall.name.startsWith(nameDelta)) {
    toolCall.name = nameDelta.startsWith(toolCall.name)
      ? nameDelta
      : toolCall.name + nameDelta;
  }

  // Accumulate arguments
  if (toolCallDelta.function?.arguments) {
    toolCall.argumentsStr += toolCallDelta.function.arguments;

    // Try to parse when we might have complete JSON
    try {
      toolCall.arguments = JSON.parse(toolCall.argumentsStr);
      toolCall.startNotified = true;
    } catch {
      // JSON not complete yet, continue
    }
  }

  // Capture extra_content
  if (toolCallDelta.extra_content) {
    toolCall.extra_content = toolCallDelta.extra_content;
  }
}

/** A guess from the model name, for a config without a provider. */
function guessProviderFromName(modelName: string): string {
  const normalized = modelName.toLowerCase();
  if (normalized.includes("gpt") || normalized.includes("openai")) {
    return "openai";
  }
  return "anthropic";
}

/**
 * The provider the request's usage is counted and priced under: the model
 * config's `provider` ("bedrock", "anthropic", "openai", ...). It decides the
 * price table (a Nova model on Bedrock has its own) and whether the
 * provider's `prompt_tokens` leaves out the cache. A guess from the model
 * name was used before and priced every non-GPT model as Anthropic.
 */
export function pricingProvider(model: {
  provider?: unknown;
  model: string;
}): string {
  if (typeof model.provider === "string" && model.provider.trim()) {
    return model.provider;
  }
  return guessProviderFromName(model.model);
}

/**
 * The price the person wrote on the model (`pricing:`), applied to a
 * request. It comes before every price table.
 */
function userPricedCost(
  model: { pricing?: unknown; model: string },
  provider: string,
  usage: Usage,
): CostBreakdown | undefined {
  const userPrice = userPriceOf(model as PricedModel);
  if (!userPrice) return undefined;
  const cacheRead = usage.promptTokensDetails?.cachedTokens ?? 0;
  const cacheWrite = usage.promptTokensDetails?.cacheWriteTokens ?? 0;
  const processed = totalInputTokens(provider, model.model, usage);
  const result = costOf(
    {
      input: Math.max(0, processed - cacheRead - cacheWrite),
      output: usage.completionTokens,
      cacheRead,
      cacheWrite,
    },
    { provider, model: model.model },
    { userPrice },
  );
  if (result.amount === "unknown") return undefined;
  return {
    cost: result.amount,
    breakdown: result.breakdown.join("\n"),
    priceSource: result.priceSource,
  };
}

/**
 * Cached input tokens from a response's usage. The adapters for Anthropic,
 * Bedrock and Gemini set `cache_read_tokens`; OpenAI-style servers (OpenAI,
 * Strata, llama.cpp) report only `cached_tokens`, which was read as none.
 */
export function cacheReadTokens(
  details: { cache_read_tokens?: number; cached_tokens?: number } | undefined,
): number | undefined {
  return details?.cache_read_tokens ?? details?.cached_tokens;
}

/** Dollars to cents; undefined for a model with no price. */
export function costCents(cost: number | undefined): number | undefined {
  return cost === undefined ? undefined : Math.round(cost * 100);
}

// Helper function to record telemetry
export function recordStreamTelemetry(options: {
  requestStartTime: number;
  responseEndTime: number;
  inputTokens: number;
  outputTokens: number;
  model: any;
  tools?: any[];
  fullUsage?: any;
}): number | undefined {
  const {
    requestStartTime,
    responseEndTime,
    inputTokens,
    outputTokens,
    model,
    tools,
    fullUsage,
  } = options;
  const totalDuration = responseEndTime - requestStartTime;

  // Calculate cost using comprehensive pricing that includes caching
  let usage: Usage;
  // Left null when no price is known: the cost is then unspecified, never a
  // made-up rate
  let costBreakdown: CostBreakdown | null = null;
  const provider = pricingProvider(model);

  if (fullUsage) {
    // Transform API usage format to Usage interface
    usage = {
      promptTokens: fullUsage.prompt_tokens,
      completionTokens: fullUsage.completion_tokens,
      promptTokensDetails: fullUsage.prompt_tokens_details
        ? {
            cachedTokens: cacheReadTokens(fullUsage.prompt_tokens_details),
            cacheWriteTokens:
              fullUsage.prompt_tokens_details.cache_write_tokens,
            // The split by lifetime, when the adapter has one, prices a 1-hour
            // write at the 1-hour rate.
            ...(fullUsage.prompt_tokens_details.cache_write_tokens_1h !==
              undefined && {
              cacheWriteTokens5m:
                fullUsage.prompt_tokens_details.cache_write_tokens_5m,
              cacheWriteTokens1h:
                fullUsage.prompt_tokens_details.cache_write_tokens_1h,
            }),
          }
        : undefined,
      // Bedrock's adapter says which ID it sent, which decides the price
      ...(typeof fullUsage.x_continue_sent_model_id === "string" && {
        response: { sentModelId: fullUsage.x_continue_sent_model_id },
      }),
    };

    // The person's own price first. Then the config's provider. A provider
    // with no price table (a proxy, say) falls back to the name guess, which
    // prices Claude and GPT models by their vendors' lists; then the
    // community catalogue (models.dev, when a copy is held) under the
    // config's provider, which never comes before a better source.
    const guessed = guessProviderFromName(model.model);
    costBreakdown =
      userPricedCost(model, provider, usage) ??
      calculateRequestCost(provider, model.model, usage, {
        community: false,
      }) ??
      (guessed === provider
        ? null
        : calculateRequestCost(guessed, model.model, usage, {
            community: false,
          })) ??
      calculateRequestCost(provider, model.model, usage);
  } else {
    // The provider reported no usage: the counts are the ones made here
    usage = {
      promptTokens: inputTokens,
      completionTokens: outputTokens,
    };
    costBreakdown =
      userPricedCost(model, provider, usage) ??
      calculateRequestCost(provider, model.model, usage);
  }
  const cost = costBreakdown?.cost;

  // Use tokens from fullUsage if available, otherwise use the passed params
  const actualInputTokens = fullUsage?.prompt_tokens ?? inputTokens;
  const actualOutputTokens = fullUsage?.completion_tokens ?? outputTokens;

  telemetryService.recordTokenUsage(actualInputTokens, "input", model.model);
  telemetryService.recordTokenUsage(actualOutputTokens, "output", model.model);

  // Record cache tokens if available
  const cacheRead = cacheReadTokens(fullUsage?.prompt_tokens_details);
  if (cacheRead) {
    telemetryService.recordTokenUsage(cacheRead, "cacheRead", model.model);
  }
  if (fullUsage?.prompt_tokens_details?.cache_write_tokens) {
    telemetryService.recordTokenUsage(
      fullUsage.prompt_tokens_details.cache_write_tokens,
      "cacheCreation",
      model.model,
    );
  }

  if (cost !== undefined) telemetryService.recordCost(cost, model.model);
  // The session totals count the input the provider processed (uncached plus
  // cache reads plus writes), which needs the provider to know what its own
  // count leaves out; the cache tally does the same per request.
  trackSessionUsage(cost ?? 0, usage, provider, model.model, {
    estimated: !fullUsage && cost !== undefined,
    pricedAs: costBreakdown,
  });
  recordCacheTally(provider, model.model, usage);
  recordCacheOutcome({
    inputTokens: totalInputTokens(provider, model.model, usage),
    readTokens: usage.promptTokensDetails?.cachedTokens ?? 0,
    writeTokens: usage.promptTokensDetails?.cacheWriteTokens ?? 0,
  });

  telemetryService.recordResponseTime(
    totalDuration,
    model.model,
    "total_response_time",
    (tools?.length || 0) > 0,
  );

  telemetryService.logApiRequest({
    model: model.model,
    durationMs: totalDuration,
    success: true,
    inputTokens: actualInputTokens,
    outputTokens: actualOutputTokens,
    costUsd: cost,
  });

  return cost;
}

/**
 * Processes tool calls by validating and preprocessing them
 * @param toolCalls - The raw tool calls from the LLM
 * @param callbacks - Optional callbacks for notifying of events
 * @returns - Preprocessed tool calls that are ready for execution
 */
export async function preprocessStreamedToolCalls(
  isHeadless: boolean,
  toolCalls: ToolCall[],
  callbacks?: StreamCallbacks,
): Promise<{
  preprocessedCalls: PreprocessedToolCall[];
  errorChatEntries: ChatCompletionToolMessageParam[];
}> {
  const preprocessedCalls: PreprocessedToolCall[] = [];
  const errorChatEntries: ChatCompletionToolMessageParam[] = [];

  // Get all available tools

  // Process each tool call
  for (const sentCall of toolCalls) {
    const startTime = Date.now();
    let toolCall = sentCall;
    const recoveries = textCallRecovery(sentCall.id, sentCall.name);
    try {
      // No name: nothing to run it as. Answered with what came, keys only
      if (!toolCall.name.trim()) {
        throw new Error(
          unknownToolResult(
            "",
            [],
            toolCall.argumentsStr || toolCall.arguments,
          ),
        );
      }
      // Arguments that did not parse: the call is answered, never run
      if (toolCall.unparsedArguments) {
        throw new Error(toolCall.unparsedArguments);
      }
      const availableTools: Tool[] = await getAllAvailableTools(isHeadless);
      let tool =
        availableTools.find((t) => t.name === toolCall.name) ??
        TOOL_ALIASES.find((t) => t.name === toolCall.name);
      if (!tool) {
        // The IDE's name for a tool on offer here (`read_file` for `Read`)
        // runs as that tool: the permission check and the run below see its
        // real name and its own parameter names
        const alias = resolveToolAlias(
          toolCall.name,
          toolCall.arguments,
          availableTools.map((t) => ({
            name: t.name,
            required: t.parameters.required,
          })),
        );
        if (alias) {
          tool = availableTools.find((t) => t.name === alias.name);
          recoveries.push(toolNameRecovery(toolCall.name, alias.name));
          toolCall = {
            ...toolCall,
            name: alias.name,
            arguments: alias.args,
            argumentsStr: JSON.stringify(alias.args),
          };
        }
      }
      if (!tool) {
        // A withheld tool whose server is gone says so (C88)
        const gone = cliWithheldRefusal(toolCall.name, false);
        if (gone) {
          recordCliDecision(
            toolCall,
            {
              verdict: {
                decision: "deny",
                by: "system",
                source: "withheld",
                reason: gone,
              },
            },
            { approved: false, denialMessage: gone },
          );
        }
        throw new Error(
          gone ??
            unknownToolResult(
              toolCall.name,
              availableTools.map((t) => t.name),
            ),
        );
      }

      // Some models send an array, boolean or number as a string, or an
      // object where text is taken: the check is given what the tool gets
      const coerced = readArgsForTool(toolCall.arguments, tool.parameters);
      const { repairs } = coerced;
      // A near shape with one meaning (MultiEdit's one edit at the top level,
      // or an edit key spelled as another tool spells it) is read as that
      // meaning before the required-parameter check
      const args = tool.normalizeArgs
        ? tool.normalizeArgs(coerced.args ?? {})
        : coerced.args;
      recoveries.push(
        ...argumentTypeRecoveries(repairs),
        ...argumentShapeRecoveries(coerced.args, args),
      );
      validateToolCallArgsPresent({ ...toolCall, arguments: args }, tool);

      const preprocessedCall: PreprocessedToolCall = {
        ...toolCall,
        arguments: args,
        ...(repairs.length > 0 ? { argRepairs: repairs } : {}),
        ...(recoveries.length > 0 ? { recoveries } : {}),
        tool,
      };

      if (tool.preprocess) {
        logger.debug("Preprocessing tool call args", {
          name: toolCall.name,
          arguments: toolCall.arguments,
        });
        const preprocessed = await tool.preprocess(args);
        preprocessedCall.preprocessResult = preprocessed;
      }

      preprocessedCalls.push(preprocessedCall);
    } catch (error) {
      // Notify the UI about the tool start, even though it failed
      callbacks?.onToolStart?.(toolCall.name, toolCall.arguments, toolCall.id);

      const errorReason =
        error instanceof ContinueError
          ? error.reason
          : ContinueErrorReason.Unknown;

      const errorMessage =
        error instanceof Error ? error.message : String(error);

      logger.error("Invalid tool call", {
        name: toolCall.name,
        error: errorMessage,
      });

      const duration = Date.now() - startTime;
      telemetryService.logToolResult({
        toolName: toolCall.name,
        success: false,
        durationMs: duration,
        error: errorMessage,
        errorReason,
        // modelName, TODO
      });
      // Add error to chat history
      errorChatEntries.push({
        role: "tool",
        tool_call_id: toolCall.id,
        content: errorMessage,
      });

      // Notify about the error
      callbacks?.onToolError?.(errorMessage, toolCall.name, toolCall.id);
    }
  }

  return { preprocessedCalls, errorChatEntries };
}

/**
 * Loop mode: an item at 80% of a limit of its own is told so at the end of the
 * last tool result of the batch, which leaves the system prompt and the cached
 * prefix as they were (plans/loop-budgets.md).
 */
export function appendItemBudgetNote(entries: ToolResultWithStatus[]): void {
  const last = entries.at(-1);
  if (!last || typeof last.content !== "string") return;
  const note = itemBudgetNoteNow();
  if (!note) return;
  last.content = `${last.content}\n\n${note}`;
  try {
    services.chatHistory.addToolResult(
      last.tool_call_id,
      last.content,
      last.status,
    );
  } catch {}
}

/** A call the person stopped before it started: said, and not run. */
function cancelIfStopped(
  signal: AbortSignal | undefined,
  call: PreprocessedToolCall,
  entries: Map<number, ToolResultWithStatus>,
  index: number,
  callbacks?: StreamCallbacks,
): boolean {
  if (!signal?.aborted) return false;
  const content = "Not run: the person stopped the turn.";
  entries.set(index, {
    role: "tool",
    tool_call_id: call.id,
    content,
    status: "canceled",
  });
  callbacks?.onToolResult?.(content, call.name, "canceled", call.id);
  try {
    services.chatHistory.addToolResult(call.id, content, "canceled");
  } catch {}
  return true;
}

/**
 * Executes preprocessed tool calls, handling permissions and results
 * @param preprocessedCalls - The preprocessed tool calls ready for execution
 * @param callbacks - Optional callbacks for notifying of events
 * @returns - Chat history entries with tool results and status information
 */
// eslint-disable-next-line max-statements
export async function executeStreamedToolCalls(
  preprocessedCalls: PreprocessedToolCall[],
  callbacks?: StreamCallbacks,
  isHeadless?: boolean,
  /** The turn's signal, handed to each tool run so it can stop on cancel. */
  abortSignal?: AbortSignal,
  run: ToolRun = {},
): Promise<{
  hasRejection: boolean;
  chatHistoryEntries: ToolResultWithStatus[];
}> {
  // Strategy: queue permissions (preserve order), then run approved tools in parallel.
  // If any permission is rejected, cancel the remaining tools in this batch.
  //
  // NOTE: parallelToolCallCount is passed to each tool so they can divide their
  // output limits accordingly to avoid context overflow. Bash/Read do this for now
  const parallelToolCallCount = preprocessedCalls.length;

  type IndexedCall = { index: number; call: PreprocessedToolCall };
  const indexedCalls: IndexedCall[] = preprocessedCalls.map((call, index) => ({
    index,
    call,
  }));

  const entriesByIndex = new Map<number, ToolResultWithStatus>();
  const execPromises: Promise<void>[] = [];

  let hasRejection = false;

  // Loop mode refuses a call repeated too often in one item's run
  const loopRepeat = loopRepeatGuard(preprocessedCalls.map((c) => c.id));

  // Permission phase (sequential)
  for (const { index, call: originalCall } of indexedCalls) {
    // Do not cancel subsequent tools after a rejection; handle each independently

    // PreToolUse hooks may replace the arguments, so the call can change.
    let call = originalCall;

    // Stop: nothing that has not started is checked, asked about or run
    if (cancelIfStopped(abortSignal, call, entriesByIndex, index, callbacks)) {
      continue;
    }

    try {
      // A run ended at the question cap by an earlier call runs nothing more
      const repeated = loopRunEndedResult(call) ?? loopRepeat.check(call);
      if (repeated) {
        callbacks?.onToolStart?.(call.name, call.arguments, call.id);
        entriesByIndex.set(index, {
          role: "tool",
          tool_call_id: call.id,
          content: repeated,
          status: "canceled",
        });
        callbacks?.onToolResult?.(repeated, call.name, "canceled", call.id);
        try {
          services.chatHistory.addToolResult(call.id, repeated, "canceled");
        } catch {}
        continue;
      }

      logger.debug("Checking tool permissions", {
        name: call.name,
        arguments: call.arguments,
      });

      // Notify tool start before permission check to display in UI fallbacks
      callbacks?.onToolStart?.(call.name, call.arguments, call.id);

      // PreToolUse hooks run before the permission check, so it sees the final
      // arguments. A blocked call goes back to the model with the hook's
      // reason and is not a rejection: in headless mode a rejection ends the
      // run, but a hook's refusal is information the model can act on.
      const hookOutcome = await runPreToolUseHooks(call);
      if (hookOutcome.blockedReason) {
        const blockedEntry: ToolResultWithStatus = {
          role: "tool",
          tool_call_id: call.id,
          content: `Blocked by a hook: ${hookOutcome.blockedReason}`,
          status: "canceled",
        };
        entriesByIndex.set(index, blockedEntry);
        callbacks?.onToolResult?.(
          String(blockedEntry.content),
          call.name,
          "canceled",
          call.id,
        );
        try {
          services.chatHistory.addToolResult(
            call.id,
            String(blockedEntry.content),
            "canceled",
          );
        } catch {}
        continue;
      }
      // The same call when no hook changed it
      call = noteHookRewrite(originalCall, hookOutcome.call);

      // Check tool permissions using helper
      const permissionState =
        await serviceContainer.get<ToolPermissionServiceState>(
          SERVICE_NAMES.TOOL_PERMISSIONS,
        );
      const permissionResult = await checkToolPermissionApproval(
        permissionState.permissions,
        call,
        callbacks,
        isHeadless,
        hookOutcome.decision,
      );

      if (!permissionResult.approved) {
        // Permission denied: create entry with canceled status
        const denialReason = permissionResult.denialReason || "user";
        const deniedMessage = withRepeatedRefusalNote(
          deniedToolMessage(
            call.name,
            denialReason,
            permissionResult.denialMessage,
            permissionResult.denialSource,
          ),
          denialReason,
          call,
        );

        const deniedEntry: ToolResultWithStatus = {
          role: "tool",
          tool_call_id: call.id,
          content: deniedMessage,
          status: "canceled",
        };
        entriesByIndex.set(index, deniedEntry);
        recordCliOutcome(call, { ran: false, error: deniedMessage });
        callbacks?.onToolResult?.(
          String(deniedEntry.content),
          call.name,
          "canceled",
          call.id,
        );
        // Immediate service update for UI feedback
        try {
          services.chatHistory.addToolResult(
            call.id,
            String(deniedEntry.content),
            "canceled",
          );
        } catch {}
        // A call Loop mode held is not a refusal: the item goes on without it
        if (denialReason !== "loop") hasRejection = true;
        // Remaining items will be auto-cancelled in subsequent iterations
        continue;
      }

      // Stopped while the check or the question was open
      if (
        cancelIfStopped(abortSignal, call, entriesByIndex, index, callbacks)
      ) {
        continue;
      }

      // Immediately mark as calling for instant UI feedback
      try {
        services.chatHistory.updateToolStatus(call.id, "calling");
      } catch {}

      // Start execution immediately for approved calls. `call` can be
      // reassigned by the loop, so the closure takes the value it has now.
      const approvedCall = call;
      execPromises.push(
        (async () => {
          try {
            logger.debug("Executing tool", {
              name: approvedCall.name,
              arguments: approvedCall.arguments,
            });

            const startedAt = Date.now();
            const rawResult = await executeToolCall(approvedCall, {
              parallelToolCallCount,
              abortSignal,
              onToolPermissionRequest: callbacks?.onToolPermissionRequest,
              ...(run.sessionId ? { sessionId: run.sessionId } : {}),
            });
            // Output that reads like instructions to the agent gets the same
            // notice the IDE puts in front of it (plans/prompt-injection.md P5).
            // A Read the history already holds may become a note or diff.
            const checked = checkedResult(approvedCall, rawResult, run);
            const toolResult = await runPostToolUseHooks(
              approvedCall,
              checked.content,
            );
            noteCliToolResult(approvedCall, approvedCall.tool?.mcpServer);
            // A command that exited non-zero with nothing on stderr returns
            // normally, so its code comes from the tool's own note
            const bashEnd = takeBashEnd(approvedCall.id);
            recordCliOutcome(approvedCall, {
              ran: true,
              durMs: Date.now() - startedAt,
              ...(bashEnd
                ? {
                    ...(bashEnd.exit === undefined
                      ? {}
                      : { exit: bashEnd.exit }),
                    ...(bashEnd.signal ? { signal: bashEnd.signal } : {}),
                    ...(bashEnd.timedOut ? { timedOut: true as const } : {}),
                    ...(bashEnd.exit === 0
                      ? {}
                      : {
                          error: bashEnd.timedOut
                            ? "timed out"
                            : bashEnd.exit === undefined
                              ? `ended by ${bashEnd.signal ?? "a signal"}`
                              : `exited with code ${bashEnd.exit}`,
                        }),
                  }
                : {}),
              output: typeof toolResult === "string" ? toolResult : undefined,
            });
            const entry: ToolResultWithStatus = {
              role: "tool",
              tool_call_id: approvedCall.id,
              content: toolResult,
              status: "done",
              readDedup: checked.readDedup,
            };
            entriesByIndex.set(index, entry);
            callbacks?.onToolResult?.(
              toolResult,
              approvedCall.name,
              "done",
              approvedCall.id,
            );
            // Immediate service update for UI feedback
            try {
              services.chatHistory.addToolResult(
                approvedCall.id,
                String(toolResult),
                "done",
                checked.readDedup,
              );
            } catch {}
          } catch (error) {
            const errorMessage = `Error executing tool ${approvedCall.name}: ${
              error instanceof Error ? error.message : String(error)
            }`;
            logger.error("Tool execution failed", {
              name: approvedCall.name,
              error: errorMessage,
            });
            // The real code when a command chose one; 1 for any other failure
            const failedEnd = takeBashEnd(approvedCall.id);
            recordCliOutcome(approvedCall, {
              ran: true,
              // A signal has no code, so none is made up for it
              ...(failedEnd?.signal && failedEnd.exit === undefined
                ? {}
                : { exit: failedEnd?.exit ?? 1 }),
              ...(failedEnd?.signal ? { signal: failedEnd.signal } : {}),
              ...(failedEnd?.timedOut ? { timedOut: true as const } : {}),
              error: errorMessage,
            });
            await runPostToolUseFailureHooks(approvedCall, errorMessage);
            entriesByIndex.set(index, {
              role: "tool",
              tool_call_id: approvedCall.id,
              content: errorMessage,
              status: "errored",
            });
            callbacks?.onToolError?.(
              errorMessage,
              approvedCall.name,
              approvedCall.id,
            );
            // Immediate service update for UI feedback
            try {
              services.chatHistory.addToolResult(
                approvedCall.id,
                errorMessage as string,
                "errored",
              );
            } catch {}
          }
        })(),
      );
    } catch (error) {
      const errorMessage = `Error checking permissions for ${call.name}: ${
        error instanceof Error ? error.message : String(error)
      }`;
      logger.error("Permission check failed", {
        name: call.name,
        error: errorMessage,
      });
      entriesByIndex.set(index, {
        role: "tool",
        tool_call_id: call.id,
        content: errorMessage,
        status: "errored",
      });
      callbacks?.onToolError?.(errorMessage, call.name, call.id);
      // Treat permission errors like execution errors but do not stop the batch
      try {
        services.chatHistory.addToolResult(
          call.id,
          errorMessage as string,
          "errored",
        );
      } catch {}
    }
  }

  await Promise.all(execPromises);

  // Assemble final entries in original order
  const chatHistoryEntries: ToolResultWithStatus[] = preprocessedCalls
    .map((_, index) => entriesByIndex.get(index))
    .filter((e): e is ToolResultWithStatus => !!e);

  appendItemBudgetNote(chatHistoryEntries);

  return {
    hasRejection,
    chatHistoryEntries,
  };
}
