/**
 * Convenience functions for firing hook events from integration points.
 *
 * These functions build the hook input with common fields and delegate
 * to the HookService. They are safe to call even if the HookService
 * is not yet initialized (they return no-op results).
 */

import { services } from "../services/index.js";
import { getCurrentSession } from "../session.js";
import { logger } from "../util/logger.js";
import { userNotice } from "../util/userNotice.js";

import { projectHooksChangedSinceLoad } from "./hookConfig.js";
import { BLOCKING_EVENTS, HOOKS_NOT_RUN } from "./types.js";
import type {
  HookEventResult,
  HookInput,
  NotificationInput,
  PostToolUseFailureInput,
  PermissionRequestInput,
  PostToolUseInput,
  PreCompactInput,
  PreToolUseInput,
  SessionEndInput,
  SessionEndReason,
  SessionStartInput,
  SessionStartSource,
  StopInput,
  SubagentStartInput,
  SubagentStopInput,
  UserPromptSubmitInput,
} from "./types.js";

const NOOP_RESULT: HookEventResult = { blocked: false, results: [] };

function getCommonFields(): {
  session_id: string;
  transcript_path: string;
  cwd: string;
  permission_mode?: string;
  timestamp: string;
  model?: string;
} {
  const timestamp = new Date().toISOString();
  try {
    const session = getCurrentSession();
    const permissionMode = services.toolPermissions?.isReady()
      ? services.toolPermissions.getState().currentMode
      : undefined;

    return {
      session_id: session.sessionId,
      transcript_path: "", // We don't have a transcript file like Claude Code
      cwd: process.cwd(),
      permission_mode: permissionMode,
      timestamp,
      model: activeModelId(),
    };
  } catch {
    return {
      session_id: "",
      transcript_path: "",
      cwd: process.cwd(),
      timestamp,
    };
  }
}

/** The active model's API id, or undefined before one is chosen. */
function activeModelId(): string | undefined {
  try {
    return services.model?.getModelId()?.model;
  } catch {
    return undefined;
  }
}

