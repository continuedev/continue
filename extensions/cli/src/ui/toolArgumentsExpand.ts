import type { ChatHistoryItem, ToolCallState } from "core/index.js";
import { maskNamedForDisplay } from "core/tools/permissions/displayMask.js";
import { revealHidden } from "core/util/hiddenCharacters.js";

/** Rows the arguments take above the prompt before the rest is counted. */
export const EXPANDED_ARGUMENT_ROWS = 16;

let expanded = false;
const listeners = new Set<(value: boolean) => void>();

export function isToolArgumentsExpanded(): boolean {
  return expanded;
}

/** Ctrl+O: opens or closes the last tool call's arguments above the prompt. */
export function toggleToolArgumentsExpanded(): boolean {
  expanded = !expanded;
  for (const listener of listeners) listener(expanded);
  return expanded;
}

export function onToolArgumentsExpandedChange(
  listener: (value: boolean) => void,
): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Test hook: back to the closed state with no listeners. */
export function resetToolArgumentsExpanded(): void {
  expanded = false;
  listeners.clear();
}

/** The newest tool call of the conversation, whatever its state. */
export function lastToolCall(
  history: readonly ChatHistoryItem[],
): ToolCallState | undefined {
  for (let i = history.length - 1; i >= 0; i--) {
    const call = history[i].toolCallStates?.at(-1);
    if (call) return call;
  }
  return undefined;
}

/**
 * Every argument of a call as lines, masked for display: `name: value` for a
 * value of one line, else the name and the value's lines under it. A string
 * keeps its line breaks; any other value is JSON. When there are more lines
 * than rows the first rows are kept and a last line says how many are out of
 * sight, so a file's contents cannot push the prompt off the screen.
 */
export function toolArgumentLines(
  args: unknown,
  maxRows: number = EXPANDED_ARGUMENT_ROWS,
): string[] {
  if (!args || typeof args !== "object" || Array.isArray(args)) return [];
  const lines: string[] = [];
  for (const [rawName, value] of Object.entries(maskNamedForDisplay(args))) {
    // Nothing in the model's text may drive the terminal
    const name = revealHidden(rawName).text;
    const text = revealHidden(
      typeof value === "string"
        ? value
        : (JSON.stringify(value, null, 2) ?? ""),
    ).text.replace(/\r\n/g, "\n");
    const valueLines = text.split("\n");
    if (valueLines.length === 1) {
      lines.push(`${name}: ${text}`);
    } else {
      lines.push(`${name}:`, ...valueLines.map((line) => `  ${line}`));
    }
  }
  if (lines.length <= maxRows) return lines;
  const hidden = lines.length - maxRows;
  return [
    ...lines.slice(0, maxRows),
    `(${hidden} more ${hidden === 1 ? "line" : "lines"} not shown)`,
  ];
}
