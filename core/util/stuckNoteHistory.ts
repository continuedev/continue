import type { ChatHistoryItem, ToolCall, ToolCallState } from "../index.js";
import { readAuditSession } from "../tools/permissions/audit/reader.js";
import type { AuditRecord } from "../tools/permissions/audit/record.js";
import { auditToSteps } from "../tools/permissions/audit/steps.js";
import { stuckAgentNoteOf } from "../tools/permissions/audit/stuckAgents.js";
import {
  lastUserSegment,
  looksLikeError,
  stepsFromHistory,
} from "./stuckHistory.js";
import { stripStuckNote, STUCK_NOTE_MARK, stuckNote } from "./stuckNotes.js";
import { detectStuck, type StuckStep } from "./stuckSignals.js";

/**
 * L1 of the stuck ladder for a host that keeps `ChatHistoryItem[]`: after a
 * tool call, read the history with the shared signals and, if one has reached
 * `note`, give the text to append to the newest result.
 *
 * Off with CONTINUE_CLI_DISABLE_STUCK_NOTES=1. Notes are on by default.
 */
export function stuckNotesEnabled(): boolean {
  const v = process.env.CONTINUE_CLI_DISABLE_STUCK_NOTES;
  return !v || v === "0" || v.toLowerCase() === "false";
}

/** The history as the signals should read it: without the notes themselves. */
function withoutNotes(history: ChatHistoryItem[]): ChatHistoryItem[] {
  return history.map((item) => {
    const statesNoted = item.toolCallStates?.some((s) => hasNote(s.output));
    const toolNoted =
      item.message.role === "tool" &&
      typeof item.message.content === "string" &&
      item.message.content.includes(STUCK_NOTE_MARK);
    if (!statesNoted && !toolNoted) return item;
    return {
      ...item,
      ...(toolNoted && item.message.role === "tool"
        ? {
            message: {
              ...item.message,
              content: stripStuckNote(item.message.content as string),
            },
          }
        : {}),
      ...(item.toolCallStates
        ? {
            toolCallStates: item.toolCallStates.map((s) => ({
              ...s,
              output: s.output?.map((o) => ({
                ...o,
                content: stripStuckNote(o.content ?? ""),
              })),
            })),
          }
        : {}),
    };
  });
}

function hasNote(output: { content?: string }[] | undefined): boolean {
  return !!output?.some((o) => o.content?.includes(STUCK_NOTE_MARK));
}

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
  if (!stuckNotesEnabled()) return undefined;
  const clean = withoutNotes(history);
  // Only the stretch since the person's last message: a block or a failure
  // from an earlier turn must not count in this one. The audit trail stands
  // in only when the history holds no steps at all.
  let steps = stepsFromHistory(lastUserSegment(clean));
  if (
    steps.length === 0 &&
    auditSteps &&
    stepsFromHistory(clean).length === 0
  ) {
    try {
      steps = auditSteps();
    } catch {
      // the audit is an optional second source
    }
  }
  return stuckNote(detectStuck(steps)) ?? otherAgentNote(auditRecords);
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

interface RememberedCall {
  toolCall: ToolCall;
  resultText: string;
  failed: boolean;
}

/** Results this process has already returned, by session, so a lagging save still counts. */
const remembered = new Map<string, Map<string, RememberedCall>>();
const MAX_SESSIONS = 200;

function parseArgs(text: string | undefined): Record<string, unknown> {
  if (!text) return {};
  try {
    const v = JSON.parse(text);
    return v && typeof v === "object" && !Array.isArray(v) ? v : {};
  } catch {
    return {};
  }
}

function stateOf(call: RememberedCall): ToolCallState {
  return {
    toolCallId: call.toolCall.id,
    toolCall: call.toolCall,
    status: call.failed ? "errored" : "done",
    parsedArgs: parseArgs(call.toolCall.function.arguments),
    output: [
      {
        name: "Tool Result",
        description: "",
        content: call.resultText,
      },
    ],
  };
}

/**
 * The history with this call's result written on it. The IDE saves after the
 * result is stored, so the copy on disk does not yet hold the call that just
 * finished.
 */
export function historyWithToolResult(
  history: ChatHistoryItem[],
  toolCall: ToolCall,
  resultText: string,
  failed: boolean,
): ChatHistoryItem[] {
  return overlayCalls(history, [
    { toolCall, resultText: stripStuckNote(resultText), failed },
  ]);
}

function overlayCalls(
  history: ChatHistoryItem[],
  calls: RememberedCall[],
): ChatHistoryItem[] {
  if (calls.length === 0) return history;
  const byId = new Map(calls.map((c) => [c.toolCall.id, c]));
  const seen = new Set<string>();
  const next = history.map((item) => {
    if (!item.toolCallStates?.some((s) => byId.has(s.toolCallId))) return item;
    return {
      ...item,
      toolCallStates: item.toolCallStates.map((s) => {
        const call = byId.get(s.toolCallId);
        if (!call) return s;
        seen.add(s.toolCallId);
        return {
          ...s,
          ...stateOf(call),
          parsedArgs: s.parsedArgs ?? stateOf(call).parsedArgs,
        };
      }),
    };
  });
  const missing = calls.filter((c) => !seen.has(c.toolCall.id));
  if (missing.length === 0) return next;
  return [
    ...next,
    ...missing.map((call) => ({
      message: { role: "assistant" as const, content: "" },
      contextItems: [],
      toolCallStates: [stateOf(call)],
    })),
  ];
}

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

/**
 * Append `note` to the newest tool result the IDE will store. A thrown tool
 * puts the text in `errorMessage`; a tool that ran puts it in `contextItems`.
 */
export function appendStuckNoteToResult<
  T extends {
    contextItems?: Array<{ content: string }>;
    errorMessage?: string;
  },
>(result: T, note: string): T {
  if (result.errorMessage) {
    return { ...result, errorMessage: result.errorMessage + note };
  }
  const items = result.contextItems ?? [];
  if (items.length === 0) {
    return {
      ...result,
      contextItems: [
        {
          name: "Tool Result",
          description: "",
          content: note.trimStart(),
        },
      ],
    };
  }
  const last = items[items.length - 1];
  return {
    ...result,
    contextItems: [
      ...items.slice(0, -1),
      { ...last, content: (last.content ?? "") + note },
    ],
  };
}
