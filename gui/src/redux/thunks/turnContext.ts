import type { ChatHistoryItem, SessionEnvironment } from "core";
import { isBoundaryReport } from "core/util/boundaryReports";
import { fieldSetting, fieldSpec } from "core/util/environmentContract";
import type { EnvironmentNotice } from "core/util/environmentMessages";
import { localDayOf } from "core/util/environmentUpdate";
import {
  IDE_COMMANDS_ADVICE,
  turnContextNotices,
} from "core/util/environmentTurn";
import { renderChatMessage } from "core/util/messageContent";
import { LEAKED_CALL_NUDGE } from "core/util/turnEnd";
import { IIdeMessenger } from "../../context/IdeMessenger";
import { setSessionEnvironment } from "../slices/sessionSlice";
import type { AppDispatch, RootState } from "../store";
import { buildChatRequest } from "../util/buildChatRequest";
import { summaryIndexOf } from "../util/constructMessages";
import { environmentInUse } from "../util/environmentInUse";

/** The editor's chat, agent and plan surface (core/util/environmentSession.ts). */
const SURFACE = "ide-agent" as const;

/**
 * The sessions that told the model their editor state since this webview
 * loaded. A session resumed from disk (or a reloaded window) is not in it,
 * so its first message tells the whole state again.
 */
const toldThisLoad = new Set<string>();

/** For tests: forget which sessions told their state. */
export function resetTurnContextMemory(): void {
  toldThisLoad.clear();
}

/** Whether the level tells the editor's state or the running commands. */
export function turnContextOn(env: SessionEnvironment): boolean {
  return (
    fieldSetting(fieldSpec("editorDelta"), env.detail, SURFACE) !== "off" ||
    fieldSetting(fieldSpec("runningCommands"), env.detail, SURFACE) !== "off"
  );
}

/**
 * The newest user message, when the request about to be built answers it: a
 * message the person typed, with no tool call or answer after it (a request
 * that continues after a tool result gets nothing, so a block never lands on
 * a message that was already sent, or while a tool call is pending).
 */
export function freshUserItem(
  history: readonly ChatHistoryItem[],
): ChatHistoryItem | undefined {
  for (let i = history.length - 1; i >= 0; i--) {
    const item = history[i];
    const { role } = item.message;
    if (role === "user") {
      // A report of a command that ended is not the person's message
      if (isBoundaryReport(item.message)) return undefined;
      // The agent's own nudge is not the person's message
      const text = renderChatMessage(item.message).trim();
      return text === LEAKED_CALL_NUDGE.trim() ? undefined : item;
    }
    if (role === "tool") return undefined;
    if (role === "assistant") {
      const m = item.message;
      if (m.toolCalls?.length || renderChatMessage(m).trim()) return undefined;
      if (item.toolCallStates?.length) return undefined;
    }
    // An empty answer placeholder or thinking: keep looking
  }
  return undefined;
}

/**
 * Whether the request about to be built may get a per-turn block: the
 * disclosure is on at a level that tells one, and the request answers a
 * message the person typed. Synchronous, so a request that gets none does not
 * wait at all.
 */
export function needsTurnContext(state: RootState): boolean {
  const env = environmentInUse(state.session);
  return (
    !!env?.snapshot &&
    turnContextOn(env) &&
    freshUserItem(state.session.history) !== undefined
  );
}

/** How many user messages the summary replaced: their blocks are no longer sent. */
function summarisedTurns(history: readonly ChatHistoryItem[]): number {
  const at = summaryIndexOf(history as ChatHistoryItem[]);
  if (at < 0) return 0;
  return history.slice(0, at + 1).filter((h) => h.message.role === "user")
    .length;
}

/** The tool call ids this session made, so it lists only its own commands. */
export function sessionToolCallIds(
  history: readonly ChatHistoryItem[],
): Set<string> {
  const ids = new Set<string>();
  for (const item of history) {
    for (const call of item.message.role === "assistant"
      ? (item.message.toolCalls ?? [])
      : []) {
      if (call.id) ids.add(call.id);
    }
    for (const state of item.toolCallStates ?? []) ids.add(state.toolCallId);
  }
  return ids;
}

/** File URIs whose contents the message carries. */
function attachedUris(item: ChatHistoryItem): string[] {
  return (item.contextItems ?? [])
    .map((c) => c.uri?.value)
    .filter((u): u is string => typeof u === "string" && u.length > 0);
}

/**
 * Records the per-turn context of the request about to be built, on its
 * newest user message (core/util/environmentTurn.ts): the editor's state
 * when it changed since it was last told (with the open tabs at `full`), and
 * the commands the agent started that still run when their set changed. Core
 * reads the editor (`environment/turnContext`); the blocks are saved with the
 * session as notices, so they ride on that message in every later request.
 * Nothing with the disclosure off, at `minimal`, or on a request that
 * continues after a tool call. Returns whether a block was added.
 */
export async function recordTurnContext(
  getState: () => RootState,
  dispatch: AppDispatch,
  ideMessenger: IIdeMessenger,
  now: number = Date.now(),
  /** For tests: the request's user messages, instead of building it. */
  turns?: number,
): Promise<boolean> {
  const session = getState().session;
  const env = environmentInUse(session);
  if (!env?.snapshot || !turnContextOn(env)) return false;
  const item = freshUserItem(session.history);
  if (!item) return false;
  let userTurns: number;
  try {
    userTurns = turns ?? buildChatRequest(getState()).userTurns;
  } catch {
    return false;
  }
  const userTurn = userTurns - 1;
  const messageId = (item.message as { id?: string }).id;
  // A block already recorded for this message (a retry) keeps its bytes; one
  // recorded for a message that was edited and sent again is dropped
  const keep = (n: EnvironmentNotice) =>
    !(n.kind === "editor" || n.kind === "commands") ||
    n.userTurn < userTurn ||
    (n.messageId !== undefined && n.messageId === messageId);
  const kept = (env.notices ?? []).filter(keep);
  if (
    kept.some(
      (n) =>
        (n.kind === "editor" || n.kind === "commands") &&
        n.userTurn >= userTurn,
    )
  ) {
    return false;
  }
  let answer;
  try {
    const result = await ideMessenger.request("environment/turnContext", {
      environment: env,
      attached: attachedUris(item),
    });
    if (result.status !== "success" || !result.content) return false;
    answer = result.content;
  } catch {
    return false;
  }
  // The person may have switched sessions while core was reading the editor
  const latest = getState().session;
  if (latest.id !== session.id) return false;
  const latestEnv = environmentInUse(latest);
  if (!latestEnv) return false;
  const ids = sessionToolCallIds(latest.history);
  const commands = answer.commands?.filter(
    (c) => !c.toolCallId || ids.has(c.toolCallId),
  );
  const fromTurn = toldThisLoad.has(session.id)
    ? summarisedTurns(latest.history)
    : userTurn;
  const before = latestEnv.notices ?? [];
  const latestKept = before.filter(keep);
  const add = turnContextNotices({
    notices: latestKept,
    userTurn,
    fromTurn,
    editor: answer.editor,
    commands,
    now,
    localDay: localDayOf(new Date(now)),
    advice: IDE_COMMANDS_ADVICE,
  }).map((n): EnvironmentNotice => ({ ...n, messageId }));
  toldThisLoad.add(session.id);
  if (add.length === 0 && latestKept.length === before.length) return false;
  dispatch(
    setSessionEnvironment({ ...latestEnv, notices: [...latestKept, ...add] }),
  );
  return add.length > 0;
}
