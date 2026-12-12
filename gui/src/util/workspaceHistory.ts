import { BaseSessionMetadata } from "core";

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
