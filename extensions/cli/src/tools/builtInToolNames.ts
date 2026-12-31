// Modified in the "Continue非公式日本語版" fork (© Schwarzemona) - see FORK_CHANGES.md
/**
 * Static list of built-in tool names.
 * Kept separate from allBuiltIns.ts to avoid circular dependency:
 * ToolPermissionService -> allBuiltIns -> runTerminalCommand -> services/index -> ToolPermissionService
 *
 * When adding a new built-in tool, update both this list and ALL_BUILT_IN_TOOLS in allBuiltIns.ts.
 */
export const BUILT_IN_TOOL_NAMES = [
  "AskQuestion",
  "Edit",
  "Exit",
  "Fetch",
  "List",
  "MultiEdit",
  "Read",
  "ReportFailure",
  "Terminal",
  "CheckBackgroundJob",
  "Search",
  "Status",
  "Subagent",
  "Skills",
  "Checklist",
  "RequestRule",
  "Write",
  "GetDate",
  // core 実装を再利用するツール（名前は CLI 側の PascalCase に揃える）
  "ReadRange",
  "CountLines",
  "CreateDir",
  "RemoveFile",
  "MoveFile",
  "ReadTail",
  "GrepFile",
  "ReadGrepFile",
  "Glob",
  "GitStatus",
  "GitLog",
  "GitDiff",
  "GitShow",
  "GitBranch",
  "GitCheckout",
  "GitCommit",
  "GitPull",
  "GitPush",
] as const;
