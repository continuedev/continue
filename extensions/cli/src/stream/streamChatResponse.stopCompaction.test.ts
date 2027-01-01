import type { ChatHistoryItem } from "core/index.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  registerFlowServices,
  resetFlowState,
  ScriptedLlm,
  testModel,
  type ScriptTurn,
} from "../ui/__tests__/TUIChat.flowHarness.js";

import { streamChatResponse } from "./streamChatResponse.js";

vi.mock("../compaction.js", async (actual) => ({
  ...(await actual<typeof import("../compaction.js")>()),
  shouldAutoCompact: () => true,
}));

describe("Stop during a compaction inside a turn", () => {
  beforeEach(resetFlowState);
  afterEach(resetFlowState);

  it("ends the summary request and sends nothing more", async () => {
    let asked: AbortSignal | undefined;
    const summary: ScriptTurn = (signal) => {
      asked = signal;
      return new Promise((resolve) =>
        signal.addEventListener("abort", () => resolve([]), { once: true }),
      );
    };
    const llm = new ScriptedLlm([summary]);
    await registerFlowServices({ llm });
    const history: ChatHistoryItem[] = [
      { message: { role: "user", content: "hello" }, contextItems: [] },
      { message: { role: "assistant", content: "hi" }, contextItems: [] },
      { message: { role: "user", content: "go on" }, contextItems: [] },
    ];
    const stop = new AbortController();
    const turn = streamChatResponse(history, testModel, llm.api, stop);
    await vi.waitFor(() => expect(asked).toBeDefined(), { timeout: 20000 });

    stop.abort();

    await vi.waitFor(() => expect(asked?.aborted).toBe(true), {
      timeout: 5000,
    });
    await turn;
    expect(llm.requests).toHaveLength(1);
  }, 60000);
});
