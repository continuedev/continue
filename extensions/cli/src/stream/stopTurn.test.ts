import type { ChatHistoryItem } from "core/index.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  registerFlowServices,
  resetFlowState,
  ScriptedLlm,
  testModel,
} from "../ui/__tests__/TUIChat.flowHarness.js";

import { handleAutoCompaction } from "./streamChatResponse.autoCompaction.js";
import { executeStreamedToolCalls } from "./streamChatResponse.helpers.js";

vi.mock("../compaction.js", async (actual) => ({
  ...(await actual<typeof import("../compaction.js")>()),
  planCliCompaction: () => ({
    id: "plan-stop",
    spanStart: 0,
    spanEnd: 1,
  }),
}));

/** What a stopped turn must not go on to do. */
describe("a stopped turn", () => {
  beforeEach(resetFlowState);
  afterEach(resetFlowState);

  it("runs none of the calls it had not started", async () => {
    await registerFlowServices({ llm: new ScriptedLlm([]) });
    const run = vi.fn(async () => "ran");
    const stop = new AbortController();
    stop.abort();

    const { chatHistoryEntries } = await executeStreamedToolCalls(
      [
        {
          id: "call_1",
          name: "Probe",
          arguments: {},
          argumentsStr: "{}",
          startNotified: false,
          tool: {
            name: "Probe",
            displayName: "Probe",
            description: "probe",
            parameters: { type: "object", properties: {} },
            readonly: true,
            isBuiltIn: true,
            run,
          },
        },
      ],
      undefined,
      false,
      stop.signal,
    );

    expect(run).not.toHaveBeenCalled();
    expect(chatHistoryEntries[0].status).toBe("canceled");
    expect(chatHistoryEntries[0].content).toContain("stopped the turn");
  });

  it("ends an automatic compaction's request and keeps the history as it was", async () => {
    let asked: AbortSignal | undefined;
    const api = {
      chatCompletionStream: (_body: unknown, signal: AbortSignal) =>
        (async function* () {
          asked = signal;
          yield {
            choices: [{ index: 0, delta: { content: "half a summary" } }],
          };
          await new Promise<void>((resolve) => {
            if (signal.aborted) return resolve();
            signal.addEventListener("abort", () => resolve(), { once: true });
          });
        })(),
    } as any;
    const history: ChatHistoryItem[] = [
      { message: { role: "user", content: "hello" }, contextItems: [] },
      { message: { role: "assistant", content: "hi" }, contextItems: [] },
    ];
    const stop = new AbortController();
    const work = handleAutoCompaction(history, testModel, api, {
      force: true,
      persistSession: false,
      systemMessage: "system",
      abortController: stop,
    } as any);
    await vi.waitFor(() => expect(asked).toBeDefined(), { timeout: 20000 });
    stop.abort();

    const result = await Promise.race([
      work,
      new Promise((r) => setTimeout(() => r("still compacting"), 10000)),
    ]);
    expect(result).toEqual({
      chatHistory: history,
      compactionIndex: null,
      wasCompacted: false,
    });
  }, 60000);
});
