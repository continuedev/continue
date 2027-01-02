import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  ENTER,
  messageText,
  registerFlowServices,
  renderFlow,
  resetFlowState,
  ScriptedLlm,
  textTurn,
  tick,
  type,
  waitUntil,
  type ScriptTurn,
} from "./TUIChat.flowHarness.js";

const threshold = vi.hoisted(() => ({ reached: false }));

vi.mock("../../compaction.js", async (actual) => ({
  ...(await actual<typeof import("../../compaction.js")>()),
  shouldAutoCompact: () => {
    const reached = threshold.reached;
    threshold.reached = false;
    return reached;
  },
  planCliCompaction: () => ({
    id: "plan-stall",
    spanStart: 0,
    spanEnd: 1,
  }),
}));

/** A request that sends nothing and does not end by itself. */
const silent: ScriptTurn = (signal) =>
  new Promise((resolve) =>
    signal.addEventListener("abort", () => resolve([]), { once: true }),
  );

describe("TUIChat - a stalled compaction before a turn", () => {
  beforeEach(async () => {
    threshold.reached = false;
    await resetFlowState();
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    await resetFlowState();
  });

  it("says so, sends the message uncompacted and leaves compacting", async () => {
    const llm = new ScriptedLlm([
      textTurn("first answer"),
      silent,
      textTurn("second answer"),
    ]);
    await registerFlowServices({ llm });
    const ui = renderFlow();
    try {
      await type(ui.stdin, "first question");
      await type(ui.stdin, ENTER);
      await waitUntil(
        () => ui.allOutput().includes("first answer"),
        "the first answer",
        ui.lastFrame,
      );
      await tick(500);

      vi.stubEnv("CONTINUE_STREAM_STALL_SECONDS", "0.3");
      threshold.reached = true;
      await type(ui.stdin, "second question");
      await type(ui.stdin, ENTER);
      await waitUntil(
        () => ui.allOutput().includes("second answer"),
        "the second answer",
        ui.lastFrame,
      );
      await tick(500);

      const sentMessages = llm.requests[2].messages.map(messageText);
      expect(sentMessages.join("\n")).toContain("second question");
      expect(ui.allOutput()).toContain("Auto-compaction error");
      expect(ui.lastFrame()).not.toContain("esc to interrupt");
      expect(ui.lastFrame()?.toLowerCase()).not.toContain("compacting");
    } finally {
      ui.unmount();
    }
  }, 90000);
});
