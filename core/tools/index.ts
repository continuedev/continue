// Modified in the "Continue非公式日本語版" fork (© Schwarzemona) - see FORK_CHANGES.md
import type { ConfigDependentToolParams, Tool } from "..";
import * as toolDefinitions from "./definitions";

// I'm writing these as functions because we've messed up 3 TIMES by pushing to const, causing duplicate tool definitions on subsequent config loads.
//
// 【並び順について】この配列の登録順は GUI のツール設定一覧(config.tools を
// 配列順で描画する ToolPoliciesGroup)の表示順そのものになるため、機能グループの
// まとまりを保つ順序で並べている。末尾は getConfigDependentToolDefinitions が
// 後追い追加する rules/skills/spawn_subagent 系のクラスタになるので、それを
// 途中で割り込む配置にしないこと。現在の並びは上から順に
//   読み取り系(read_*) / 編集系(multi_edit ほか) / ファイル操作系(create・remove・move)
//   / 検索系(ls・grep・glob・codebase) / ターミナル系(run_terminal・get_errors)
//   / 対話・進捗管理のメタ系(ask_question・write_checklist) / git系
//   / 取得・ルール系(fetch・create_rule_block)
// となっている。新規ツールを追加する際はここに書いたグループ順に沿うこと。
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
  toolDefinitions.askQuestionTool,
  toolDefinitions.writeChecklistTool,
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
  toolDefinitions.getDateTool,
  toolDefinitions.createRuleBlock,
];

export const getConfigDependentToolDefinitions = async (
  params: ConfigDependentToolParams,
): Promise<Tool[]> => {
  const tools: Tool[] = [
    await toolDefinitions.requestRuleTool(params),
    await toolDefinitions.readSkillTool(params),
    toolDefinitions.getSpawnSubagentTool(params),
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
