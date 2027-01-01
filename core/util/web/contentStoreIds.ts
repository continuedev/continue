/**
 * Store ids of the web content store (contentStore.ts) that the gui also
 * builds, kept apart from the store so the gui does not bundle node:crypto.
 */

export const SUBAGENT_SEPARATOR = "/subagent/";

/** The store id of a subagent's run: its own pages, which its parent cannot read. */
export function subagentStoreId(
  parentSessionId: string,
  runId: string,
): string {
  return `${parentSessionId}${SUBAGENT_SEPARATOR}${runId}`;
}

/** Whether `storeId` is a subagent run of `parentSessionId`. */
export function isSubagentStoreOf(
  storeId: string,
  parentSessionId: string,
): boolean {
  return storeId.startsWith(`${parentSessionId}${SUBAGENT_SEPARATOR}`);
}

/**
 * A command is visible to the session that started it, and to that session's
 * parent: the parent chat lists and stops a subagent's commands. A subagent
 * does not see its parent's commands or a sibling run's.
 */
export function commandVisibleTo(
  viewerSessionId: string | undefined,
  commandSessionId: string | undefined,
): boolean {
  if (viewerSessionId === commandSessionId) return true;
  if (!viewerSessionId || !commandSessionId) return false;
  return isSubagentStoreOf(commandSessionId, viewerSessionId);
}
