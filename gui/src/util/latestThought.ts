import { isBoundaryReport } from "core/util/boundaryReports";
import { isMcpAppTurn } from "../pages/gui/ToolCallDiv/mcpAppTurnContent";

/**
 * Whether the thinking at `index` is the latest one in the conversation: the
 * newest thought, with no message from the person after it.
 *
 * A finished thought used to fold the moment the answer began, and then on a
 * timer, which folded it while it was being read and moved the page under the
 * reader mid-reply. It now stays open until something newer replaces it: the
 * next thought, or the person's next message. Older thoughts are one line
 * each, so a long conversation stays short.
 */

interface HistoryEntry {
  message: { role: string; metadata?: Record<string, unknown> };
  reasoning?: { text?: string };
}

/**
 * A thought is a `thinking` message (what a provider sends beside the
 * answer) or an assistant item whose reasoning came from `<think>` tags.
 */
function hasThought(item: HistoryEntry | undefined): boolean {
  return item?.message.role === "thinking" || !!item?.reasoning?.text?.trim();
}

/**
 * A message the person wrote. A boundary report and a turn an MCP app
 * started also have the user role, and neither is the person's.
 */
function isFromPerson(message: HistoryEntry["message"]): boolean {
  return (
    message.role === "user" &&
    !isBoundaryReport(message) &&
    !isMcpAppTurn(message)
  );
}

export function isLatestThought(
  history: readonly HistoryEntry[],
  index: number,
): boolean {
  if (!hasThought(history[index])) return false;
  for (let i = index + 1; i < history.length; i++) {
    if (isFromPerson(history[i].message) || hasThought(history[i])) {
      return false;
    }
  }
  return true;
}
