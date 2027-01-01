import type { CommandSummary } from "core/util/commandSummary";
import { useSyncExternalStore } from "react";
import type { IIdeMessenger } from "../context/IdeMessenger";

/**
 * The session's commands as core last listed them. Core pushes
 * `commands/changed` when one starts, ends or moves to the background, and the
 * open list asks again every two seconds for the last lines of output; nothing
 * else polls.
 */
let list: CommandSummary[] = [];
const subscribers = new Set<() => void>();

function same(a: readonly CommandSummary[], b: readonly CommandSummary[]) {
  return JSON.stringify(a) === JSON.stringify(b);
}

let asked = "";

export async function refreshCommands(
  ideMessenger: Pick<IIdeMessenger, "request">,
  sessionId: string,
): Promise<void> {
  // A switch to another session must not keep showing the last one's rows
  // until the new list arrives: the GUI now trusts this list rather than
  // matching tool call ids in the history.
  if (asked && asked !== sessionId) {
    list = [];
    subscribers.forEach((s) => s());
  }
  asked = sessionId;
  try {
    const result = await ideMessenger.request("commands/list", { sessionId });
    // An answer for a session the person has since left is dropped
    if (result.status !== "success" || asked !== sessionId) return;
    if (same(list, result.content)) return;
    list = result.content;
    subscribers.forEach((s) => s());
  } catch {
    // The list stays as it was; the next change asks again
  }
}

function subscribe(fn: () => void): () => void {
  subscribers.add(fn);
  return () => subscribers.delete(fn);
}

export function useAllCommands(): readonly CommandSummary[] {
  return useSyncExternalStore(
    subscribe,
    () => list,
    () => list,
  );
}

/** For tests. */
export function setCommandsForTests(next: CommandSummary[]): void {
  list = next;
  subscribers.forEach((s) => s());
}
