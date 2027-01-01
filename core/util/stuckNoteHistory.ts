import type { ChatHistoryItem, ToolCall } from "../index.js";
import { readAuditSession } from "../tools/permissions/audit/reader.js";
import type { AuditRecord } from "../tools/permissions/audit/record.js";
import { auditToSteps } from "../tools/permissions/audit/steps.js";
import { stuckAgentNoteOf } from "../tools/permissions/audit/stuckAgents.js";
import { looksLikeError } from "./stuckHistory.js";
import { stripStuckNote } from "./stuckNotes.js";
import type { StuckStep } from "./stuckSignals.js";
import {
  appendStuckNoteToResult,
  historyWithToolResult,
  overlayCalls,
  stuckNoteForHistory as stuckNoteForHistoryGui,
  stuckNotesEnabled,
  type RememberedCall,
} from "./stuckNoteGui.js";

export {
  appendStuckNoteToResult,
  historyWithToolResult,
  stuckNotesEnabled,
} from "./stuckNoteGui.js";

/**
 * The note to append to the newest result, or undefined. When the history
 * holds no steps (compacted away, or not kept), `auditSteps` supplies them
 * from the audit trail. The history stays the first source: with steps in it
 * nothing changes.
 */
export function stuckNoteForHistory(
  history: ChatHistoryItem[],
  auditSteps?: () => StuckStep[],
  auditRecords?: () => readonly AuditRecord[],
): string | undefined {
  return stuckNoteForHistoryGui(history, auditSteps, () =>
    otherAgentNote(auditRecords),
  );
}

function otherAgentNote(
  auditRecords?: () => readonly AuditRecord[],
): string | undefined {
  if (!auditRecords) return undefined;
  try {
    return stuckAgentNoteOf(auditRecords());
  } catch {
    return undefined;
  }
}

/** Results this process has already returned, by session, so a lagging save still counts. */
const remembered = new Map<string, Map<string, RememberedCall>>();
const MAX_SESSIONS = 200;

function remember(
  sessionId: string,
  toolCall: ToolCall,
  resultText: string,
  failed: boolean,
): RememberedCall[] {
  let byId = remembered.get(sessionId);
  if (!byId) {
    if (remembered.size >= MAX_SESSIONS) {
      const first = remembered.keys().next().value;
      if (first !== undefined) remembered.delete(first);
    }
    byId = new Map();
    remembered.set(sessionId, byId);
  }
  byId.set(toolCall.id, {
    toolCall,
    resultText: stripStuckNote(resultText),
    failed,
  });
  return [...byId.values()];
}

/** For tests. */
export function resetIdeStuckHistory(): void {
  remembered.clear();
}

/**
 * The note for an IDE tool result: remember this call, overlay remembered
 * results onto the saved history, then run the same history-to-steps
 * conversion the CLI uses.
 */
export function stuckNoteForIdeCall(
  sessionId: string,
  history: ChatHistoryItem[],
  toolCall: ToolCall,
  resultText: string,
  failed: boolean,
  auditDir?: string,
): string | undefined {
  if (!stuckNotesEnabled()) return undefined;
  const calls = remember(
    sessionId,
    toolCall,
    resultText,
    failed || looksLikeError(resultText),
  );
  const withResults = overlayCalls(history, calls);
  const records = (): AuditRecord[] =>
    auditDir ? readAuditSession(auditDir, sessionId) : [];
  return stuckNoteForHistory(
    withResults,
    auditDir ? () => auditToSteps(records()) : undefined,
    auditDir ? records : undefined,
  );
}
