import { describe, expect, it } from "vitest";
import type { ChatHistoryItem, LoopState, TaskPlan } from "..";
import {
  acceptReplan,
  answerLoop,
  createLoop,
  decideNext,
  endReplan,
  enterWait,
  holdQuestion,
  resumeLoop,
  startReplan,
  stopLoop,
} from "./loopMode";
import { takeReminders } from "./loopReminders";
import {
  formatWaited,
  goOnWithDefaults,
  loopDefaults,
  loopWaitingFor,
  rejectReplan,
  replanRejection,
  resumeWithRounds,
  roundsRaise,
} from "./loopWaiting";

const T0 = new Date("2026-12-24T10:00:00Z");
const at = (minutes: number) => new Date(T0.getTime() + minutes * 60_000);
const plan: TaskPlan = {
  items: [
    { id: "1", text: "A", status: "pending" },
    { id: "2", text: "B", status: "pending" },
  ],
  updatedAt: T0.toISOString(),
};
const ctx = { now: at(10), sessionTokens: 0 };
const loopOn = (autonomy: "supervised" | "auto" = "auto") =>
  createLoop(plan, { now: T0, sessionTokens: 0, autonomy });

/** Item 1 waiting on the given questions. */
function waitingOn(...questions: Array<Record<string, unknown>>): LoopState {
  let loop = loopOn();
  for (const q of questions) {
    const held = holdQuestion(
      loop,
      { itemId: "1", kind: "blocking", question: "Which?", ...q },
      T0,
    );
    if (!held.ok) throw new Error(held.error);
    loop = held.loop;
  }
  return enterWait(
    {
      ...loop,
      items: loop.items.map((i) =>
        i.id === "1" ? { ...i, status: "waiting" as const } : i,
      ),
    },
    at(1),
  );
}

describe("go on with defaults", () => {
  it("names the default of each question and answers with it", () => {
    const loop = waitingOn(
      { question: "DB?", options: ["SQLite", "Postgres"] },
      { question: "Style?", assumption: "tabs" },
      { question: "Lib?", options: ["a", "b (recommended)"] },
    );
    expect(loopDefaults(loop).map((d) => [d.text, d.basis])).toEqual([
      ["SQLite", "first"],
      ["tabs", "assumption"],
      ["b", "recommended"],
    ]);
    const result = goOnWithDefaults(loop, at(5));
    if (!result.ok) throw new Error(result.error);
    expect(result.loop.status).toBe("running");
    expect(result.loop.items[0].status).toBe("pending");
    expect(result.loop.answers.map((a) => a.text)).toEqual([
      "SQLite",
      "tabs",
      "b",
    ]);
  });

  it.each([
    ["an approval", { kind: "approval" }],
    ["a question with nothing to pick", {}],
    ["a type the person decides", { type: "irreversible", assumption: "drop" }],
  ])("offers none for %s", (_name, question) => {
    const loop = waitingOn(question);
    expect(loopDefaults(loop)).toEqual([]);
    const result = goOnWithDefaults(loop);
    expect(result).toMatchObject({ ok: false });
  });

  it("leaves an item alone when one of its questions has no default", () => {
    const loop = waitingOn(
      { question: "DB?", assumption: "SQLite" },
      { question: "Name?" },
    );
    expect(loopDefaults(loop)).toEqual([]);
  });

  it("offers nothing to a loop that is not waiting", () => {
    const loop = waitingOn({ assumption: "x" });
    expect(loopDefaults({ ...loop, status: "running" })).toEqual([]);
  });
});

const newPlan: TaskPlan = {
  items: [...plan.items, { id: "3", text: "C", status: "pending" }],
  updatedAt: T0.toISOString(),
};

/** A check-in re-plan that adds work waits on its card. */
function awaiting(file = true): LoopState {
  const started = startReplan(loopOn(), 4, at(2), {
    plan,
    checkIn: "due",
    ...(file ? { file: { uri: "file:///p.md", markdown: "old" } } : {}),
  });
  const ended = endReplan(started, newPlan, at(3));
  expect(ended.accept).toBe(false);
  return ended.loop;
}

