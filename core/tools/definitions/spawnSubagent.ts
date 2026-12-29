// File name: spawnSubagent.ts
// © 2026 Schwarzemona All rights reserved.
import type { ConfigDependentToolParams, Tool } from "../..";
import { BUILT_IN_GROUP_NAME, BuiltInToolNames } from "../builtIn";

export interface SpawnSubagentArgs {
  prompt: string;
  subagent_name: string;
}

/**
 * 設定の roles: [subagent] モデルから利用可能なサブエージェントを列挙して
 * 動的に説明を生成する。
 */
export const getSpawnSubagentTool = (
  params: ConfigDependentToolParams,
): Tool => {
  const subagentNames = params.subagentModelNames;
  const agentList =
    subagentNames.length > 0
      ? subagentNames.map((name) => `  - ${name}`).join("\n")
      : "現在利用可能なサブエージェントはいません。";

  return {
    type: "function",
    displayTitle: "Subagent",
    wouldLikeTo: "「{{{ subagent_name }}}」を起動します",
    isCurrently: "「{{{ subagent_name }}}」の実行中",
    hasAlready: "「{{{ subagent_name }}}」の実行が完了しました",
    hasFailed: "「{{{ subagent_name }}}」の実行に失敗しました",
    hasCanceled: "「{{{ subagent_name }}}」の実行を中止しました",
    readonly: false,
    isInstant: false,
    group: BUILT_IN_GROUP_NAME,
    function: {
      name: BuiltInToolNames.SpawnSubagent,
      description: `モデルのrolesにsubagentを設定したサブエージェントを起動して、指定した特定のタスクを処理させます。サブエージェントはchatOptions.baseSystemMessageで設定したコンテキストで自律的に動作し、完了時に結果を一括で返します。

利用可能なサブエージェント:
${agentList}
`,
      parameters: {
        type: "object",
        required: ["prompt", "subagent_name"],
        properties: {
          prompt: {
            type: "string",
            description: "サブエージェントに委譲するタスクの詳細な指示",
          },
          subagent_name: {
            type: "string",
            description:
              "使用するサブエージェントの名前。上記の利用可能なサブエージェントから選択してください。",
          },
        },
      },
    },
    defaultToolPolicy: "allowedWithoutPermission",
    systemMessageDescription: {
      prefix: `特定のタスクを専門化されたサブエージェントに委譲する場合は、${BuiltInToolNames.SpawnSubagent} ツールを使用してください。サブエージェントからの結果はツール結果として返されます。例:`,
      exampleArgs: [
        ["prompt", "リポジトリ内のテスト失敗の原因を調査して報告してください"],
        ["subagent_name", subagentNames[0] ?? "agent-name"],
      ],
    },
  };
};
