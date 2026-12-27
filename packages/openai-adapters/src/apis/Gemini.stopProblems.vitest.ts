import { describe, expect, it } from "vitest";

import { GeminiApi } from "./Gemini.js";
import { geminiResponseToChatCompletion } from "./vertexNonStream.js";

const api = () =>
  new GeminiApi({ provider: "gemini", apiKey: "k" } as any) as any;

async function* stream(chunks: any[]) {
  for (const c of chunks) yield c;
}

async function run(input: any[]) {
  const chunks: any[] = [];
  let error: Error | undefined;
  try {
    for await (const c of api().processStreamResponse(
      stream(input),
      "gemini-2.5-pro",
    )) {
      chunks.push(c);
    }
  } catch (e) {
    error = e as Error;
  }
  return { chunks, error };
}

const usageMetadata = {
  promptTokenCount: 10,
  candidatesTokenCount: 0,
  totalTokenCount: 10,
};
const call = { functionCall: { name: "read_file", args: { path: "a" } } };

// Response shapes from the GenerateContentResponse reference
describe("a Gemini reply that did not end normally", () => {
  it.each([
    "MALFORMED_FUNCTION_CALL",
    "UNEXPECTED_TOOL_CALL",
    "TOO_MANY_TOOL_CALLS",
    "MALFORMED_RESPONSE",
    "MISSING_THOUGHT_SIGNATURE",
    "LANGUAGE",
    "OTHER",
  ])("%s fails the request and says so", async (finishReason) => {
    const { chunks, error } = await run([
      { candidates: [{ finishReason, index: 0 }], usageMetadata },
    ]);
    expect(error?.message).toContain(`(finishReason ${finishReason})`);
    expect(error?.message).not.toMatch(/try again|retry/i);
    // never a clean stop, and the tokens are still counted
    expect(chunks.map((c) => c.choices?.[0]?.finish_reason)).not.toContain(
      "stop",
    );
    expect(chunks.at(-1)?.usage?.prompt_tokens).toBe(10);
  });

  it("passes on the finishMessage", async () => {
    const { error } = await run([
      {
        candidates: [
          {
            finishReason: "MALFORMED_FUNCTION_CALL",
            finishMessage: "Malformed function call: print(x)",
          },
        ],
      },
    ]);
    expect(error?.message).toContain("Malformed function call: print(x)");
  });

  it("names why a reply was filtered, with or without usage", async () => {
    const { chunks, error } = await run([
      { candidates: [{ finishReason: "RECITATION" }] },
    ]);
    expect(error).toBeUndefined();
    const last = chunks.at(-1);
    expect(last.choices[0].finish_reason).toBe("content_filter");
    expect(last.stopDetail).toContain("existing published text");
    expect(last.stopDetail).toContain("(finishReason RECITATION)");
    // no token counts were sent, so none are reported
    expect(last.usage).toBeUndefined();
  });

  it("reports a blocked prompt as filtered, with its reason", async () => {
    const { chunks } = await run([
      {
        promptFeedback: { blockReason: "PROHIBITED_CONTENT" },
        usageMetadata,
      },
    ]);
    const last = chunks.at(-1);
    expect(last.choices[0].finish_reason).toBe("content_filter");
    expect(last.stopDetail).toContain("blocked the request before answering");
    expect(last.stopDetail).toContain("(blockReason PROHIBITED_CONTENT)");
  });

  it("runs a whole call that came before the output limit", async () => {
    const { chunks } = await run([
      {
        candidates: [
          { content: { parts: [call] }, finishReason: "MAX_TOKENS" },
        ],
        usageMetadata,
      },
    ]);
    expect(chunks.at(-1).choices[0].finish_reason).toBe("tool_calls");
  });

  it("carries the detail through the non-streaming request", async () => {
    const gemini = api();
    gemini.chatCompletionStream = () =>
      gemini.processStreamResponse(
        stream([{ promptFeedback: { blockReason: "SAFETY" } }]),
        "gemini-2.5-pro",
      );
    const reply = await gemini.chatCompletionNonStream({
      model: "gemini-2.5-pro",
      messages: [],
    });
    expect(reply.choices[0].finish_reason).toBe("content_filter");
    expect(reply.stopDetail).toContain("flagged for safety");
  });

  it("does the same on Vertex's non-streaming reply", () => {
    expect(() =>
      geminiResponseToChatCompletion(
        { candidates: [{ finishReason: "MALFORMED_FUNCTION_CALL" }] },
        "gemini-2.5-pro",
      ),
    ).toThrow(/could not be parsed/);
    const blocked = geminiResponseToChatCompletion(
      { promptFeedback: { blockReason: "BLOCKLIST" } },
      "gemini-2.5-pro",
    ) as any;
    expect(blocked.choices[0].finish_reason).toBe("content_filter");
    expect(blocked.stopDetail).toContain("(blockReason BLOCKLIST)");
  });
});
