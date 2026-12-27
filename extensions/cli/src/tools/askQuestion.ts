import { QUESTION_TYPES } from "core/tools/permissions/policy.js";
import { NOBODY_CAN_SUPPLY } from "core/util/autoAnswer.js";

import { notifyPerson } from "../notify/attention.js";
import { services } from "../services/index.js";
import { quizService } from "../services/QuizService.js";
import { answerIfIdgaf } from "../util/idgafQuestions.js";
import {
  heldQuestionResult,
  holdPendingQuestion,
} from "../util/pendingQuestions.js";

import { Tool } from "./types.js";

export const askQuestionTool: Tool = {
  name: "AskQuestion",
  displayName: "Ask Question",
  description: `Ask the person one question. An interactive run waits for the answer; in continuous serve and headless runs the question is held for the person and the result says how to go on. Use it for a preference or trade-off that would change the result and that reading the code cannot settle; facts about the code are found, not asked. Give two to four options with your recommended one first and in defaultAnswer; the person can always answer in their own words, so do not add "other". Set type to what a wrong answer would cost: access (something only the person can supply), irreversible, security, cost, scope, design or detail. If the answer does not come, decide a small thing with your default and say so; a choice that is the person's goes in PresentPlan's decisions in plan mode and is not settled by you.`,
  parameters: {
    type: "object",
    required: ["question", "options"],
    properties: {
      question: {
        type: "string",
        description: "The question to ask the user",
      },
      options: {
        type: "array",
        description:
          "Two to four choices, your recommended one first. Leave empty only if the person must answer in their own words.",
        items: {
          type: "string",
        },
      },
      defaultAnswer: {
        type: "string",
        description:
          "Your recommended answer, used if the person presses Enter without choosing",
      },
      type: {
        type: "string",
        enum: [...QUESTION_TYPES],
        description: "What a wrong answer would cost",
      },
    },
  },
  readonly: true,
  isBuiltIn: true,
  run: async (args: {
    question: string;
    options?: string[];
    defaultAnswer?: string;
    type?: string;
  }): Promise<string> => {
    const { question, options, defaultAnswer } = args;

    // Questions is Delegate: nobody is asked, in the TUI, headless or serve
    const auto = answerIfIdgaf({
      question,
      options,
      pick: defaultAnswer,
      type: args.type,
    });
    if (auto) {
      if (args.type === "access") {
        return `${NOBODY_CAN_SUPPLY} (${auto.source}). Nobody was asked; skip what needs it and say so in your summary.`;
      }
      return `${auto.line} (${auto.source}). Nobody was asked; go on with it and say so in your summary.`;
    }

    // cn serve and headless runs: nobody is at a question box, so the
    // question is held in the inbox (serve /state) and the model goes on with
    // its default; the answer, if one comes, arrives as a later message.
    if (services.toolPermissions.isHeadless()) {
      return heldQuestionResult(
        holdPendingQuestion({
          question,
          options,
          defaultAnswer,
          type: args.type,
        }),
      );
    }

    notifyPerson({ kind: "question" });
    const answer = await quizService.askQuestion({
      question,
      options,
      defaultAnswer,
    });

    if (options && options.length > 0) {
      const selectedIndex = options.indexOf(answer);
      if (selectedIndex !== -1) {
        return `User selected option ${selectedIndex + 1}: "${answer}"`;
      }
      return `User provided custom answer: "${answer}"`;
    }

    return `User answered: "${answer}"`;
  },
};
