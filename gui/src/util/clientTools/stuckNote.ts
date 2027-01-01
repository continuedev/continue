import type { ChatHistoryItem, ContextItem, ToolCall } from "core";
import {
  appendStuckNoteToResult,
  stuckNoteForGuiCall,
} from "core/util/stuckNoteGui";

/**
 * Put the same L1 stuck note on a client-side tool result that core writes
 * for a `tools/call`. The live history does not yet hold this call's result.
 */
export function withClientStuckNote(
  history: ChatHistoryItem[],
  toolCall: ToolCall,
  contextItems: ContextItem[],
  failed: boolean,
): ContextItem[] {
  try {
    const text = contextItems.map((item) => item.content ?? "").join("\n");
    const note = stuckNoteForGuiCall(history, toolCall, text, failed);
    if (!note) return contextItems;
    return (
      appendStuckNoteToResult({ contextItems }, note).contextItems ??
      contextItems
    );
  } catch {
    // a stuck note must not fail the tool call
    return contextItems;
  }
}
