import { describe, expect, it, vi } from "vitest";
import { BedrockApi } from "./Bedrock.js";

const usage = { inputTokens: 10, outputTokens: 2, totalTokens: 12 };

async function chat(
  env: Record<string, string>,
  model: string,
  refuses: (modelId: string) => boolean = () => false,
) {
  const api = new BedrockApi({
    provider: "bedrock",
    env: { region: "us-east-1", ...env },
    apiKey: "k",
  } as any) as any;
  vi.spyOn(api, "getClient").mockResolvedValue({
    send: async (command: any) => {
      if (refuses(command.input.modelId)) {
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
  const response = await api.chatCompletionNonStream(
    { model, messages: [{ role: "user", content: "hi" }] },
    new AbortController().signal,
  );
  return response.usage.x_continue_sent_model_id;
}

describe("BedrockApi usage carries the model ID it sent", () => {
  it("with the crossRegionInference prefix", async () => {
    expect(await chat({ crossRegionInference: "global" }, "xai.grok-4.6")).toBe(
      "global.xai.grok-4.6",
    );
  });

  it("as configured", async () => {
    expect(await chat({}, "xai.grok-4.7")).toBe("xai.grok-4.7");
  });

  it("bare after auto fell back", async () => {
    const model = "anthropic.claude-opus-4-8";
    expect(
      await chat({ crossRegionInference: "auto" }, model, (id) =>
        id.startsWith("us."),
      ),
    ).toBe(model);
  });
});
