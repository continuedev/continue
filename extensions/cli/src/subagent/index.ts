// Modified in the "Continue非公式日本語版" fork (© Schwarzemona) - see FORK_CHANGES.md
import { Tool } from "../tools/types.js";

export const SUBAGENT_TOOL_META: Tool = {
  name: "Subagent",
  displayName: "Subagent",
  // 一覧付きの本体は subagentTool() で core の spawn_subagent 定義から生成する。
  // ここは config 未初期化時の表示用なので、core 定義の先頭文に揃える。
  description:
    "モデルのrolesにsubagentを設定したサブエージェントを起動して、指定した特定のタスクを処理させます。サブエージェントはchatOptions.baseSystemMessageで設定したコンテキストで自律的に動作し、完了時に結果を一括で返します。",
  readonly: false,
  isBuiltIn: true,
  parameters: {
    type: "object",
    required: ["description", "prompt", "subagent_name"],
    properties: {
      description: {
        type: "string",
        description: "タスクの短い説明",
      },
      prompt: {
        type: "string",
        description: "エージェントに実行させるタスク",
      },
      subagent_name: {
        type: "string",
        description: "このタスクに使用する専門化されたエージェントの種類。",
      },
    },
  },
  run: async () => "",
};
