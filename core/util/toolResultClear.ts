import type { ChatMessage, ToolResultChatMessage } from "..";
import {
  CONTEXT_THRESHOLDS,
  type ContextClass,
  type ContextLimits,
} from "../llm/contextThresholds";
import { isMaskedToolResult } from "./contextAgeing";
import { callLabel, RESULT_ID_METADATA_KEY, resultId } from "./historyIndex";
import { isSummaryMessage } from "./summaryMessage";
import { stubKeepingRuleNotes } from "./staticCarry";
import { isTaskPlanBlockText } from "./taskPlan";

/**
 * Pre-summary clearing of old tool results (the prepare-to-force band).
 *
 * Coding-agent context is dominated by tool output. After the prompt has
 * reached the prepare mark and before it reaches force, older large tool
 * results can be sent as a one-line placeholder that names the existing
 * recall id. The saved session keeps the full unmodified history, so
 * `recall` and `search_history` still return the original. The current tool
 * round and the planned verbatim tail stay as they were. Clearing is not a
 * substitute for compacting at force, and core prune stays the safety net
 * after this pass.
 *
 * Pure: no I/O, no clock. The input list and its messages are not modified.
 * Plain TypeScript with no node imports: the GUI, core and the CLI share it.
 */

/** A result shorter than this is not worth a placeholder. */
export const CLEAR_MIN_RESULT_CHARS = 600;

/** Marks a cleared message, in `metadata` and at the start of the placeholder. */
export const CLEAR_STUB_PREFIX = "[tool result cleared";
export const CLEAR_METADATA_KEY = "clearedResult";

/** The name the placeholder uses for the tool that returns the original. */
export const CLEAR_RECALL_TOOL_NAME = "recall";

export interface ClearedResult {
  /** The recall id written in the placeholder (`rN`). */
  id: string;
  toolCallId: string;
  toolName: string | undefined;
  /** Index of the message in the input list. */
  index: number;
  originalChars: number;
}

export interface ClearOutcome {
  /** A new list; the input list and its messages are not modified. */
  messages: ChatMessage[];
  cleared: ClearedResult[];
}

export interface ClearOldToolResultsOptions {
  /** Token count of one message, the same count compile uses. */
  tokensOf: (message: ChatMessage) => number;
  /** Verbatim tail budget: min(tailShare of the window, tailMaxTokens). */
  tailBudget: number;
  /** Results shorter than this stay. Default CLEAR_MIN_RESULT_CHARS. */
  minChars?: number;
}

/**
 * True when `total` is in the prepare-to-force band: at or past prepare,
 * still below force. At force the loop compact or core prune runs instead.
 */
export function inPreSummaryBand(
  total: number,
  limits: Pick<ContextLimits, "prepareAt" | "forceAt">,
): boolean {
  return total >= limits.prepareAt && total < limits.forceAt;
}

/** The verbatim tail's budget for this window and class. */
export function plannedTailBudget(
  window: number,
  contextClass: ContextClass,
): number {
  const shares = CONTEXT_THRESHOLDS[contextClass];
  return Math.min(Math.floor(window * shares.tailShare), shares.tailMaxTokens);
}

export function isClearedToolResult(message: ChatMessage): boolean {
  return (
    message.role === "tool" &&
    (message.metadata?.[CLEAR_METADATA_KEY] !== undefined ||
      message.content.startsWith(CLEAR_STUB_PREFIX))
  );
}

/**
 * Stamp a fallback `rN` on tool results that have none, counting tool
 * results in this list from 1. A message that already carries a saved-session
 * id keeps it.
 *
 * After a compaction the request starts at the summary, so the first tool
 * result in the list is not `r1` of the saved session. Fallback ids are
 * therefore filled only when the list has no summary: otherwise a result
 * without a stamped id is left whole rather than named with the wrong id.
 */
export function withFallbackResultIds(
  messages: readonly ChatMessage[],
): ChatMessage[] {
  if (messages.some((m) => isSummaryMessage(m))) {
    return messages as ChatMessage[];
  }
  let ordinal = 0;
  let changed = false;
  const out = messages.map((m) => {
    if (m.role !== "tool") return m;
    ordinal++;
    const existing = m.metadata?.[RESULT_ID_METADATA_KEY];
    if (typeof existing === "string" && existing) return m;
    changed = true;
    return {
      ...m,
      metadata: { ...m.metadata, [RESULT_ID_METADATA_KEY]: resultId(ordinal) },
    };
  });
  return changed ? out : (messages as ChatMessage[]);
}

