// Modified in the "Continue非公式日本語版" fork (© Schwarzemona) - see FORK_CHANGES.md
import type { ConfigDependentToolParams, Tool } from "..";
import * as toolDefinitions from "./definitions";

// I'm writing these as functions because we've messed up 3 TIMES by pushing to const, causing duplicate tool definitions on subsequent config loads.
export const getBaseToolDefinitions = () => [
  toolDefinitions.readFileTool,
  toolDefinitions.readFileRangeTool,
  toolDefinitions.readCurrentlyOpenFileTool,
  toolDefinitions.readFileTailTool,
  toolDefinitions.readGrepFileTool,
  toolDefinitions.multiEditTool,
  toolDefinitions.singleFindAndReplaceTool,
  toolDefinitions.createNewFileTool,
  toolDefinitions.createDirTool,
  toolDefinitions.removeFileTool,
  toolDefinitions.moveFileTool,
  toolDefinitions.lsTool,
  toolDefinitions.globSearchTool,
  toolDefinitions.grepSearchTool,
  toolDefinitions.grepFileTool,
  toolDefinitions.codebaseTool,
  toolDefinitions.countLinesTool,
  toolDefinitions.runTerminalCommandTool,
  toolDefinitions.getTerminalOutputTool,
  toolDefinitions.getErrorsTool,
  toolDefinitions.gitStatusTool,
  toolDefinitions.gitLogTool,
  toolDefinitions.gitDiffTool,
  toolDefinitions.gitShowTool,
  toolDefinitions.gitBranchTool,
  toolDefinitions.gitCheckoutTool,
  toolDefinitions.gitCommitTool,
  toolDefinitions.gitPullTool,
  toolDefinitions.gitPushTool,
  toolDefinitions.fetchUrlContentTool,
  toolDefinitions.createRuleBlock,
];

export const getConfigDependentToolDefinitions = async (
  params: ConfigDependentToolParams,
): Promise<Tool[]> => {
  const tools: Tool[] = [
    await toolDefinitions.requestRuleTool(params),
    await toolDefinitions.readSkillTool(params),
  ];

  if (params.enableExperimentalTools) {
    tools.push(toolDefinitions.searchWebTool);
  }

  return tools;
};

export function serializeTool(tool: Tool) {
  const {
    preprocessArgs: _preprocessArgs,
    evaluateToolCallPolicy: _evaluateToolCallPolicy,
    ...rest
  } = tool;
  return rest;
}
