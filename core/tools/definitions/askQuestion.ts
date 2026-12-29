// File name: askQuestion.ts
// © 2026 Schwarzemona All rights reserved.
import type { Tool } from "../..";
import { BUILT_IN_GROUP_NAME, BuiltInToolNames } from "../builtIn";

export interface AskQuestionArgs {
  question: string;
  options?: string[];
  defaultAnswer?: string;
}

export const askQuestionTool: Tool = {
  type: "function",
  displayTitle: "Ask Question",
  wouldLikeTo: "「{{{ question }}}」を質問します",
  isCurrently: "「{{{ question }}}」の回答を待っています",
  hasAlready: "「{{{ question }}}」に回答しました",
  hasFailed: "「{{{ question }}}」の質問に失敗しました",
  hasCanceled: "「{{{ question }}}」の質問を中止しました",
  readonly: true,
  isInstant: false,
  group: BUILT_IN_GROUP_NAME,
  function: {
    name: BuiltInToolNames.AskQuestion,
    description: `作業を進める前に、要件、好み、または実装の詳細を確認するために、ユーザーに明確化のための質問を行います。回答はツール結果として返されます。`,
    parameters: {
      type: "object",
      required: ["question"],
      properties: {
        question: {
          type: "string",
          description: "ユーザーに質問する内容",
        },
        options: {
          type: "array",
          description:
            "選択肢のリスト。ユーザーに自由記述で回答させる場合は空の配列にしてください。",
          items: {
            type: "string",
          },
        },
        defaultAnswer: {
          type: "string",
          description:
            "ユーザーが入力せずに送信した場合の既定の回答。選択肢がある場合は既定で選択する選択肢。",
        },
      },
    },
  },
  defaultToolPolicy: "allowedWithoutPermission",
  systemMessageDescription: {
    prefix: `ユーザーへの明確化の質問が必要な場合は、${BuiltInToolNames.AskQuestion} ツールを使用してください。回答はツール結果として返されます。例:`,
    exampleArgs: [
      ["question", "どの実装方針で進めますか?"],
      ["options", '["方針A", "方針B"]'],
    ],
  },
};
