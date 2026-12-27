import { describe, expect, it, test } from "vitest";

import type { LoopPolicy, LoopState, TaskPlan } from "../index.js";

import { autoAnswerDecisions, autoAnswerPlanText } from "./autoAnswerPlan.js";
import {
  createLoop,
  holdQuestion,
  holdQuestionResult,
  setLoopPolicy,
  startItemRun,
} from "./loopMode.js";

const T0 = new Date("2026-11-12T10:00:00Z");
const PLAN = {
  items: [{ id: "1", text: "A", status: "pending" as const }],
  updatedAt: T0.toISOString(),
} as TaskPlan;

function loopAt(questions: LoopPolicy["questions"]): LoopState {
  const base = createLoop(PLAN, {
    now: T0,
    sessionTokens: 0,
    policy: { plan: "cautious", questions },
  });
  return startItemRun(base, "1", 0, T0, { sessionTokens: 0 });
}

function ask(loop: LoopState, kind: "blocking" | "assumption") {
  const r = holdQuestion(
    loop,
    {
      itemId: "1",
      question: "Staging API key?",
      kind,
      type: "access",
      assumption: "use a made-up key",
      options: ["sk-test (recommended)", "skip"],
    },
    T0,
  );
  if (!r.ok) throw new Error(r.error);
  return r;
}

describe("a loop's access question", () => {
  describe.each(["cautious", "automatic", "permissive"] as const)(
    "at %s",
    (level) => {
      test.each(["blocking", "assumption"] as const)(
        "%s: waits for the person",
        (kind) => {
          const r = ask(loopAt(level), kind);
          expect(r.question.decidedAlone).toBeFalsy();
          expect(r.question.answerId).toBeUndefined();
          expect(r.question.autoAnswer).toBeUndefined();
          expect(r.loop.autoDecisions ?? []).toHaveLength(0);
        },
      );
    },
  );

  test.each(["blocking", "assumption"] as const)(
    "%s at Delegate: nobody supplies it, and no option is taken",
    (kind) => {
      const r = ask(loopAt("delegate"), kind);
      expect(r.question.autoAnswer?.text).toMatch(/^Nobody can supply this/);
      expect(r.question.autoAnswer?.basis).toBe("none");
      const told = holdQuestionResult(r.question, false);
      expect(told).not.toContain("sk-test");
      expect(told).not.toContain("Answered automatically");
      expect(told).not.toContain("best judgment");
      expect(told).toContain("do not make up a value");
    },
  );

  test.each(["blocking", "assumption"] as const)(
    "%s held, then moved to Delegate: the same",
    (kind) => {
      const held = ask(loopAt("cautious"), kind);
      const moved = setLoopPolicy(held.loop, {
        plan: "cautious",
        questions: "delegate",
      });
      expect(moved.answers).toHaveLength(1);
      expect(moved.answers[0].text).toMatch(/^Nobody can supply this/);
    },
  );
});

describe("a plan's access decision", () => {
  const decisions = [
    {
      question: "Staging key?",
      type: "access" as const,
      options: ["sk-test", "skip"],
      pick: "sk-test",
    },
    { question: "Database?", options: ["sqlite", "postgres"] },
  ];

  it("is left open below Delegate", () => {
    expect(autoAnswerDecisions(decisions)).toEqual([
      { question: "Database?", answer: "sqlite" },
    ]);
    const file = [
      "# Plan",
      "",
      "## Decisions",
      "",
      "- Staging key?",
      "  - type: access",
      "  - options: sk-test | skip",
      "",
      "## To-dos",
      "",
      "- [ ] Test the upload",
      "",
    ].join("\n");
    expect(autoAnswerPlanText(file)).toMatchObject({
      ok: true,
      text: file,
      answers: [],
    });
  });

  it("at Delegate gets the nobody-can-supply line, never an option", () => {
    const answers = autoAnswerDecisions(decisions, true);
    expect(answers[0].answer).toMatch(/^Nobody can supply this/);
    expect(answers[1].answer).toBe("sqlite");
  });
});
