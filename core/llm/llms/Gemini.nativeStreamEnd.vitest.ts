import { describe, expect, it } from "vitest";

import Gemini from "./Gemini.js";

async function* chunks(parts: object[]) {
  for (const part of parts) yield JSON.stringify(part);
}

async function collect(
  parts: object[],
  signal = new AbortController().signal,
): Promise<string> {
  const gemini = Object.create(Gemini.prototype) as Gemini;
  let out = "";
  for await (const message of gemini.processGeminiResponse(
    chunks(parts),
    signal,
  )) {
    if (typeof message.content === "string") out += message.content;
    else if (Array.isArray(message.content)) {
      for (const part of message.content) {
        if (part.type === "text") out += part.text;
      }
    }
  }
  return out;
}

const part = (text: string, finishReason?: string) => ({
  candidates: [
    { content: { parts: [{ text }] }, ...(finishReason && { finishReason }) },
  ],
});

describe("native Gemini stream end", () => {
  it("returns the reply when the last chunk has a finishReason", async () => {
    await expect(collect([part("Hel"), part("lo", "STOP")])).resolves.toBe(
      "Hello",
    );
  });

  it("rejects content with no finishReason", async () => {
    await expect(collect([part("Hel")])).rejects.toThrow(
      /ended before the response was complete/,
    );
  });

  it("does not reject an aborted partial reply", async () => {
    const abort = new AbortController();
    abort.abort();
    await expect(collect([part("Hel")], abort.signal)).resolves.toBe("Hel");
  });

  it("does not reject an empty stream", async () => {
    await expect(collect([])).resolves.toBe("");
  });
});
