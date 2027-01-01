import { buildTaskPlan } from "core/util/taskPlan.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { updateSessionTaskPlan } from "../../session.js";
import { resetToolArgumentsExpanded } from "../toolArgumentsExpand.js";

import {
  ENTER,
  registerFlowServices,
  renderFlow,
  resetFlowState,
  ScriptedLlm,
  textTurn,
  toolTurn,
  type,
  waitUntil,
} from "./TUIChat.flowHarness.js";

const CTRL_O = "\x0f";

/**
 * Ctrl+O through the TUI: the transcript shows a tool call as one line with
 * its first argument, and the key lists every argument of the newest call
 * above the prompt, then hides them again.
 */
describe("TUIChat - tool call arguments", () => {
  beforeEach(async () => {
    await resetFlowState();
    resetToolArgumentsExpanded();
  });
  afterEach(async () => {
    await resetFlowState();
    resetToolArgumentsExpanded();
  });

  it("ctrl+o shows the last tool call's arguments in full, and hides them", async () => {
    const llm = new ScriptedLlm([
      toolTurn("TaskList", {
        items: [
          { text: "Read the code", status: "completed" },
          { text: "A step only the arguments show", status: "pending" },
        ],
      }),
      textTurn("list written"),
    ]);
    await registerFlowServices({ llm, mode: "normal" });
    const ui = renderFlow();
    // A session with a list offers the tool
    const built = buildTaskPlan(
      [{ text: "Read the code", status: "pending" }],
      {
        now: new Date(),
      },
    );
    if (!built.ok) throw new Error(built.error);
    updateSessionTaskPlan(built.plan);
    try {
      await type(ui.stdin, "write the list");
      await type(ui.stdin, ENTER);
      await waitUntil(
        () => ui.allOutput().includes("list written"),
        "the reply after the tool call",
        ui.lastFrame,
      );
      expect(ui.lastFrame()).not.toContain("Arguments of");

      await type(ui.stdin, CTRL_O);
      await waitUntil(
        () => (ui.lastFrame() ?? "").includes("Arguments of"),
        "the arguments above the prompt",
        ui.lastFrame,
      );
      const frame = ui.lastFrame() ?? "";
      expect(frame).toContain("· done · ctrl+o hides them");
      expect(frame).toContain("items:");
      expect(frame).toContain('"text": "A step only the arguments show"');

      await type(ui.stdin, CTRL_O);
      await waitUntil(
        () => !(ui.lastFrame() ?? "").includes("Arguments of"),
        "the arguments hidden again",
        ui.lastFrame,
      );
    } finally {
      ui.unmount();
    }
  });

  it("names the action that waits for an answer, on its own line", async () => {
    const llm = new ScriptedLlm([
      toolTurn("Bash", { command: "npm test" }),
      textTurn("skipped"),
    ]);
    await registerFlowServices({ llm, mode: "normal" });
    const ui = renderFlow();
    try {
      await type(ui.stdin, "run the tests");
      await type(ui.stdin, ENTER);
      await waitUntil(
        () =>
          (ui.lastFrame() ?? "").includes(
            "$ Terminal · npm test · waiting for you",
          ),
        "the line that names the waiting command",
        ui.lastFrame,
      );
    } finally {
      ui.unmount();
    }
  });
});
