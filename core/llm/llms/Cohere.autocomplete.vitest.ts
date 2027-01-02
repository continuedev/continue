import { describe, expect, it, vi } from "vitest";
import Cohere from "./Cohere";

async function complete(llm: Cohere) {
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

describe("Cohere autocomplete", () => {
  it("leaves reasoning out of the completion", async () => {
    const llm = new Cohere({
      apiKey: "k",
      model: "command-a-03-2025",
    });
    vi.spyOn(llm as any, "_streamChat").mockImplementation(async function* () {
      yield { role: "thinking", content: "We need to fill the hole." };
      yield { role: "assistant", content: "Math.sqrt(x)" };
    });
    expect(await complete(llm)).toBe("Math.sqrt(x)");
  });
});
