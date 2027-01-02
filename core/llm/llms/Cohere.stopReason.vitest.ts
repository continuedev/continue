import { describe, expect, test, vi } from "vitest";

// Feed the parsed events; Cohere.vitest.ts covers the request side.
const streamed = vi.hoisted(() => ({ list: [] as any[] }));
vi.mock("@continuedev/fetch", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@continuedev/fetch")>()),
  streamSse: async function* () {
    for (const e of streamed.list) yield e;
  },
}));

import { ChatMessage } from "../../index.js";
import Cohere, { cohereMessageEndUsage, cohereStopReason } from "./Cohere.js";

// The message-end events are the ones recorded in Cohere.vitest.ts.
const COMPLETE_END =
  '{"type":"message-end","delta":{"finish_reason":"COMPLETE","usage":{"billed_units":{"input_tokens":1,"output_tokens":9},"tokens":{"input_tokens":496,"output_tokens":11},"cached_tokens":448}}}';
const TOOL_CALL_END =
  '{"type":"message-end","delta":{"finish_reason":"TOOL_CALL","usage":{"billed_units":{"input_tokens":17,"output_tokens":9},"tokens":{"input_tokens":1174,"output_tokens":36},"cached_tokens":0}}}';

async function run(events: string[]): Promise<ChatMessage[]> {
  streamed.list = events.map((e) => JSON.parse(e));
  const cohere = new Cohere({
    apiKey: "test-api-key",
    model: "command-a-03-2025",
    apiBase: "https://api.cohere.com/v2/",
  });
  (cohere as any).fetch = async () => ({ status: 200 });
  const out: ChatMessage[] = [];
  for await (const m of (cohere as any)._streamChat(
    [{ role: "user", content: "hello" }],
    new AbortController().signal,
    { model: "command-a-03-2025", stream: true },
  )) {
    out.push(m);
  }
  return out;
}

const textEvents = [
  '{"type":"content-delta","index":0,"delta":{"message":{"content":{"text":"Hello!"}}}}',
];

describe("Cohere stop reason", () => {
  test("COMPLETE becomes stop on the usage", async () => {
    const out = await run([...textEvents, COMPLETE_END]);
    const last = out.at(-1) as any;
    expect(last.usage).toEqual({
      promptTokens: 496,
      completionTokens: 11,
      promptTokensDetails: { cachedTokens: 448 },
      response: { stopReason: "stop" },
    });
  });

  test("zero cached tokens set no cache field", async () => {
    const out = await run([TOOL_CALL_END]);
    expect((out.at(-1) as any).usage).toEqual({
      promptTokens: 1174,
      completionTokens: 36,
      response: { stopReason: "tool_calls" },
    });
  });

  test("a finish_reason without token counts gives no usage", async () => {
    const out = await run([
      ...textEvents,
      '{"type":"message-end","delta":{"finish_reason":"COMPLETE"}}',
    ]);
    expect(out.some((m) => (m as any).usage)).toBe(false);
    expect(
      cohereMessageEndUsage({ finish_reason: "COMPLETE" }),
    ).toBeUndefined();
    expect(
      cohereMessageEndUsage({
        finish_reason: "COMPLETE",
        usage: { cached_tokens: 5, tokens: { input_tokens: 10 } },
      }),
    ).toBeUndefined();
  });

  test("TOOL_CALL becomes tool_calls on the usage", async () => {
    const out = await run([TOOL_CALL_END]);
    expect((out.at(-1) as any).usage.response).toEqual({
      stopReason: "tool_calls",
    });
  });

  test("another value passes through unchanged", () => {
    expect(cohereStopReason("MAX_TOKENS")).toBe("MAX_TOKENS");
    expect(cohereStopReason("SOMETHING_NEW")).toBe("SOMETHING_NEW");
    expect(cohereStopReason(undefined)).toBeUndefined();
    expect(cohereStopReason("")).toBeUndefined();
  });

  test("a stream with no message-end is cut off", async () => {
    await expect(run(textEvents)).rejects.toThrow(
      /ended before the response was complete/,
    );
  });
});
