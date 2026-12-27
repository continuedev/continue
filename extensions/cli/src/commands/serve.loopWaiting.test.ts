import type { TaskPlan } from "core/index.js";
import { createLoop, enterWait, stopLoop } from "core/util/loopMode.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { resetLoopMemory } from "../loop/loopSession.js";
import {
  getSessionLoop,
  updateSessionLoop,
  updateSessionTaskPlan,
} from "../session.js";

import { handleLoopMessage } from "./serve.loop.js";

const PLAN: TaskPlan = {
  items: [{ id: "1", text: "Pick the grammar", status: "pending" }],
  updatedAt: "2026-12-24T10:00:00Z",
};

const base = () =>
  createLoop(PLAN, { now: new Date(), sessionTokens: 0, autonomy: "auto" });

describe("cn serve: waiting loop actions", () => {
  beforeEach(() => {
    resetLoopMemory();
    updateSessionTaskPlan(PLAN);
  });
  afterEach(() => {
    updateSessionLoop(undefined);
    updateSessionTaskPlan(undefined);
    resetLoopMemory();
  });

  it("takes loopAction defaults", () => {
    const loop = base();
    updateSessionLoop(
      enterWait(
        {
          ...loop,
          questions: [
            {
              id: "q1",
              itemId: "1",
              question: "Which?",
              kind: "blocking",
              assumption: "tabs",
              askedAt: "2026-12-24T10:00:00Z",
            },
          ],
          items: [{ ...loop.items[0], status: "waiting" }],
        },
        new Date(),
      ),
    );
    expect(handleLoopMessage({ loopAction: "defaults" })?.status).toBe(200);
    expect(getSessionLoop()?.answers.map((a) => a.text)).toEqual(["tabs"]);
  });

  it("refuses to reject when no re-plan waits", () => {
    updateSessionLoop(base());
    expect(handleLoopMessage({ loopAction: "reject" })).toEqual({
      status: 400,
      json: { error: "No re-planned plan can be rejected" },
    });
  });

  it("does not resume into the same rounds limit, and says what to send", () => {
    updateSessionLoop(stopLoop({ ...base(), round: 5 }, "rounds", "limit"));
    expect(handleLoopMessage({ loopAction: "resume" })).toEqual({
      status: 400,
      json: {
        error:
          'The loop stopped at its rounds limit (5 of 5). Send loopBudget {"maxRounds": 10} with loopAction "resume".',
      },
    });
    expect(
      handleLoopMessage({
        loopAction: "resume",
        loopBudget: { maxRounds: 8 },
      })?.status,
    ).toBe(200);
    expect(getSessionLoop()?.status).toBe("running");
    expect(getSessionLoop()?.budget.maxRounds).toBe(8);
  });
});
