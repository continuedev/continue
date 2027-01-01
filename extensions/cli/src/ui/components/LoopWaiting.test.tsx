import fs from "fs";
import os from "os";
import path from "path";
import { pathToFileURL } from "url";

import type { LoopState, TaskPlan } from "core/index.js";
import {
  createLoop,
  endReplan,
  enterWait,
  startReplan,
  stopLoop,
} from "core/util/loopMode.js";
import { render } from "ink-testing-library";
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { resetLoopMemory } from "../../loop/loopSession.js";
import {
  getSessionLoop,
  getSessionPlanFile,
  getSessionTaskPlan,
  updateSessionLoop,
  updateSessionPlanFile,
  updateSessionTaskPlan,
} from "../../session.js";

import { LoopInbox, LoopStrip } from "./LoopInbox.js";

const ENTER = "\r";
const DOWN = "\x1b[B";

const PLAN: TaskPlan = {
  items: [
    { id: "1", text: "Pick the grammar", status: "pending" },
    { id: "2", text: "Write the lexer", status: "pending" },
  ],
  updatedAt: "2026-12-24T10:00:00Z",
};
const NEW_PLAN: TaskPlan = {
  ...PLAN,
  items: [...PLAN.items, { id: "3", text: "Docs", status: "pending" }],
};

const base = () =>
  createLoop(PLAN, { now: new Date(), sessionTokens: 0, autonomy: "auto" });

const waitingLoop = (): LoopState => {
  const loop = base();
  return enterWait(
    {
      ...loop,
      questions: [
        {
          id: "q1",
          itemId: "1",
          question: "Which database?",
          kind: "blocking",
          options: ["SQLite", "Postgres"],
          askedAt: "2026-12-24T10:00:00Z",
        },
      ],
      items: loop.items.map((i: LoopState["items"][number]) =>
        i.id === "1" ? { ...i, status: "waiting" as const } : i,
      ),
    },
    new Date(),
  );
};

const tick = () => new Promise((resolve) => setTimeout(resolve, 30));

describe("the terminal's loop waiting states", () => {
  let dir: string;

  beforeEach(() => {
    resetLoopMemory();
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "cn-wait-"));
    updateSessionPlanFile(undefined);
    updateSessionTaskPlan(PLAN);
  });

  afterEach(() => {
    updateSessionLoop(undefined);
    updateSessionTaskPlan(undefined);
    updateSessionPlanFile(undefined);
    resetLoopMemory();
    vi.useRealTimers();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  async function inbox(loop: LoopState) {
    updateSessionLoop(loop);
    const ui = render(<LoopInbox onClose={() => {}} />);
    await tick();
    return ui;
  }

  const press = async (ui: ReturnType<typeof render>, ...keys: string[]) => {
    for (const key of keys) {
      ui.stdin.write(key);
      await tick();
    }
  };

  it("offers Go on with defaults, naming the default", async () => {
    const ui = await inbox(waitingLoop());
    expect(ui.lastFrame()).toContain("Waiting for your answer to q1 · 0s");
    expect(ui.lastFrame()).toContain("❯ Go on with defaults");
    expect(ui.lastFrame()).toContain(
      `q1 (item 1): "SQLite" (the agent's first option)`,
    );
    await press(ui, ENTER);
    expect(getSessionLoop()?.answers.map((a) => a.text)).toEqual(["SQLite"]);
    expect(getSessionLoop()?.status).toBe("running");
    ui.unmount();
  });

  it("rejects a re-plan and puts the plan file back", async () => {
    const file = path.join(dir, "p.md");
    fs.writeFileSync(file, "the new plan");
    const uri = pathToFileURL(file).href;
    updateSessionPlanFile(uri);
    updateSessionTaskPlan(NEW_PLAN);
    const loop = endReplan(
      startReplan(base(), 0, new Date(), {
        plan: PLAN,
        checkIn: "due",
        file: { uri, markdown: "the old plan" },
      }),
      NEW_PLAN,
    ).loop;
    const ui = await inbox(loop);
    expect(ui.lastFrame()).toContain("Reject the new plan");
    expect(ui.lastFrame()).toContain(
      "Reject keeps the previous plan. The loop runs item 1",
    );
    // Write a note, Continue, Reject
    await press(ui, DOWN, DOWN, ENTER);
    expect(fs.readFileSync(file, "utf-8")).toBe("the old plan");
    expect(getSessionTaskPlan()?.items.map((i) => i.id)).toEqual(["1", "2"]);
    expect(getSessionLoop()?.lastItemId).toBe("1");
    ui.unmount();
  });

  it("stops using an unread plan file the re-plan overwrote", async () => {
    const file = path.join(dir, "p.md");
    fs.writeFileSync(file, "the new plan");
    const uri = pathToFileURL(file).href;
    updateSessionPlanFile(uri);
    updateSessionTaskPlan(NEW_PLAN);
    const loop = endReplan(
      startReplan(base(), 0, new Date(), {
        plan: PLAN,
        checkIn: "due",
        file: { uri },
      }),
      NEW_PLAN,
    ).loop;
    const ui = await inbox(loop);
    await press(ui, DOWN, DOWN, ENTER);
    expect(getSessionLoop()?.lastItemId).toBe("1");
    expect(fs.readFileSync(file, "utf-8")).toBe("the new plan");
    expect(getSessionPlanFile()).toBeUndefined();
    ui.unmount();
  });

  it("raises the limit to resume after a rounds stop", async () => {
    const ui = await inbox(
      stopLoop({ ...base(), round: 5 }, "rounds", "limit"),
    );
    expect(ui.lastFrame()).toContain(
      "Resume with the rounds limit raised from 5 to 10",
    );
    expect(ui.lastFrame()).not.toContain("Resume the loop");
    // Write a note, then the raise
    await press(ui, DOWN, ENTER);
    expect(getSessionLoop()?.status).toBe("running");
    expect(getSessionLoop()?.budget.maxRounds).toBe(10);
    ui.unmount();
  });

  it("takes another limit, saying what to choose for a used one", async () => {
    const ui = await inbox(
      stopLoop({ ...base(), round: 5 }, "rounds", "limit"),
    );
    await press(ui, DOWN, DOWN, ENTER);
    expect(ui.lastFrame()).toContain(
      "Rounds limit: 5, all used. New limit (6 to 50):",
    );
    await press(ui, "\x7f", "\x7f", "5", ENTER);
    expect(ui.lastFrame()).toContain(
      "5 rounds are used: choose a limit from 6 to 50.",
    );
    expect(getSessionLoop()?.status).toBe("stopped");
    ui.unmount();
  });

  it("says above the prompt how long it has waited", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
    updateSessionLoop(waitingLoop());
    const ui = render(<LoopStrip />);
    expect(ui.lastFrame()).toContain("waiting 0s");
    await vi.advanceTimersByTimeAsync(180_000);
    await tick();
    expect(ui.lastFrame()).toContain("waiting 3m");
    ui.unmount();
  });
});
