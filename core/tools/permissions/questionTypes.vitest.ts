import { describe, expect, it } from "vitest";

import { QUESTION_TYPES as LOOP_QUESTION_TYPES } from "../../util/loopMode";
import { evaluateToolPolicyWithRules } from "./evaluate";
import {
  DEFAULT_POLICY_LEVELS,
  normalizePolicy,
  QUESTION_TYPES,
  questionDecider,
  type PolicyLevel,
  type PolicySettings,
} from "./policy";
import { parsePolicyFile } from "./settingsFile";

const VALID = "access, irreversible, security, cost, scope, design, detail";

describe("one list of question types", () => {
  it("is the same list for the policy and the loop, access included", () => {
    expect(LOOP_QUESTION_TYPES).toBe(QUESTION_TYPES);
    expect(QUESTION_TYPES.join(", ")).toBe(VALID);
  });

  it("keeps a saved youDecide: [access]", () => {
    const r = parsePolicyFile("questions:\n  youDecide: [access]\n");
    expect(r.settings.questions?.youDecide).toEqual(["access"]);
    expect(r.notices).toEqual([]);
  });

  it("reports an unknown saved type with the valid names", () => {
    const r = parsePolicyFile(
      "questions:\n  youDecide: [bogus, scope]\n  agentDecides: [detail, nope]\n",
    );
    expect(r.settings.questions?.youDecide).toEqual(["scope"]);
    expect(r.settings.questions?.agentDecides).toEqual(["detail"]);
    expect(r.notices).toEqual([
      `permissions.yaml: questions.youDecide: "bogus" is not a question type, so it was ignored. Use ${VALID}.`,
      `permissions.yaml: questions.agentDecides: "nope" is not a question type, so it was ignored. Use ${VALID}.`,
    ]);
  });

  it("reports a value that is not a list", () => {
    const { policy, problems } = normalizePolicy({
      questions: { youDecide: "scope" },
    });
    expect(policy.questions?.youDecide).toBeUndefined();
    expect(problems.join("\n")).toContain(
      `questions.youDecide: write a list of question types, such as [scope]. Use ${VALID}.`,
    );
  });

  it("reports access given to the agent, which it cannot have", () => {
    const { policy, problems } = normalizePolicy({
      questions: { agentDecides: ["access", "detail"] },
    });
    expect(policy.questions?.agentDecides).toEqual(["detail"]);
    expect(problems.join("\n")).toContain(
      "questions.agentDecides: access is always yours",
    );
  });
});

describe("an access question is the person's below Delegate", () => {
  const settings = (
    questions: PolicyLevel,
    lists: PolicySettings["questions"] = {},
  ): PolicySettings => ({
    levels: { ...DEFAULT_POLICY_LEVELS, questions },
    questions: lists,
  });

  it.each(["manual", "cautious", "automatic", "permissive"] as const)(
    "%s, whatever the lists say",
    (level) => {
      for (const lists of [
        {},
        { youDecide: [] },
        { youDecide: [], agentDecides: ["access" as const] },
      ]) {
        expect(questionDecider(settings(level, lists), "access")).toBe(
          "person",
        );
      }
    },
  );
});

describe("the question settings do not change an edit's review", () => {
  const variants: [string, PolicyLevel, PolicySettings["questions"]][] = [
    ["defaults", "cautious", undefined],
    ["everything mine", "manual", { youDecide: [...QUESTION_TYPES] }],
    [
      "everything the agent's",
      "permissive",
      { youDecide: [], agentDecides: [...QUESTION_TYPES] },
    ],
    ["delegate", "delegate", { youDecide: ["access"], delivery: "wait" }],
  ];

  it.each(["manual", "cautious", "permissive"] as const)(
    "Edits at %s gives the same evaluation",
    (edits) => {
      const evaluate = (
        level: PolicyLevel,
        lists: PolicySettings["questions"],
      ) =>
        evaluateToolPolicyWithRules({
          tool: { group: "Built-In" } as any,
          toolName: "single_find_and_replace",
          basePolicy: "allowedWithPermission",
          parsedArgs: {
            filepath: "src/a.ts",
            old_string: "a",
            new_string: "b",
          },
          permissions: undefined,
          approval: {
            levels: { ...DEFAULT_POLICY_LEVELS, edits, questions: level },
            ...(lists ? { questions: lists } : {}),
          } as PolicySettings,
        });
      const [, level, lists] = variants[0];
      const expected = evaluate(level, lists);
      expect(expected.policy).toBe(
        edits === "permissive"
          ? "allowedWithoutPermission"
          : "allowedWithPermission",
      );
      for (const [name, otherLevel, otherLists] of variants.slice(1)) {
        expect(evaluate(otherLevel, otherLists), name).toEqual(expected);
      }
    },
  );
});
