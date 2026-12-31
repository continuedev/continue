// Modified in the "Continue非公式日本語版" fork (© Schwarzemona) - see FORK_CHANGES.md
import { ToolPermissionPolicy } from "./types.js";

/**
 * Default permission policies for all built-in tools.
 * These policies are applied in order - first match wins.
 */
export function getDefaultToolPolicies(
  isHeadless = false,
): ToolPermissionPolicy[] {
  const policies: ToolPermissionPolicy[] = [
    // Write tools
    { tool: "Edit", permission: "ask" },
    { tool: "MultiEdit", permission: "ask" },
    { tool: "Write", permission: "ask" },
    // core 実装を再利用する書き込みツール（CLI 側はツール名基準で判定する）
    { tool: "CreateDir", permission: "ask" },
    { tool: "RemoveFile", permission: "ask" },
    { tool: "MoveFile", permission: "ask" },
    // git 書き込み系は core 側にガードがあるが、CLI でも承認を要求する
    { tool: "GitCheckout", permission: "ask" },
    { tool: "GitCommit", permission: "ask" },
    { tool: "GitPull", permission: "ask" },
    { tool: "GitPush", permission: "ask" },
    { tool: "CheckBackgroundJob", permission: "allow" },
    { tool: "AskQuestion", permission: "allow" },
    { tool: "Checklist", permission: "allow" },
    { tool: "Skills", permission: "allow" },
    { tool: "RequestRule", permission: "allow" },
    { tool: "Exit", permission: "allow" }, // Exit tool is generally safe (headless mode only)
    { tool: "Fetch", permission: "allow" }, // Technically not read only but edge casey to post w query params
    { tool: "List", permission: "allow" },
    { tool: "Read", permission: "allow" },
    { tool: "ReadRange", permission: "allow" },
    { tool: "CountLines", permission: "allow" },
    { tool: "ReadTail", permission: "allow" },
    { tool: "GrepFile", permission: "allow" },
    { tool: "ReadGrepFile", permission: "allow" },
    { tool: "GetDate", permission: "allow" },
    { tool: "Search", permission: "allow" },
    { tool: "Glob", permission: "allow" },
    { tool: "GitStatus", permission: "allow" },
    { tool: "GitLog", permission: "allow" },
    { tool: "GitDiff", permission: "allow" },
    { tool: "GitShow", permission: "allow" },
    { tool: "GitBranch", permission: "allow" },
    { tool: "Status", permission: "allow" },
    { tool: "ReportFailure", permission: "allow" },
  ];

  // MCP and Terminal are ask in TUI mode, auto in headless
  if (isHeadless) {
    policies.push({ tool: "Terminal", permission: "allow" });
    policies.push({ tool: "*", permission: "allow" });
  } else {
    policies.push({ tool: "Terminal", permission: "ask" });
    policies.push({ tool: "*", permission: "ask" });
  }

  return policies;
}

// Plan mode: Complete override - exclude all write operations, allow only reads and terminal
export const PLAN_MODE_POLICIES: ToolPermissionPolicy[] = [
  { tool: "Edit", permission: "exclude" },
  { tool: "MultiEdit", permission: "exclude" },
  { tool: "Write", permission: "exclude" },
  { tool: "CreateDir", permission: "exclude" },
  { tool: "RemoveFile", permission: "exclude" },
  { tool: "MoveFile", permission: "exclude" },
  { tool: "GitCheckout", permission: "exclude" },
  { tool: "GitCommit", permission: "exclude" },
  { tool: "GitPull", permission: "exclude" },
  { tool: "GitPush", permission: "exclude" },

  // TODO address terminal read only concerns, maybe make permissions more granular
  { tool: "Terminal", permission: "allow" },
  { tool: "CheckBackgroundJob", permission: "allow" },
  { tool: "AskQuestion", permission: "allow" },
  { tool: "Checklist", permission: "allow" },
  { tool: "Exit", permission: "allow" },
  { tool: "Fetch", permission: "allow" },
  { tool: "List", permission: "allow" },
  { tool: "Read", permission: "allow" },
  { tool: "ReadRange", permission: "allow" },
  { tool: "CountLines", permission: "allow" },
  { tool: "ReadTail", permission: "allow" },
  { tool: "GrepFile", permission: "allow" },
  { tool: "ReadGrepFile", permission: "allow" },
  { tool: "GetDate", permission: "allow" },
  { tool: "ReportFailure", permission: "allow" },
  { tool: "Search", permission: "allow" },
  { tool: "Glob", permission: "allow" },
  { tool: "GitStatus", permission: "allow" },
  { tool: "GitLog", permission: "allow" },
  { tool: "GitDiff", permission: "allow" },
  { tool: "GitShow", permission: "allow" },
  { tool: "GitBranch", permission: "allow" },
  { tool: "Skills", permission: "allow" },
  { tool: "RequestRule", permission: "allow" },
  { tool: "Status", permission: "allow" },
  // Allow MCP tools
  { tool: "*", permission: "allow" },
];

// Auto mode: Complete override - allow everything without asking
export const AUTO_MODE_POLICIES: ToolPermissionPolicy[] = [
  { tool: "*", permission: "allow" },
];
