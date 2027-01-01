import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  ENTER,
  heldTurn,
  registerFlowServices,
  renderFlow,
  resetFlowState,
  ScriptedLlm,
  stopWithEsc,
  textTurn,
  tick,
  type,
  waitUntil,
  type ScriptTurn,
} from "./TUIChat.flowHarness.js";

/** A compaction check held until released, when a test asks for it. */
const compaction = vi.hoisted(() => ({
  hold: undefined as Promise<void> | undefined,
  started: false,
  signal: undefined as AbortSignal | undefined,
}));

vi.mock("../../stream/streamChatResponse.autoCompaction.js", async (actual) => {
  const real =
    await actual<
      typeof import("../../stream/streamChatResponse.autoCompaction.js")
    >();
  return {
    ...real,
    handleAutoCompaction: async (
      ...args: Parameters<typeof real.handleAutoCompaction>
    ) => {
      if (!compaction.hold) return real.handleAutoCompaction(...args);
      compaction.started = true;
      compaction.signal = (args[3] as any)?.abortController?.signal;
      await compaction.hold;
      return {
        chatHistory: args[0],
        compactionIndex: null,
        wasCompacted: false,
      };
    },
  };
});

describe("TUIChat - Stop really stops", () => {
  beforeEach(async () => {
    compaction.hold = undefined;
    compaction.started = false;
    compaction.signal = undefined;
    await resetFlowState();
  });
  afterEach(resetFlowState);

  it("an old turn that ends late does not clear the new turn's state", async () => {
    // A request that does not notice the stop at once, as a slow tool or
    // server does not
    let finishFirst!: () => void;
    let firstStarted = false;
    const first: ScriptTurn = async () => {
      firstStarted = true;
      await new Promise<void>((r) => (finishFirst = r));
      return textTurn("late");
    };
    const second = heldTurn(textTurn("the second answer"));
    const llm = new ScriptedLlm([first, second.turn]);
    await registerFlowServices({ llm });
    const ui = renderFlow();
    try {
      await type(ui.stdin, "first question");
      await type(ui.stdin, ENTER);
      await waitUntil(() => firstStarted, "the first request", ui.lastFrame);
      await stopWithEsc(ui.stdin);

      await type(ui.stdin, "second question");
      await type(ui.stdin, ENTER);
      await waitUntil(
        () => llm.requests.length === 2,
        "the second request",
        ui.lastFrame,
      );
      finishFirst();
      await tick(1000);

      expect(ui.lastFrame()).toContain("esc to interrupt");
      // and it can still be stopped
      await stopWithEsc(ui.stdin);
      await waitUntil(second.wasAborted, "the second to stop", ui.lastFrame);
    } finally {
      second.release();
      ui.unmount();
    }
  }, 90000);

  it("stops the compaction before a turn, and does not send the message", async () => {
    let release!: () => void;
    compaction.hold = new Promise<void>((r) => (release = r));
    const llm = new ScriptedLlm([textTurn("should not be asked")]);
    await registerFlowServices({ llm });
    const ui = renderFlow();
    try {
      await type(ui.stdin, "summarise then answer");
      await type(ui.stdin, ENTER);
      await waitUntil(() => compaction.started, "compaction", ui.lastFrame);
      await stopWithEsc(ui.stdin);
      release();
      await tick(1500);

      expect(compaction.signal?.aborted).toBe(true);
      expect(llm.requests).toHaveLength(0);
    } finally {
      release();
      ui.unmount();
    }
  }, 90000);
});
