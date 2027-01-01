import { beforeEach, describe, expect, it } from "vitest";

import {
  getCurrentSession,
  getSessionUsage,
  startNewSession,
} from "../session.js";
import { recordStreamTelemetry } from "../stream/streamChatResponse.helpers.js";

import { formatPriceSourceLines, formatSessionCost } from "./sessionCost.js";

const request = (model: Record<string, unknown>) =>
  recordStreamTelemetry({
    requestStartTime: 0,
    responseEndTime: 1,
    inputTokens: 1_000_000,
    outputTokens: 1_000_000,
    model,
    fullUsage: { prompt_tokens: 1_000_000, completion_tokens: 1_000_000 },
  });

const unpriced = { provider: "openai", model: "my-local-model-q4" };
const priced = { provider: "anthropic", model: "claude-sonnet-4-6" };

describe("a model with no known price", () => {
  beforeEach(() => {
    startNewSession();
  });

  it("is not costed: no invented rate, the word unspecified", () => {
    expect(request(unpriced)).toBeUndefined();
    const usage = getSessionUsage();
    expect(usage.totalCost).toBe(0);
    expect(formatSessionCost(usage)).toBe("unspecified");
    expect(getCurrentSession().usage?.costEstimated).toBeUndefined();
  });

  it("is not costed without provider usage either", () => {
    const cost = recordStreamTelemetry({
      requestStartTime: 0,
      responseEndTime: 1,
      inputTokens: 1000,
      outputTokens: 1000,
      model: unpriced,
    });
    expect(cost).toBeUndefined();
    expect(formatSessionCost(getSessionUsage())).toBe("unspecified");
  });

  it("makes a mixed session's total a lower bound, and says so", () => {
    request(priced);
    request(unpriced);
    const text = formatSessionCost(getSessionUsage());
    expect(text).toMatch(/^unspecified \(at least \$18\.000000/);
    expect(text).toContain("1 of 2 requests");
  });

  it("says which model has no price and how to set one", () => {
    request(unpriced);
    const lines = formatPriceSourceLines(getSessionUsage()).join("\n");
    expect(lines).toContain("openai/my-local-model-q4");
    expect(lines).toContain("pricing:");
  });

  it("uses the price the person wrote on the model", () => {
    expect(
      request({ ...unpriced, pricing: { input: 3, output: 4 } }),
    ).toBeCloseTo(7, 6);
    expect(formatSessionCost(getSessionUsage())).toBe("$7.000000");
  });
});