function stampedId(message: ChatMessage): string | undefined {
  const id = message.metadata?.[RESULT_ID_METADATA_KEY];
  return typeof id === "string" && id ? id : undefined;
}

interface CallInfo {
  name: string;
  arguments: string | undefined;
}

function callsById(messages: readonly ChatMessage[]): Map<string, CallInfo> {
  const calls = new Map<string, CallInfo>();
  for (const m of messages) {
    if (m.role !== "assistant") continue;
    for (const call of m.toolCalls ?? []) {
      if (call.id && call.function?.name) {
        calls.set(call.id, {
          name: call.function.name,
          arguments: call.function.arguments,
        });
      }
    }
  }
  return calls;
}

/** Placeholder text: one line, fixed wording, names the recall id. */
export function clearedPlaceholder(
  id: string,
  label: string | undefined,
  chars: number,
): string {
  const what = `${CLEAR_STUB_PREFIX}: ${label ?? "unknown tool"}, ${chars} chars`;
  return `${what}. Call ${CLEAR_RECALL_TOOL_NAME} with id ${id} for the full text]`;
}

/**
 * For each item: no tool result at or after it answers a call before it.
 * A tail or a clear must not start in the middle of an open call.
 */
function uncrossed(messages: readonly ChatMessage[]): boolean[] {
  const callAt = new Map<string, number>();
  const delta = new Array<number>(messages.length + 1).fill(0);
  messages.forEach((message, j) => {
    if (message.role === "assistant") {
      for (const call of message.toolCalls ?? []) {
        if (call.id) callAt.set(call.id, j);
      }
    } else if (message.role === "tool") {
      const c = callAt.get(message.toolCallId);
      if (c !== undefined && c + 1 <= j) {
        delta[c + 1] += 1;
        delta[j + 1] -= 1;
      }
    }
  });
  let blocked = 0;
  return messages.map((_, i) => {
    blocked += delta[i];
    return blocked === 0;
  });
}

/**
 * Where a planned tail may start: a user turn, or an assistant message right
 * after a tool result, that no later tool result reaches back across.
 */
export function messageRoundBoundaries(
  messages: readonly ChatMessage[],
): boolean[] {
  const open = uncrossed(messages);
  return messages.map((message, i) => {
    if (!open[i]) return false;
    if (message.role === "user") return true;
    return message.role === "assistant" && messages[i - 1]?.role === "tool";
  });
}

/**
 * The earliest round boundary whose suffix fits in `budget`, or the last
 * boundary when even that does not fit. 0 when the whole list fits, so
 * nothing is outside the planned tail.
 */
export function plannedTailStart(
  messages: readonly ChatMessage[],
  tokensOf: (message: ChatMessage) => number,
  budget: number,
): number {
  if (messages.length === 0) return 0;
  const spanStart = isSummaryMessage(messages[0]) ? 1 : 0;
  const tokens = messages.map(tokensOf);
  const suffixFrom = (start: number) => {
    let sum = 0;
    for (let i = start; i < messages.length; i++) sum += tokens[i];
    return sum;
  };
  if (suffixFrom(spanStart) <= budget) return 0;

  const boundary = messageRoundBoundaries(messages);
  let suffix = 0;
  let chosen: number | undefined;
  for (let i = messages.length - 1; i > spanStart; i--) {
    suffix += tokens[i];
    if (!boundary[i]) continue;
    if (suffix > budget && chosen !== undefined) break;
    chosen = i;
  }
  return chosen ?? 0;
}

/**
 * Start of the trailing tool round: the last assistant message that still
 * has tool calls, when the request ends with that call or its results.
 * `messages.length` when the request does not end in a tool round.
 */
export function currentToolRoundStart(
  messages: readonly ChatMessage[],
): number {
  let i = messages.length - 1;
  const last = messages[i];
  if (
    last?.role === "user" &&
    typeof last.content === "string" &&
    isTaskPlanBlockText(last.content)
  ) {
    i--;
  }
  if (i < 0) return messages.length;
  if (messages[i].role === "tool") {
    while (i >= 0 && messages[i].role === "tool") i--;
    if (i >= 0 && messages[i].role === "assistant") return i;
    return i + 1;
  }
  if (
    messages[i].role === "assistant" &&
    (messages[i] as { toolCalls?: unknown[] }).toolCalls?.length
  ) {
    return i;
  }
  return messages.length;
}

