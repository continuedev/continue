// File name: getTerminalOutput.ts
// © 2026 Schwarzemona All rights reserved.
import type { Tool } from "../..";
import { BUILT_IN_GROUP_NAME, BuiltInToolNames } from "../builtIn";

export const getTerminalOutputTool: Tool = {
  type: "function",
  displayTitle: "Terminal Output",
  wouldLikeTo: "{{{ toolCallId }}}のターミナル出力を取得します",
  isCurrently: "{{{ toolCallId }}}のターミナル出力を取得中",
  hasAlready: "{{{ toolCallId }}}のターミナル出力取得に成功",
  hasFailed: "{{{ toolCallId }}}のターミナル出力取得に失敗",
  hasCanceled: "ターミナル出力の取得を中止しました",
  readonly: true,
  isInstant: true,
  group: BUILT_IN_GROUP_NAME,
  function: {
    name: BuiltInToolNames.GetTerminalOutput,
    description:
      "バックグラウンド化されたターミナル実行の状態・終了状況・出力を取り出します。toolCallId を省略すると実行中/保持中のIDを一覧します。",
    parameters: {
      type: "object",
      properties: {
        toolCallId: {
          type: "string",
          description:
            "run_terminal_command のツールコールID。省略時は一覧のみを返します。",
        },
      },
    },
  },
  defaultToolPolicy: "allowedWithoutPermission",
  systemMessageDescription: {
    prefix: `待機せずにバックグラウンドへ回した端末コマンドの結果を取り出すには、${BuiltInToolNames.GetTerminalOutput} ツールを使用してください。実行中IDの確認だけなら toolCallId を省略できます。`,
    exampleArgs: [["toolCallId", "the-tool-call-id"]],
  },
  toolCallIcon: "CommandLineIcon",
};
