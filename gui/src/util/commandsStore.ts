import type { CommandSummary } from "core/util/commandSummary";
import { useSyncExternalStore } from "react";
import type { IIdeMessenger } from "../context/IdeMessenger";

/**
 * The commands core last listed, by the session that started them. Core
 * pushes `commands/changed` when one starts, ends or moves to the background,
 * and the open list asks again every two seconds for the last lines of
 * output; nothing else polls.
 *
 * The shown session's rows stay the list the idle notice reads. The window
 * list reads every live session, so a command of a parked chat is still
 * visible.
 */
export interface WindowCommand extends CommandSummary {
  sessionId: string;
}

let shownId = "";
let bySession = new Map<string, CommandSummary[]>();
const subscribers = new Set<() => void>();
let generation = 0;

function same(a: readonly CommandSummary[], b: readonly CommandSummary[]) {
  return JSON.stringify(a) === JSON.stringify(b);
}

function sameMap(
  a: Map<string, CommandSummary[]>,
  b: Map<string, CommandSummary[]>,
) {
  if (a.size !== b.size) return false;
  for (const [id, rows] of a) {
    const other = b.get(id);
    if (!other || !same(rows, other)) return false;
  }
  return true;
}

function notify() {
  subscribers.forEach((s) => s());
}

function shownRows(): readonly CommandSummary[] {
  return bySession.get(shownId) ?? [];
}

function windowRows(): readonly WindowCommand[] {
  const rows: WindowCommand[] = [];
  for (const [sessionId, list] of bySession) {
    for (const row of list) rows.push({ ...row, sessionId });
  }
  return rows;
}

let shownSnapshot: readonly CommandSummary[] = [];
let windowSnapshot: readonly WindowCommand[] = [];

function refreshSnapshots() {
  shownSnapshot = shownRows();
  windowSnapshot = windowRows();
}

export async function refreshCommands(
  ideMessenger: Pick<IIdeMessenger, "request">,
  sessionId: string,
  liveIds?: readonly string[],
): Promise<void> {
  // A switch to another session must not keep showing the last one's rows
  // until the new list arrives: the GUI now trusts this list rather than
  // matching tool call ids in the history.
  if (shownId !== sessionId) {
    shownId = sessionId;
    refreshSnapshots();
    notify();
  }
  const ids = [
    ...new Set(
      (liveIds?.length ? liveIds : [sessionId]).filter((id) => id.length > 0),
    ),
  ];
  if (!ids.includes(sessionId) && sessionId) ids.unshift(sessionId);
  const gen = ++generation;
  const next = new Map<string, CommandSummary[]>();
  await Promise.all(
    ids.map(async (id) => {
      try {
        const result = await ideMessenger.request("commands/list", {
          sessionId: id,
        });
        if (result.status !== "success") {
          const kept = bySession.get(id);
          if (kept) next.set(id, kept);
          return;
        }
        next.set(id, result.content);
      } catch {
        const kept = bySession.get(id);
        if (kept) next.set(id, kept);
      }
    }),
  );
  // An answer for a session the person has since left is dropped
  if (gen !== generation || shownId !== sessionId) return;
  if (sameMap(bySession, next)) {
    return;
  }
  bySession = next;
  refreshSnapshots();
  notify();
}

function subscribe(fn: () => void): () => void {
  subscribers.add(fn);
  return () => subscribers.delete(fn);
}

export function useAllCommands(): readonly CommandSummary[] {
  return useSyncExternalStore(
    subscribe,
    () => shownSnapshot,
    () => shownSnapshot,
  );
}

/** Every live session's commands, each tagged with the chat that owns it. */
export function useWindowCommands(): readonly WindowCommand[] {
  return useSyncExternalStore(
    subscribe,
    () => windowSnapshot,
    () => windowSnapshot,
  );
}

/** For tests. */
export function setCommandsForTests(
  next: CommandSummary[],
  sessionId?: string,
): void {
  if (sessionId) shownId = sessionId;
  if (!shownId) shownId = "s1";
  bySession = next.length === 0 ? new Map() : new Map([[shownId, next]]);
  refreshSnapshots();
  notify();
}

/** For tests: commands of more than one session. */
export function setWindowCommandsForTests(
  next: Record<string, CommandSummary[]>,
  shown?: string,
): void {
  bySession = new Map(Object.entries(next));
  shownId = shown ?? Object.keys(next)[0] ?? "";
  refreshSnapshots();
  notify();
}
