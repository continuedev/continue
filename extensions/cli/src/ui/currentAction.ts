import type { ChatHistoryItem, ToolCallState } from "core/index.js";
import {
  ACTION_TEXT,
  actionKind,
  formatElapsed,
  SHOW_SECONDS_AFTER_MS,
  shortenObject,
  shortPath,
  urlHost,
  type ActionKind,
} from "core/tools/actionText.js";
import { maskNamedForDisplay } from "core/tools/permissions/displayMask.js";
import { revealHidden } from "core/util/hiddenCharacters.js";

/**
 * The line of `cn` that says what the agent is doing now, in the words of the
 * IDE's actions line (core/tools/actionText.ts): a glyph for the kind, then
 * the kind, what it acts on and its state.
 */

/**
 * The action in progress to name and to show the arguments of, and how many
 * others are in progress beside it. Calls are approved in order, so while one
 * waits for an answer it is the first that has not started.
 */
export function primaryAction(
  history: readonly ChatHistoryItem[],
  waiting: boolean,
): { call: ToolCallState; others: number } | undefined {
  const calls: ToolCallState[] = [];
  for (let i = history.length - 1; i >= 0; i--) {
    if (history[i].message.role === "user") break;
    calls.unshift(...(history[i].toolCallStates ?? []));
  }
  const open = calls.filter(
    (c) => c.status === "generated" || c.status === "calling",
  );
  if (open.length === 0) return undefined;
  const unstarted = open.find((c) => c.status === "generated");
  const running = open.find((c) => c.status === "calling");
  return {
    call: (waiting ? unstarted : running) ?? open[0],
    others: open.length - 1,
  };
}

/** How long an action that ended stays on the line, so a quick one is seen. */
export const ACTION_LINGER_MS = 2_000;

/** A call of the current turn by id, whatever its state. */
export function callOfTurn(
  history: readonly ChatHistoryItem[],
  toolCallId: string,
): ToolCallState | undefined {
  for (let i = history.length - 1; i >= 0; i--) {
    if (history[i].message.role === "user") break;
    const found = history[i].toolCallStates?.find(
      (c) => c.toolCallId === toolCallId,
    );
    if (found) return found;
  }
  return undefined;
}

/** The state words of a call that is no longer in progress. */
function endedText(call: ToolCallState): string | undefined {
  if (call.status === "done") return ACTION_TEXT.done;
  if (call.status === "canceled") return ACTION_TEXT.cancelled;
  if (call.status === "errored") return ACTION_TEXT.failed;
  return undefined;
}

const OBJECT_KEYS: Partial<Record<ActionKind, string[]>> = {
  terminal: ["command"],
  edit: ["file_path", "filepath"],
  create: ["filepath", "file_path"],
  read: ["filepath", "file_path"],
  search: ["pattern", "query"],
  list: ["dirpath"],
  web: ["url"],
  subagent: ["description", "subagent_name"],
};

function actionObject(kind: ActionKind, call: ToolCallState): string {
  if (call.toolCall.function.name === "CheckBackgroundJob") {
    return ACTION_TEXT.commandOutput;
  }
  const args: Record<string, unknown> = maskNamedForDisplay(
    call.parsedArgs ?? {},
  );
  const value = (OBJECT_KEYS[kind] ?? [])
    .map((key) => args[key])
    .find((v): v is string => typeof v === "string" && !!v.trim());
  if (!value) return "";
  if (kind === "web") return urlHost(value);
  return kind === "edit" ||
    kind === "create" ||
    kind === "read" ||
    kind === "list"
    ? shortPath(value)
    : shortenObject(value);
}

export function currentActionText(
  call: ToolCallState,
  {
    waiting,
    elapsedMs,
    others,
  }: { waiting: boolean; elapsedMs: number; others: number },
): string {
  const kind = actionKind(call);
  const words = ACTION_TEXT.kind[kind];
  const name = call.toolCall.function.name;
  const ended = endedText(call);
  const state =
    ended ??
    (call.status === "calling"
      ? ACTION_TEXT.running(
          elapsedMs >= SHOW_SECONDS_AFTER_MS ? formatElapsed(elapsedMs) : "",
        )
      : waiting
        ? ACTION_TEXT.waiting
        : ACTION_TEXT.checking);
  const line = [
    // A tool with no kind of its own (an MCP tool) is named
    kind === "other" ? name : words.label,
    actionObject(kind, call),
    state,
  ]
    .filter(Boolean)
    .join(ACTION_TEXT.separator);
  const more = others > 0 ? ` ${ACTION_TEXT.more(others)}` : "";
  // Ctrl+O is not read while a permission prompt has the keys
  const key =
    waiting || ended
      ? ""
      : `${ACTION_TEXT.separator}${ACTION_TEXT.argumentsKey}`;
  return revealHidden(`${words.glyph} ${line}${more}${key}`).text;
}
