import { BaseSessionMetadata } from "core";
import { Tab } from "../redux/slices/tabsSlice";

/**
 * The workspace folders open in this IDE window (all roots of a multi-root
 * workspace), as injected into the webview by the IDE.
 */
export function getWorkspaceDirectories(): string[] {
  const paths = (window as any).workspacePaths;
  if (!Array.isArray(paths)) {
    return [];
  }
  return paths.filter((p): p is string => typeof p === "string" && p !== "");
}

/**
 * Choose which session to open from a list of sessions already scoped to the
 * current workspace (newest first): the preferred session if it belongs to
 * this workspace, otherwise the most recent one. `excludeSessionId` is never
 * returned (e.g. a session that is being deleted).
 */
export function pickWorkspaceSessionId(
  workspaceSessions: Pick<BaseSessionMetadata, "sessionId">[],
  preferredSessionId: string | undefined,
  excludeSessionId?: string,
): string | undefined {
  const candidates = workspaceSessions.filter(
    (s) => s.sessionId !== excludeSessionId,
  );
  if (
    preferredSessionId &&
    candidates.some((s) => s.sessionId === preferredSessionId)
  ) {
    return preferredSessionId;
  }
  return candidates[0]?.sessionId;
}

/**
 * Keep only the chat tabs that belong to this workspace. Chat tabs are stored
 * in webview storage shared by all IDE windows, so without this a window shows
 * (and can switch to) chats from other projects. Tabs without a session are
 * kept. If the active tab was removed, the last remaining tab becomes active.
 */
export function filterTabsToWorkspace(
  tabs: Tab[],
  workspaceSessionIds: Set<string>,
): Tab[] {
  const kept = tabs.filter(
    (tab) => !tab.sessionId || workspaceSessionIds.has(tab.sessionId),
  );
  if (kept.length === 0 || kept.some((tab) => tab.isActive)) {
    return kept;
  }
  return kept.map((tab, i) => ({ ...tab, isActive: i === kept.length - 1 }));
}
