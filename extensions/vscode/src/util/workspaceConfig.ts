import { workspace } from "vscode";

export const AIVENUE_WORKSPACE_KEY = "aivenue";

export function getAivenueWorkspaceConfig() {
  return workspace.getConfiguration(AIVENUE_WORKSPACE_KEY);
}
