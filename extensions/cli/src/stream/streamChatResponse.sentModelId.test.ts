import { describe, expect, it } from "vitest";

import { recordStreamTelemetry } from "./streamChatResponse.helpers.js";

const cost = (provider: string, sent?: string) =>
  recordStreamTelemetry({
    requestStartTime: 0,
    responseEndTime: 1,
    inputTokens: 1_000_000,
    outputTokens: 0,
    model: { provider, model: "anthropic.claude-sonnet-4-6" },
    fullUsage: {
      prompt_tokens: 1_000_000,
      completion_tokens: 0,
      ...(sent ? { x_continue_sent_model_id: sent } : {}),
    },
  });

describe("the terminal agent prices a Bedrock request by the ID sent", () => {
  it("global, regional, and bedrock-mantle", () => {
    expect(cost("bedrock", "global.anthropic.claude-sonnet-4-6")).toBeCloseTo(
      3,
      6,
    );
    expect(cost("bedrock", "us.anthropic.claude-sonnet-4-6")).toBeCloseTo(
      3.3,
      6,
    );
    expect(cost("bedrock", "anthropic.claude-sonnet-4-6")).toBeCloseTo(3.3, 6);
    expect(cost("bedrock-mantle")).toBeCloseTo(3.3, 6);
  });
});
