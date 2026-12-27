import { readFileSync } from "node:fs";

import { describe, expect, test } from "vitest";

import { ChatMessage } from "../../index.js";
import Gemini from "./Gemini.js";

async function run(response: unknown) {
  const g: any = Object.create(Gemini.prototype);
  const out: ChatMessage[] = [];
  let error: Error | undefined;
  async function* lines() {
    yield JSON.stringify(response);
  }
  try {
    for await (const m of g.processGeminiResponse(lines())) out.push(m);
  } catch (e) {
    error = e as Error;
  }
  return { out, error };
}

describe("the native Gemini stream", () => {
  test.each([
    [{ candidates: [{ finishReason: "MALFORMED_FUNCTION_CALL" }] }, /parsed/],
    [{ candidates: [{ finishReason: "SAFETY" }] }, /flagged for safety/],
    [{ promptFeedback: { blockReason: "OTHER" } }, /blockReason OTHER/],
  ])("%o is an error, not an empty reply", async (response, message) => {
    const { out, error } = await run(response);
    expect(out).toEqual([]);
    expect(error?.message).toMatch(message);
  });

  test("keeps the text sent before the stop", async () => {
    const { out, error } = await run({
      candidates: [
        { content: { parts: [{ text: "par" }] }, finishReason: "RECITATION" },
      ],
    });
    expect(out).toHaveLength(1);
    expect(error?.message).toContain("RECITATION");
  });

  test.each(["STOP", "MAX_TOKENS"])("%s raises nothing", async (reason) => {
    const { error } = await run({ candidates: [{ finishReason: reason }] });
    expect(error).toBeUndefined();
  });
});

// Read, not imported: core's build would follow the import out of core
test("core and the adapter describe every stop alike", () => {
  const table = (path: string) => {
    const source = readFileSync(new URL(path, import.meta.url), "utf8");
    const from = source.indexOf("const CHANGE_REQUEST");
    const to = source.indexOf("enum FinishReason {");
    expect(from).toBeGreaterThan(0);
    return source.slice(from, to).replace(/\r/g, "");
  };
  expect(table("./gemini-types.ts")).toBe(
    table("../../../packages/openai-adapters/src/util/gemini-types.ts"),
  );
});
