import { describe, expect, it, vi } from "vitest";
import type { ChatMessage, Usage } from "../../index.js";
import { calculateRequestCost } from "../utils/calculateRequestCost.js";
import Bedrock from "./Bedrock.js";

const usage = { inputTokens: 1_000_000, outputTokens: 0 };

/** The sent ID and cost of one chat, with the IDs tried along the way. */
async function chat(
  setting: string | undefined,
  refuses: (modelId: string) => boolean = () => false,
  model = "anthropic.claude-sonnet-4-6",
) {
  const llm = new Bedrock({
    apiKey: "k",
    model,
    region: "us-east-1",
    crossRegionInference: setting,
  } as any);
  const tried: string[] = [];
  vi.spyOn(llm as any, "_getClient").mockResolvedValue({
    middlewareStack: { add: vi.fn() },
    send: async (command: any) => {
      const modelId = command.input.modelId as string;
      tried.push(modelId);
      if (refuses(modelId)) {
        throw new Error("The provided model identifier is invalid.");
      }
      return {
        $metadata: {},
        stream: (async function* () {
          yield { contentBlockDelta: { delta: { text: "ok" } } };
          yield { messageStop: { stopReason: "end_turn" } };
          yield { metadata: { usage } };
        })(),
      };
    },
  });
  let got: Usage | undefined;
  for await (const m of (llm as any)._streamChat(
    [{ role: "user", content: "hi" }] as ChatMessage[],
    new AbortController().signal,
    { model },
  )) {
    got = (m as any).usage ?? got;
  }
  return {
    tried,
    sent: got?.response?.sentModelId,
    cost: calculateRequestCost("bedrock", model, got!)?.cost,
  };
}

describe("Bedrock reports the model ID it sent", () => {
  it("the global. prefix crossRegionInference added", async () => {
    const r = await chat("global");
    expect(r.sent).toBe("global.anthropic.claude-sonnet-4-6");
    expect(r.cost).toBeCloseTo(3, 6);
  });

  it("the geographic prefix of auto", async () => {
    const r = await chat("auto");
    expect(r.sent).toBe("us.anthropic.claude-sonnet-4-6");
    expect(r.cost).toBeCloseTo(3.3, 6);
  });

  it("the bare ID, sent as configured", async () => {
    const r = await chat(undefined);
    expect(r.sent).toBe("anthropic.claude-sonnet-4-6");
    expect(r.cost).toBeCloseTo(3.3, 6);
  });

  it("the bare ID auto fell back to", async () => {
    const model = "anthropic.claude-opus-5-5";
    const r = await chat("auto", (id) => id.startsWith("us."), model);
    expect(r.tried).toEqual([`us.${model}`, model]);
    expect(r.sent).toBe(model);
    expect(r.cost).toBeCloseTo(4.4, 6);
  });
});
