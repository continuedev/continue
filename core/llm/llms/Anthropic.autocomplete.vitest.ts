import { describe, expect, it, vi } from "vitest";
import Anthropic from "./Anthropic";

async function complete(llm: Anthropic) {
  let out = "";
  for await (const chunk of llm.streamComplete(
    "Complete this: Math.sqrt(",
    new AbortController().signal,
    { raw: true },
  )) {
    out += chunk;
  }
  return out;
}

describe("Anthropic autocomplete", () => {
  it("leaves reasoning out of the completion", async () => {
    const llm = new Anthropic({
      apiKey: "k",
      model: "claude-sonnet-5",
    });
    vi.spyOn(llm as any, "_streamChat").mockImplementation(async function* () {
      yield { role: "thinking", content: "We need to fill the hole." };
      yield { role: "assistant", content: "Math.sqrt(x)" };
    });
    expect(await complete(llm)).toBe("Math.sqrt(x)");
  });
});