function isHookServiceReady(): boolean {
  try {
    return services.hooks?.isReady() ?? false;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Project hooks are checked again before every event (ROADMAP DS6)
// ---------------------------------------------------------------------------

/** The lock generation the service's loaded hooks were last matched to. */
let syncedGeneration: number | undefined;
/** The last reload left the project's hooks out because they had changed. */
let projectHooksDropped = false;
/** The changed content the person was last told about, until it is settled. */
let noticedContent: string | undefined;
let noticeCount = 0;

/** For tests. */
export function resetProjectHooksSync(): void {
  syncedGeneration = undefined;
  projectHooksDropped = false;
  noticedContent = undefined;
  noticeCount = 0;
}

/** The folder the hook service loaded its settings for. */
function hookServiceCwd(): string {
  try {
    return services.hooks.getCommonFields("", "").cwd || process.cwd();
  } catch {
    return process.cwd();
  }
}

/** True with `--safe` or `disableAllHooks`: nothing runs, so nothing to check. */
function hooksSwitchedOff(): boolean {
  try {
    return services.hooks.getState().disabled === true;
  } catch {
    return false;
  }
}

/**
 * Fire an event, after checking that the project's hooks and the scripts they
 * run are still what was trusted when they were loaded. The service keeps the
 * loaded hooks for the whole session, so without this a script edited after
 * the start, by the agent or by a `git pull`, would run on the old trust.
 *
 * When they differ the service reloads: that drops the project's hooks unless
 * the new content has been trusted in the meantime (`continuous hooks trust`),
 * and keeps the user's own. While they still differ, an event that can block
 * is blocked without running anything, and other events run the user's hooks
 * only. Putting the trusted content back ends it.
 */
async function fireChecked(input: HookInput): Promise<HookEventResult> {
  if (hooksSwitchedOff()) return services.hooks.fireEvent(input);

  const cwd = hookServiceCwd();
  const canBlock = BLOCKING_EVENTS.includes(input.hook_event_name);
  let check = projectHooksChangedSinceLoad(cwd);
  syncedGeneration ??= check.generation;
  if (
    check.changed ||
    projectHooksDropped ||
    check.generation !== syncedGeneration
  ) {
    try {
      await services.hooks.reloadConfig();
    } catch (error) {
      // The service may still hold hooks that are no longer trusted.
      logger.warn("Could not reload hooks after a change:", error);
      const detail = error instanceof Error ? error.message : String(error);
      const lead =
        input.hook_event_name === "UserPromptSubmit" ? `${HOOKS_NOT_RUN} ` : "";
      return canBlock
        ? {
            blocked: true,
            blockReason: `${lead}Hooks changed and could not be reloaded (${detail}). The action was blocked because hooks fail closed. Fix the hook settings files, or start with --safe to run without hooks.`,
            results: [],
          }
        : NOOP_RESULT;
    }
    check = projectHooksChangedSinceLoad(cwd);
    syncedGeneration = check.generation;
    projectHooksDropped = check.changed;
  }
  if (!check.changed) {
    noticedContent = undefined;
    return services.hooks.fireEvent(input);
  }

  const where = check.files.length
    ? ` (${check.files.join(", ")}, or a script run from there)`
    : "";
  const scripts = check.scripts.length
    ? ` Changed script files: ${check.scripts.join(", ")}. If a hook writes one of them itself, have it write outside the project instead.`
    : "";
  const settle =
    "put the trusted content back, or review the change with `continuous hooks` and accept it with `continuous hooks trust`";
  if (noticedContent !== check.content) {
    noticedContent = check.content;
    userNotice(
      `This project's hooks changed after they were trusted${where}, so they are not running, and tool calls and prompts are blocked until that is settled. To settle it, ${settle}. If the hooks were removed on purpose, start a new session.${scripts}`,
      `project-hooks-changed:${cwd}:${++noticeCount}`,
    );
  }
  if (!canBlock) return services.hooks.fireEvent(input);
  // A prompt's reason is read by the person, any other by the model.
  const blockReason =
    input.hook_event_name === "UserPromptSubmit"
      ? `${HOOKS_NOT_RUN} This project's hooks changed since they were trusted${where}, and prompts are held because hooks fail closed. To go on, ${settle} (from another terminal), then send your message. If the hooks were removed on purpose, start a new session.${scripts}`
      : `This project's hooks changed since they were trusted${where}. They were not run, and the action was blocked because hooks fail closed. Calling again will not help: the person has to ${settle}.${scripts}`;
  return { blocked: true, blockReason, results: [] };
}

// ---------------------------------------------------------------------------
// Tool events
// ---------------------------------------------------------------------------

export async function firePreToolUse(
  toolName: string,
  toolInput: unknown,
  toolUseId: string,
  server?: string,
): Promise<HookEventResult> {
  if (!isHookServiceReady()) return NOOP_RESULT;

  const input: PreToolUseInput = {
    ...getCommonFields(),
    hook_event_name: "PreToolUse",
    tool_name: toolName,
    tool_input: toolInput,
    ...(server ? { server } : {}),
    tool_use_id: toolUseId,
  };

  return fireChecked(input);
}

export async function firePostToolUse(
  toolName: string,
  toolInput: unknown,
  toolResponse: unknown,
  toolUseId: string,
  server?: string,
): Promise<HookEventResult> {
  if (!isHookServiceReady()) return NOOP_RESULT;

  const input: PostToolUseInput = {
    ...getCommonFields(),
    hook_event_name: "PostToolUse",
    tool_name: toolName,
    tool_input: toolInput,
    ...(server ? { server } : {}),
    tool_response: toolResponse,
    tool_use_id: toolUseId,
  };

  return fireChecked(input);
}

export async function firePostToolUseFailure(
  toolName: string,
  toolInput: unknown,
  toolUseId: string,
  error: string,
  options: { isInterrupt?: boolean; server?: string } = {},
): Promise<HookEventResult> {
  if (!isHookServiceReady()) return NOOP_RESULT;

  const input: PostToolUseFailureInput = {
    ...getCommonFields(),
    hook_event_name: "PostToolUseFailure",
    tool_name: toolName,
    tool_input: toolInput,
    ...(options.server ? { server: options.server } : {}),
    tool_use_id: toolUseId,
    error,
    is_interrupt: options.isInterrupt,
  };

  return fireChecked(input);
}

// ---------------------------------------------------------------------------
// Lifecycle events
// ---------------------------------------------------------------------------

export async function fireUserPromptSubmit(
  prompt: string,
): Promise<HookEventResult> {
  if (!isHookServiceReady()) return NOOP_RESULT;

  const input: UserPromptSubmitInput = {
    ...getCommonFields(),
    hook_event_name: "UserPromptSubmit",
    prompt,
  };

  return fireChecked(input);
}

export async function fireSessionStart(
  source: SessionStartSource,
  model?: string,
): Promise<HookEventResult> {
  if (!isHookServiceReady()) return NOOP_RESULT;

  const input: SessionStartInput = {
    ...getCommonFields(),
    hook_event_name: "SessionStart",
    source,
    ...(model ? { model } : {}),
  };

  return fireChecked(input);
}

export async function fireSessionEnd(
  reason: SessionEndReason,
): Promise<HookEventResult> {
  if (!isHookServiceReady()) return NOOP_RESULT;

  const input: SessionEndInput = {
    ...getCommonFields(),
    hook_event_name: "SessionEnd",
    reason,
  };

  return fireChecked(input);
}

export async function fireStop(
  lastAssistantMessage?: string,
  stopHookActive = false,
): Promise<HookEventResult> {
  if (!isHookServiceReady()) return NOOP_RESULT;

  const input: StopInput = {
    ...getCommonFields(),
    hook_event_name: "Stop",
    stop_hook_active: stopHookActive,
    last_assistant_message: lastAssistantMessage,
  };

  return fireChecked(input);
}

// ---------------------------------------------------------------------------
// Permission request event
// ---------------------------------------------------------------------------

export async function firePermissionRequest(
  toolName: string,
  toolInput: unknown,
  server?: string,
): Promise<HookEventResult> {
  if (!isHookServiceReady()) return NOOP_RESULT;

  const input: PermissionRequestInput = {
    ...getCommonFields(),
    hook_event_name: "PermissionRequest",
    tool_name: toolName,
    tool_input: toolInput,
    ...(server ? { server } : {}),
  };

  return fireChecked(input);
}

// ---------------------------------------------------------------------------
// Notification event
// ---------------------------------------------------------------------------

export async function fireNotification(
  message: string,
  notificationType: string,
  title?: string,
): Promise<HookEventResult> {
  if (!isHookServiceReady()) return NOOP_RESULT;

  const input: NotificationInput = {
    ...getCommonFields(),
    hook_event_name: "Notification",
    message,
    title,
    notification_type: notificationType,
  };

  return fireChecked(input);
}

// ---------------------------------------------------------------------------
// Compaction event
// ---------------------------------------------------------------------------

export async function firePreCompact(
  trigger: "manual" | "auto",
  customInstructions: string | null = null,
): Promise<HookEventResult> {
  if (!isHookServiceReady()) return NOOP_RESULT;

  const input: PreCompactInput = {
    ...getCommonFields(),
    hook_event_name: "PreCompact",
    trigger,
    custom_instructions: customInstructions,
  };

  return fireChecked(input);
}

// ---------------------------------------------------------------------------
// Subagent events
//
// Inputs follow Claude Code's SubagentStart and SubagentStop events
// (https://code.claude.com/docs/en/hooks#subagentstart and #subagentstop).
// SubagentStart cannot block a run; it can add context for the subagent.
// SubagentStop can keep the subagent running: exit 2 or `decision: "block"`
// with a reason, or `additionalContext`.
// ---------------------------------------------------------------------------

export async function fireSubagentStart(
  agentId: string,
  agentType: string,
): Promise<HookEventResult> {
  if (!isHookServiceReady()) return NOOP_RESULT;

  const input: SubagentStartInput = {
    ...getCommonFields(),
    hook_event_name: "SubagentStart",
    agent_id: agentId,
    agent_type: agentType,
  };

  return fireChecked(input);
}

export async function fireSubagentStop(options: {
  agentId: string;
  agentType: string;
  stopHookActive: boolean;
  lastAssistantMessage?: string;
}): Promise<HookEventResult> {
  if (!isHookServiceReady()) return NOOP_RESULT;

  const input: SubagentStopInput = {
    ...getCommonFields(),
    hook_event_name: "SubagentStop",
    stop_hook_active: options.stopHookActive,
    agent_id: options.agentId,
    // Subagent runs are not written to a transcript file of their own.
    agent_transcript_path: "",
    agent_type: options.agentType,
    last_assistant_message: options.lastAssistantMessage,
  };

  return fireChecked(input);
}
