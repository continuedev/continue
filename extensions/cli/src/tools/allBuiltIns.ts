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
