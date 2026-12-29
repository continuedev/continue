// File name: writeChecklist.ts
// © 2026 Schwarzemona All rights reserved.
import type { Tool } from "../..";
import { BUILT_IN_GROUP_NAME, BuiltInToolNames } from "../builtIn";

export interface WriteChecklistArgs {
  checklist: string;
}

export const writeChecklistTool: Tool = {
  type: "function",
  displayTitle: "Checklist",
  wouldLikeTo: "タスクリストを作成・更新します",
  isCurrently: "タスクリストを作成・更新中",
  hasAlready: "タスクリストを作成・更新しました",
  hasFailed: "タスクリストの作成・更新に失敗しました",
  hasCanceled: "タスクリストの作成・更新を中止しました",
  readonly: false,
  isInstant: true,
  group: BUILT_IN_GROUP_NAME,
  function: {
    name: BuiltInToolNames.WriteChecklist,
    description:
      "タスクリストを作成または更新します。既存のリストはチャット履歴で確認できます。新しいリストの作成や既存リストの編集にこのツールを使用してください。",
    parameters: {
      type: "object",
      required: ["checklist"],
      properties: {
        checklist: {
          type: "string",
          description:
            "未完了タスクは - [ ]、完了タスクは - [x] で記述した、Markdown形式の完全なタスクリスト。チェックボックスをグループ化する場合を除き、見出しや追加内容包括は避けてください。リストは短めに保ち、各項目を具体的で実行可能なものにしてください。",
        },
      },
    },
  },
  defaultToolPolicy: "allowedWithoutPermission",
  systemMessageDescription: {
    prefix: `タスクリストを作成・更新して進捗を管理するには、${BuiltInToolNames.WriteChecklist} ツールを使用してください。例:`,
    exampleArgs: [["checklist", "- [ ] 最初のタスク\n- [ ] 次のタスク"]],
  },
};
