import type { ChatHistoryItem } from "core/index.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { compactChatHistory } from "./compaction.js";
import {
  registerFlowServices,
  ScriptedLlm,
  testModel,
} from "./ui/__tests__/TUIChat.flowHarness.js";

const sent = vi.hoisted(() => ({ rebase: vi.fn() }));

vi.mock("./stream/sentHistory.js", async (actual) => ({
  ...(await actual<typeof import("./stream/sentHistory.js")>()),
  rebaseLoopRun: sent.rebase,
}));

const history: ChatHistoryItem[] = [
  { message: { role: "user", content: "hello" }, contextItems: [] },
  { message: { role: "assistant", content: "hi" }, contextItems: [] },
];

/** A summary request that sends `text`, then runs `then`. */
const api = (
  text: string,
  then: (signal: AbortSignal) => void | Promise<void>,
) =>
  ({
    chatCompletionStream: (_body: unknown, signal: AbortSignal) =>
      (async function* () {
        yield { choices: [{ index: 0, delta: { content: text } }] };
        await then(signal);
      })(),
  }) as any;

describe("a compaction that does not complete", () => {
  beforeEach(() => registerFlowServices({ llm: new ScriptedLlm([]) }));
  afterEach(() => {
    sent.rebase.mockClear();
    vi.unstubAllEnvs();
  });

  it("changes nothing else when the person stopped it part way", async () => {
    const stop = new AbortController();
    await compactChatHistory(
      history,
      testModel,
      api("half a summary", () => stop.abort()),
      { abortController: stop },
    );
    expect(sent.rebase).not.toHaveBeenCalled();
  }, 60000);

  it("still moves the loop run when it completes", async () => {
    await compactChatHistory(
      history,
      testModel,
      api("a summary", () => {}),
      { abortController: new AbortController() },
    );
    expect(sent.rebase).toHaveBeenCalledTimes(1);
  }, 60000);

  it("does not read a stalled request as the person's stop", async () => {
    vi.stubEnv("CONTINUE_STREAM_STALL_SECONDS", "0.2");
    const stop = new AbortController();
    const work = compactChatHistory(
      history,
      testModel,
      api("half", () => new Promise<void>(() => {})),
      { abortController: stop },
    );

    await expect(work).rejects.toThrow("/model");
    expect(stop.signal.aborted).toBe(false);
  }, 60000);
});
