// Modified in the "Continue非公式日本語版" fork (© Schwarzemona) - see FORK_CHANGES.md
import { askQuestionTool as coreAskQuestionTool } from "core/tools/definitions/askQuestion.js";

import { quizService } from "../services/QuizService.js";

import { Tool } from "./types.js";

export const askQuestionTool: Tool = {
  name: "AskQuestion",
  displayName: "Ask Question",
  description: coreAskQuestionTool.function.description,
  parameters: {
    type: "object",
    // core 定義に揃え、`question` のみ必須とする（自由記述の質問を許す）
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
        description: "ユーザーが入力せずにEnterを押した場合の既定の回答",
      },
    },
  },
  readonly: true,
  isBuiltIn: true,
  run: async (args: {
    question: string;
    options?: string[];
    defaultAnswer?: string;
  }): Promise<string> => {
    const { question, options, defaultAnswer } = args;

    const answer = await quizService.askQuestion({
      question,
      options,
      defaultAnswer,
    });

    if (options && options.length > 0) {
      const selectedIndex = options.indexOf(answer);
      if (selectedIndex !== -1) {
        return `ユーザーが選択肢 ${selectedIndex + 1} を選択: "${answer}"`;
      }
      return `ユーザーが自由記述で回答: "${answer}"`;
    }

    return `ユーザーの回答: "${answer}"`;
  },
};
