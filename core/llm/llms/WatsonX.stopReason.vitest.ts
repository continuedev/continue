import { describe, expect, test, vi } from "vitest";

const chunks = vi.hoisted(() => ({ list: [] as any[] }));
vi.mock("@continuedev/fetch", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@continuedev/fetch")>()),
  streamSse: async function* () {
    for (const c of chunks.list) yield c;
  },
}));

import { ChatMessage } from "../../index.js";
import WatsonX from "./WatsonX.js";

async function run(): Promise<ChatMessage[]> {
  // Skip the constructor and the token request.
  const w: any = Object.create(WatsonX.prototype);
  w.updateWatsonxToken = async () => {};
  w._getEndpoint = () => "http://watsonx.test/chat";
  w._getHeaders = () => ({});
  w.fetch = async () => ({});
  const out: ChatMessage[] = [];
  for await (const m of w._streamChat(
    [{ role: "user", content: "hi" }],
    new AbortController().signal,
    { model: "m" },
  )) {
    out.push(m);
  }
  return out;
}

describe("WatsonX stop reason", () => {
  test("the finish_reason goes onto the usage that follows it", async () => {
    chunks.list = [
      { choices: [{ delta: { content: "Hi" }, finish_reason: "stop" }] },
      { choices: [{ delta: {}, finish_reason: "length" }] },
      {
        choices: [],
        usage: { prompt_tokens: 5, completion_tokens: 7, total_tokens: 12 },
      },
    ];
    const out = await run();
    const withUsage = out.filter((m) => (m as any).usage);
    expect(withUsage).toHaveLength(1);
    expect((withUsage[0] as any).usage).toMatchObject({
      promptTokens: 5,
      completionTokens: 7,
      response: { stopReason: "length" },
    });
  });

  test("a usage with no finish_reason before it is cut off", async () => {
    chunks.list = [
      { choices: [{ delta: { content: "Hi" }, finish_reason: null }] },
      { choices: [], usage: { prompt_tokens: 1, completion_tokens: 1 } },
    ];
    await expect(run()).rejects.toThrow(
      /ended before the response was complete/,
    );
  });
});
