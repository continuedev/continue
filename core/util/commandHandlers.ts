import { stripAnsi } from "./ansi";
import type { EndedCommand } from "./backgroundNotice";
import { fullText } from "./commandOutputBuffer";
import {
  commandsOf,
  findCommand,
  onCommandChange,
  owedCommandsOf,
} from "./commandOutputStore";
import { commandVisibleTo } from "./web/contentStoreIds";
import {
  type CommandSummary,
  endedCommands,
  listSummaries,
} from "./commandSummary";
import { scrubForDisk } from "./secretScan/scrubForDisk";
import { stopCommandRecord } from "../tools/implementations/commandOutputTools";

/**
 * What the webview asks of core about the commands of its session. Every
 * answer is filtered by the session that started the command, and a parent
 * session also sees a subagent run's commands: asking for, or stopping,
 * another session's command gets what an unknown id gets.
 */

/** The most lines `commands/output` returns. */
export const MAX_OUTPUT_LINES = 200;
/** The webview is told of changes at most this often. */
export const CHANGE_NOTICE_MS = 250;

/** A command by id, when `sessionId` started it or a subagent of it did. */
function ownCommand(sessionId: string | undefined, id: string) {
  const record = findCommand(id);
  return record && commandVisibleTo(sessionId, record.sessionId)
    ? record
    : undefined;
}

export function commandsList(sessionId: string | undefined): CommandSummary[] {
  return listSummaries(sessionId);
}

export function commandsEndNotices(
  sessionId: string | undefined,
  toolCallIds: readonly string[],
): {
  ended: EndedCommand[];
  known: string[];
} {
  const wanted = new Set(toolCallIds);
  return {
    ended: endedCommands(wanted, sessionId),
    known: [...owedCommandsOf(sessionId), ...commandsOf(sessionId)]
      .map((r) => r.toolCallId)
      .filter((id) => wanted.has(id)),
  };
}

export function commandOutputOf(
  sessionId: string | undefined,
  id: string,
  lines: number = 100,
): { lines: string[]; moreLines: number; path?: string } | undefined {
  const record = ownCommand(sessionId, id);
  if (!record) return undefined;
  const count = Math.min(Math.max(1, Math.floor(lines)), MAX_OUTPUT_LINES);
  const all = scrubForDisk(
    stripAnsi(fullText(record.capture) ?? record.capture.tail),
  )
    .split(/\r?\n/)
    .filter((l) => l.length > 0);
  const shown = all.slice(-count);
  return {
    lines: shown,
    moreLines: Math.max(0, record.capture.lines - shown.length),
    ...(record.outputPath ? { path: record.outputPath } : {}),
  };
}

/** The person stops a command from the list: the same path stop_command takes. */
export async function stopCommandById(
  sessionId: string | undefined,
  id: string,
): Promise<{ stopped: boolean }> {
  const record = ownCommand(sessionId, id);
  if (!record) return { stopped: false };
  return { stopped: await stopCommandRecord(record, "person") };
}

/**
 * Calls `send` when a command starts, ends or moves to the background: at
 * once for the first change, then at most once per CHANGE_NOTICE_MS (a chatty
 * burst of starts is one message). Returns the way to stop.
 */
export function watchCommands(send: () => void): () => void {
  let last = -Infinity;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const fire = () => {
    last = Date.now();
    timer = undefined;
    send();
  };
  const off = onCommandChange(() => {
    if (timer) return;
    const wait = CHANGE_NOTICE_MS - (Date.now() - last);
    if (wait <= 0) fire();
    else timer = setTimeout(fire, wait);
  });
  return () => {
    off();
    if (timer) clearTimeout(timer);
    timer = undefined;
  };
}