/** Index of the last user message that is not the task-list tail, or -1. */
export function lastProtectedUserIndex(
  messages: readonly ChatMessage[],
): number {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role !== "user") continue;
    if (typeof m.content === "string" && isTaskPlanBlockText(m.content)) {
      continue;
    }
    return i;
  }
  return -1;
}

interface ToolBatch {
  assistantIndex: number;
  callIds: string[];
  resultIndexes: number[];
  open: boolean;
}

/** Parallel tool-call batches: one assistant message and the results that answer it. */
function toolBatches(messages: readonly ChatMessage[]): ToolBatch[] {
  const resultAt = new Map<string, number>();
  messages.forEach((m, i) => {
    if (m.role === "tool") resultAt.set(m.toolCallId, i);
  });
  const batches: ToolBatch[] = [];
  messages.forEach((m, i) => {
    if (m.role !== "assistant" || !m.toolCalls?.length) return;
    const callIds = m.toolCalls
      .map((c) => c.id)
      .filter((id): id is string => !!id);
    if (!callIds.length) return;
    const resultIndexes = callIds
      .map((id) => resultAt.get(id))
      .filter((n): n is number => n !== undefined);
    batches.push({
      assistantIndex: i,
      callIds,
      resultIndexes,
      open: resultIndexes.length < callIds.length,
    });
  });
  return batches;
}

function alreadyShort(message: ToolResultChatMessage): boolean {
  return isClearedToolResult(message) || isMaskedToolResult(message);
}

/**
 * Replace older large tool results with a placeholder plus the recall id.
 * Leaves the current tool round, the planned tail, open calls, and every
 * parallel batch that touches those regions untouched. Never drops a
 * message, including the protected last user message.
 */
export function clearOldToolResults(
  messages: readonly ChatMessage[],
  options: ClearOldToolResultsOptions,
): ClearOutcome {
  const minChars = options.minChars ?? CLEAR_MIN_RESULT_CHARS;
  const stamped = withFallbackResultIds(messages);
  const tokensOf = options.tokensOf;
  const tailStart = plannedTailStart(stamped, tokensOf, options.tailBudget);
  const roundStart = currentToolRoundStart(stamped);
  const protectFrom = Math.min(tailStart, roundStart);
  const lastUser = lastProtectedUserIndex(stamped);
  const calls = callsById(stamped);
  const batches = toolBatches(stamped);

  const protectedIndex = new Set<number>();
  if (lastUser >= 0) protectedIndex.add(lastUser);
  for (let i = protectFrom; i < stamped.length; i++) protectedIndex.add(i);

  const skipCall = new Set<string>();
  for (const batch of batches) {
    const touchesProtected =
      batch.open ||
      protectedIndex.has(batch.assistantIndex) ||
      batch.resultIndexes.some((i) => protectedIndex.has(i));
    if (!touchesProtected) continue;
    for (const id of batch.callIds) skipCall.add(id);
  }

  const out: ChatMessage[] = [];
  const cleared: ClearedResult[] = [];
  stamped.forEach((m, index) => {
    if (m.role !== "tool" || skipCall.has(m.toolCallId) || alreadyShort(m)) {
      out.push(m);
      return;
    }
    const chars = m.content.length;
    if (chars < minChars) {
      out.push(m);
      return;
    }
    const id = stampedId(m);
    if (!id) {
      out.push(m);
      return;
    }
    const call = calls.get(m.toolCallId);
    const content = stubKeepingRuleNotes(
      clearedPlaceholder(
        id,
        call ? callLabel(call.name, call.arguments, 60) : undefined,
        chars,
      ),
      m.content,
    );
    out.push({
      ...m,
      content,
      metadata: { ...m.metadata, [CLEAR_METADATA_KEY]: id },
    });
    cleared.push({
      id,
      toolCallId: m.toolCallId,
      toolName: call?.name,
      index,
      originalChars: chars,
    });
  });

  return { messages: out, cleared };
}
