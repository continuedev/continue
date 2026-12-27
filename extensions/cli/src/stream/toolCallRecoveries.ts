/** Where the record of what was repaired in a tool call is kept. */

import type { ChatHistoryItem, ToolCallRecovery } from "core/index.js";
import { hookRecovery, withRecoveries } from "core/tools/callRecovery.js";

import { services } from "../services/index.js";
import type { PreprocessedToolCall } from "../tools/types.js";

/** What was repaired, kept on each call's state for the line under it. */
export function keepRecoveries(
  calls: { id: string; recoveries?: ToolCallRecovery[] }[],
  ctx: {
    useService: boolean;
    chatHistorySvc: typeof services.chatHistory;
    chatHistory: ChatHistoryItem[];
  },
): void {
  for (const { id, recoveries } of calls) {
    if (!recoveries) continue;
    if (ctx.useService) {
      ctx.chatHistorySvc.recordToolCallRecoveries(id, recoveries);
    } else {
      const state = ctx.chatHistory
        .flatMap((item) => item.toolCallStates ?? [])
        .find((ts) => ts.toolCallId === id);
      if (state) state.recoveries = recoveries;
    }
  }
}

/**
 * The call the PreToolUse hooks left, noted as rewritten when its arguments
 * differ. The record also goes on the caller's call, for a history kept
 * without the service.
 */
export function noteHookRewrite(
  original: PreprocessedToolCall,
  next: PreprocessedToolCall,
): PreprocessedToolCall {
  // No hook changed the call
  if (next === original) return next;
  const rewrite = hookRecovery(original.arguments, next.arguments);
  if (rewrite.length === 0) return next;
  const recoveries = withRecoveries(original.recoveries, rewrite);
  original.recoveries = recoveries;
  // Before the permission prompt, which is for the changed arguments
  try {
    services.chatHistory.recordToolCallRecoveries(next.id, recoveries);
  } catch {}
  return { ...next, recoveries };
}
