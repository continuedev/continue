import type { ChatHistoryItem } from "core";
import { wasRunningAtClose } from "core/util/backgroundNotice";
import {
  callGenerations,
  commandReports,
  reportMessage,
  toldKeys,
  untold,
} from "core/util/boundaryReports";
import { renderChatMessage } from "core/util/messageContent";
import type { IIdeMessenger } from "../../context/IdeMessenger";
import { addBoundaryReport } from "../slices/sessionSlice";
import type { AppDispatch, RootState } from "../store";
import { findAllCurToolCalls } from "../util";
import { BuiltInToolNames } from "core/tools/builtIn";

/**
 * The start of a request in the editor: tell the agent of the background
 * commands that ended since its last request. It is a new message
 * (core/util/boundaryReports.ts); no earlier message is touched. Which
 * endings the history already told is read from the history, so each is
 * told once, per session, across a resume. Several are one message. A
 * command that ended while the reply was streaming is simply here at the next
 * request. Nothing is added when the history is not at a boundary.
 */

/** The messages a request would end with, ignoring the reply placeholder. */
function realHistory(history: readonly ChatHistoryItem[]) {
  return history.slice(0, boundaryReportIndexOf(history));
}

function boundaryReportIndexOf(history: readonly ChatHistoryItem[]): number {
  let end = history.length;
  while (end > 0) {
    const item = history[end - 1];
    const m = item.message;
    if (
      m.role === "assistant" &&
      !m.toolCalls?.length &&
      !item.toolCallStates?.length &&
      renderChatMessage(m).trim() === ""
    ) {
      end--;
    } else break;
  }
  return end;
}

/** Whether a request built now would start after the person's message or tool results. */
export function atRequestBoundary(
  history: readonly ChatHistoryItem[],
): boolean {
  const role = history[boundaryReportIndexOf(history) - 1]?.message.role;
  return role === "user" || role === "tool";
}

/**
 * Whether the reply still has a call to approve, run or answer. A turn started
 * now would send that call without its result, ahead of a new message.
 */
export function hasUnansweredToolCall(
  history: RootState["session"]["history"],
): boolean {
  return findAllCurToolCalls(history).some((call) =>
    ["generating", "generated", "calling"].includes(call.status),
  );
}

/**
 * The tool calls that can have started a command core keeps: only
 * run_terminal_command does. Synchronous, so a chat that never ran a command
 * pays nothing (no round trip to core, no extra turn of the event loop).
 */
export function commandCallIds(
  history: readonly ChatHistoryItem[],
): Set<string> {
  const ids = new Set<string>();
  for (const item of history) {
    const m = item.message;
    if (m.role === "assistant") {
      for (const call of m.toolCalls ?? []) {
        if (
          call.id &&
          call.function?.name === BuiltInToolNames.RunTerminalCommand
        ) {
          ids.add(call.id);
        }
      }
    }
  }
  return ids;
}

export async function deliverBackgroundReports(
  getState: () => RootState,
  dispatch: AppDispatch,
  ideMessenger: IIdeMessenger,
  /** The agent is idle and a turn is about to be started on the report itself. */
  options: { idle?: boolean } = {},
): Promise<boolean> {
  const session = getState().session;
  if (!options.idle && !atRequestBoundary(session.history)) return false;
  if (options.idle && hasUnansweredToolCall(session.history)) return false;
  const ids = commandCallIds(realHistory(session.history));
  if (ids.size === 0) return false;
  let answer;
  try {
    const result = await ideMessenger.request("commands/endNotices", {
      sessionId: session.id,
      toolCallIds: [...ids],
    });
    if (result.status !== "success") return false;
    answer = result.content;
  } catch {
    return false;
  }
  // The person may have switched sessions while core answered
  const latest = getState().session;
  if (latest.id !== session.id) return false;
  const history = latest.history;
  if (!options.idle && !atRequestBoundary(history)) return false;
  // A turn may have begun, or a call arrived, while core answered
  if (options.idle && (latest.isStreaming || hasUnansweredToolCall(history))) {
    return false;
  }
  const known = new Set(answer.known);
  const gone = wasRunningAtClose(
    realHistory(history),
    (id) => known.has(id),
    toldKeys(history),
  );
  const made = callGenerations(realHistory(history));
  const ended = answer.ended.map((e) => ({
    ...e,
    generation: made.get(e.key) ?? 1,
  }));
  const reports = untold(commandReports([...gone, ...ended]), history);
  if (reports.length === 0) return false;
  const message = reportMessage(reports);
  dispatch(
    addBoundaryReport({ content: message.content, metadata: message.metadata }),
  );
  return true;
}