describe("reject a re-plan", () => {
  it("says which item still runs and that the loop then stops", () => {
    const rejection = replanRejection(awaiting(), "file:///p.md")!;
    expect(rejection.nextItemId).toBe("1");
    expect(rejection.previous.file?.markdown).toBe("old");
    expect(rejection.description).toBe(
      "Keeps the previous plan. The loop runs item 1 (A) and then stops. The plan file goes back to what it was before the re-plan.",
    );
  });

  it("runs that item of the kept plan, then stops", () => {
    const result = rejectReplan(awaiting(), ctx);
    if (!result.ok) throw new Error(result.error);
    let loop = result.loop;
    expect(loop.status).toBe("running");
    expect(loop.waitedMs).toBe(7 * 60_000);
    expect(decideNext(loop, plan, ctx)).toEqual({
      kind: "run",
      itemId: "1",
    });
    loop = {
      ...loop,
      items: loop.items.map((i) =>
        i.id === "1" ? { ...i, status: "done" as const } : i,
      ),
    };
    const action = decideNext(loop, plan, ctx);
    expect(action).toMatchObject({ kind: "stop", reason: "stopped" });
    // Resume goes on with the kept plan
    const stopped = stopLoop(loop, "stopped", "x");
    const resumed = resumeLoop(stopped, ctx);
    expect(decideNext(resumed, plan, ctx)).toEqual({
      kind: "run",
      itemId: "2",
    });
  });

  it("stops at once when no item of the kept plan can run", () => {
    const base = awaiting();
    const done = {
      ...base,
      items: base.items.map((i) => ({ ...i, status: "failed" as const })),
    };
    expect(replanRejection(done, "file:///p.md")!.description).toBe(
      "Keeps the previous plan and stops now: no item of it can run. The plan file goes back to what it was before the re-plan.",
    );
    const result = rejectReplan(done, ctx);
    expect(result).toMatchObject({ ok: true, loop: { status: "stopped" } });
  });

  it("remembers which plan cards were rejected, and no later one", () => {
    const call = (id: string, name = "present_plan") =>
      ({
        message: { role: "assistant", content: "" },
        contextItems: [],
        toolCallStates: [{ toolCallId: id, toolCall: { function: { name } } }],
      }) as unknown as ChatHistoryItem;
    const history = [
      call("first"),
      call("x"),
      call("y"),
      call("z"),
      call("replan"),
      call("read", "read_file"),
    ];
    const result = rejectReplan(awaiting(), ctx, history);
    if (!result.ok) throw new Error(result.error);
    expect(result.loop.rejectedPlanCalls).toEqual(["replan"]);
  });

  it("gives back the notes and reminders the rejected re-plan consumed", () => {
    const noted = (id: string, delivered?: boolean) => ({
      id,
      text: id,
      route: "replan" as const,
      givenAt: T0.toISOString(),
      ...(delivered ? { delivered } : {}),
    });
    const base: LoopState = {
      ...loopOn(),
      answers: [noted("a1", true), noted("a2")],
      reminders: [
        {
          id: "r1",
          note: "n",
          when: "replan",
          fromItemId: "1",
          savedAt: T0.toISOString(),
        },
      ],
    };
    const taken = takeReminders(base, { kind: "replan" }, {}, at(2));
    const started = startReplan(taken.loop, 4, at(2), {
      plan,
      checkIn: "due",
    });
    const result = rejectReplan(endReplan(started, newPlan, at(3)).loop, ctx);
    if (!result.ok) throw new Error(result.error);
    // a1 went to an earlier re-plan that was accepted: it stays delivered
    expect(result.loop.answers.map((a) => !!a.delivered)).toEqual([
      true,
      false,
    ]);
    expect(result.loop.reminders?.[0].deliveredAt).toBeUndefined();
  });

  it("is not offered once the plan was accepted", () => {
    const accepted = acceptReplan(awaiting(), newPlan, ctx);
    expect(replanRejection(accepted, "file:///p.md")).toBeUndefined();
    expect(rejectReplan(accepted, ctx)).toMatchObject({ ok: false });
  });
});

describe("rounds limit", () => {
  const atLimit = () => {
    const loop = loopOn("supervised");
    return stopLoop({ ...loop, round: 3 }, "rounds", "limit", undefined, at(4));
  };

  it("proposes the level's rounds more", () => {
    expect(roundsRaise(atLimit())).toEqual({
      current: 3,
      used: 3,
      proposed: 6,
      max: 50,
    });
  });

  it("resumes with the raised limit, so it does not stop again", () => {
    const result = resumeWithRounds(atLimit(), 6, ctx);
    if (!result.ok) throw new Error(result.error);
    expect(result.loop.status).toBe("running");
    expect(result.loop.budget.maxRounds).toBe(6);
  });

  it("refuses a limit that is already used up, saying what to choose", () => {
    expect(resumeWithRounds(atLimit(), 3, ctx)).toEqual({
      ok: false,
      error: "3 rounds are used: choose a limit from 4 to 50.",
    });
  });

  it("says what to do at the highest limit", () => {
    const loop = atLimit();
    const full = {
      ...loop,
      round: 50,
      budget: { ...loop.budget, maxRounds: 50 },
    };
    expect(resumeWithRounds(full, 51, ctx)).toMatchObject({
      ok: false,
      error: expect.stringContaining("close the loop"),
    });
  });

  it("is offered for no other stop", () => {
    expect(roundsRaise(stopLoop(loopOn(), "stopped", "x"))).toBeUndefined();
  });
});

describe("what a loop waits for", () => {
  it("says it and since when", () => {
    expect(loopWaitingFor(waitingOn({ assumption: "x" }))).toEqual({
      text: "Waiting for your answer to q1",
      since: at(1).toISOString(),
    });
    expect(loopWaitingFor(waitingOn({ kind: "approval" }))?.text).toBe(
      "Waiting for your approval (q1)",
    );
    expect(loopWaitingFor(awaiting())).toEqual({
      text: "Waiting for you to accept or reject the new plan",
      since: at(3).toISOString(),
    });
    expect(
      loopWaitingFor(stopLoop(loopOn(), "tokens", "d", undefined, T0)),
    ).toEqual({
      text: "Waiting for you to resume or close (token budget used up)",
      since: T0.toISOString(),
    });
    expect(loopWaitingFor(stopLoop(loopOn(), "done", "d"))).toBeUndefined();
    expect(loopWaitingFor(loopOn())).toBeUndefined();
  });

  it("is over once answered", () => {
    const answered = answerLoop(
      waitingOn({ assumption: "x" }),
      { questionId: "q1", text: "y" },
      at(2),
    );
    expect(answered.ok && loopWaitingFor(answered.loop)).toBeUndefined();
  });

  it("formats the time", () => {
    expect(formatWaited(T0.toISOString(), at(0.75))).toBe("45s");
    expect(formatWaited(T0.toISOString(), at(12))).toBe("12m");
    expect(formatWaited(T0.toISOString(), at(65))).toBe("1h 05m");
  });
});
