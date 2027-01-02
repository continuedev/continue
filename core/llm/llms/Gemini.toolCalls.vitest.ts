import { describe, expect, test } from "vitest";

import { ChatMessage } from "../../index.js";
import Gemini from "./Gemini.js";

async function* lines(parts: any[]) {
  yield JSON.stringify({
    candidates: [{ content: { parts }, finishReason: "STOP" }],
  });
}

async function run(parts: any[]): Promise<ChatMessage[]> {
  const g: any = Object.create(Gemini.prototype);
  const out: ChatMessage[] = [];
  for await (const m of g.processGeminiResponse(lines(parts))) out.push(m);
  return out;
}

describe("Gemini tool calls", () => {
  test("a functionCall part with no name is not forwarded as a call", async () => {
    // GenerateContentResponse part: functionCall { name?, args?, id? }
    const out = await run([
      { functionCall: { args: { path: "a.ts" } } },
      { functionCall: { name: "read_file", args: { path: "b.ts" } } },
    ]);
    const calls = out.flatMap((m) =>
      m.role === "assistant" ? (m.toolCalls ?? []) : [],
    );
    expect(calls).toHaveLength(1);
    expect(calls[0].function?.name).toBe("read_file");
  });
});
