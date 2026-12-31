// Modified in the "Continue非公式日本語版" fork (© Schwarzemona) - see FORK_CHANGES.md
export enum BuiltInToolNames {
  ReadFile = "read_file",
  ReadFileRange = "read_file_range",
  EditExistingFile = "edit_existing_file",
  SingleFindAndReplace = "single_find_and_replace",
  MultiEdit = "multi_edit",
  ReadCurrentlyOpenFile = "read_currently_open_file",
  CreateNewFile = "create_new_file",
  RunTerminalCommand = "run_terminal_command",
  GetTerminalOutput = "get_terminal_output",
  GrepSearch = "grep_search",
  FileGlobSearch = "file_glob_search",
  SearchWeb = "search_web",
  LSTool = "ls",
  CreateRuleBlock = "create_rule_block",
  RequestRule = "request_rule",
  FetchUrlContent = "fetch_url_content",
  CodebaseTool = "codebase",
  ReadSkill = "read_skill",
  MoveFile = "move_file",
  RemoveFile = "remove_file",
  CreateDir = "create_dir",
  GrepFile = "grep_file",
  CountLines = "count_lines",
  GetErrors = "get_errors",
  ReadFileTail = "read_file_tail",
  ReadGrepFile = "read_grep_file",
  GitStatus = "git_status",
  GitLog = "git_log",
  GitDiff = "git_diff",
  GitShow = "git_show",
  GitBranch = "git_branch",
  GitCheckout = "git_checkout",
  GitCommit = "git_commit",
  GitPull = "git_pull",
  GitPush = "git_push",
  AskQuestion = "ask_question",
  WriteChecklist = "write_checklist",
  SpawnSubagent = "spawn_subagent",
  GetDate = "get_date",
}

export const BUILT_IN_GROUP_NAME = "Built-In";

export const CLIENT_TOOLS_IMPLS = [
  BuiltInToolNames.EditExistingFile,
  BuiltInToolNames.SingleFindAndReplace,
  BuiltInToolNames.MultiEdit,
];

/**
 * GUI側で実装されるが、edit系の編集ロック対象にはならないインタラクティブ
 * クライアントツール。編集ロック対象に混入させると、ユーザー操作待ちで
 * ロックが解かれず後続のeditツールが詰まるため別扱いとする。
 */
export const INTERACTIVE_CLIENT_TOOLS = [BuiltInToolNames.AskQuestion];
