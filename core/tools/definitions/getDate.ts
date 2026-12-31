// File name: getDate.ts
// © 2026 Schwarzemona All rights reserved.
import type { Tool } from "../..";
import { BUILT_IN_GROUP_NAME, BuiltInToolNames } from "../builtIn";

export const getDateTool: Tool = {
  type: "function",
  displayTitle: "Get Date",
  wouldLikeTo: "現在の日時を取得します",
  isCurrently: "現在の日時を取得中",
  hasAlready: "現在の日時の取得に成功",
  hasFailed: "現在の日時の取得に失敗",
  hasCanceled: "現在の日時の取得を中止しました",
  readonly: true,
  isInstant: true,
  group: BUILT_IN_GROUP_NAME,
  function: {
    name: BuiltInToolNames.GetDate,
    description:
      "現在の日時をローカルタイムゾーンで返します(ISO 8601形式とタイムゾーン名)。引数はありません。",
    parameters: {
      type: "object",
      properties: {},
    },
  },
  defaultToolPolicy: "allowedWithoutPermission",
  systemMessageDescription: {
    prefix: `現在の日付・時刻が必要な場合、${BuiltInToolNames.GetDate} ツールを使用してください。日付は会話履歴からは分からないため、推測しないでください。例:`,
    exampleArgs: [],
  },
  toolCallIcon: "CalendarIcon",
};
