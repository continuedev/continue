// Modified in the "Continue非公式日本語版" fork (© Schwarzemona) - see FORK_CHANGES.md
import { SUBAGENT_TOOL_META } from "../subagent/index.js";

import { askQuestionTool } from "./askQuestion.js";
import { checkBackgroundJobTool } from "./checkBackgroundJob.js";
import { countLinesCliTool } from "./countLines.js";
import { createDirCliTool } from "./createDir.js";
import { editTool } from "./edit.js";
import { exitTool } from "./exit.js";
import { fetchTool } from "./fetch.js";
import { getDateCliTool } from "./getDate.js";
import { gitReadCliTools, gitWriteCliTools } from "./gitTools.js";
import { globCliTool } from "./glob.js";
import { grepFileCliTool } from "./grepFile.js";
import { listFilesTool } from "./listFiles.js";
import { moveFileCliTool } from "./moveFile.js";
import { multiEditTool } from "./multiEdit.js";
import { readFileTool } from "./readFile.js";
import { readGrepFileCliTool } from "./readGrepFile.js";
import { readRangeTool } from "./readRange.js";
import { readTailCliTool } from "./readTail.js";
import { removeFileCliTool } from "./removeFile.js";
import { reportFailureTool } from "./reportFailure.js";
import { REQUEST_RULE_TOOL_META } from "./requestRule.js";
import { runTerminalCommandTool } from "./runTerminalCommand.js";
import { searchCodeTool } from "./searchCode.js";
import { SKILLS_TOOL_META } from "./skills.js";
import { statusTool } from "./status.js";
import { writeChecklistTool } from "./writeChecklist.js";
import { writeFileTool } from "./writeFile.js";

// putting in here for circular import issue
// 単一の源泉: 組み込みツール名の列表（BUILT_IN_TOOL_NAMES）はこの配列から導出する。
// 名前の手書き列表を持つと新規ツール追加時に同期漏れが起こるため、追加はここだけ。
export const ALL_BUILT_IN_TOOLS = [
  askQuestionTool,
  editTool,
  exitTool,
  fetchTool,
  listFilesTool,
  multiEditTool,
  readFileTool,
  reportFailureTool,
  runTerminalCommandTool,
  searchCodeTool,
  statusTool,
  SUBAGENT_TOOL_META,
  SKILLS_TOOL_META,
  REQUEST_RULE_TOOL_META,
  writeChecklistTool,
  writeFileTool,
  checkBackgroundJobTool,
  readRangeTool,
  countLinesCliTool,
  createDirCliTool,
  removeFileCliTool,
  moveFileCliTool,
  readTailCliTool,
  grepFileCliTool,
  readGrepFileCliTool,
  globCliTool,
  getDateCliTool,
  ...gitReadCliTools,
  ...gitWriteCliTools,
];

/**
 * 組み込みツール名の列表を返す（単一の源泉は ALL_BUILT_IN_TOOLS）。
 *
 * - 必ず実行時に呼ぶこと。モジュール評価時に参照すると、循環参照
 *   （allBuiltIns → runTerminalCommand/subagent → services/index →
 *   ToolPermissionService → ここ）により未初期化のバインドンを参照して
 *   TDZ エラーになる。
 * - 新規ツール追加時は ALL_BUILT_IN_TOOLS へ登録するだけで、この列表へも
 *   自動的に反映される（手書き列表の同期漏れを防ぐ）。
 */
export function getBuiltInToolNames(): string[] {
  return ALL_BUILT_IN_TOOLS.map((tool) => tool.name);
}
