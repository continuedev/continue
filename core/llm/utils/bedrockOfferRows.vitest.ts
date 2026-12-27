import { describe, expect, it } from "vitest";
import {
  calculateRequestCost,
  findBedrockListPricing,
  findModelPricing,
} from "./calculateRequestCost";

// USD per 1M tokens, AWS Price List offer AmazonBedrockFoundationModels
// 20261222182239, us-east-1, read 2026-12-25. Input, output, cache read, cache
// write of the standard rows: `global_standard`, then `standard` (regional).
const GPT = [
  ["gpt-5.6-sol", [5, 30, 0.5, 6.25], [5.5, 33, 0.55, 6.875]],
  ["gpt-daybreak-blue-5.6-sol", [5, 30, 0.5, 6.25], [5.5, 33, 0.55, 6.875]],
  ["gpt-6.2-sol", [2, 10, 0.1, 2.5], [2.2, 11, 0.11, 2.75]],
  ["gpt-6.2-astra", [8, 40, 0.4, 10], [8.8, 44, 0.44, 11]],
  ["gpt-6.3-astra", [8, 40, 0.4, 10], [8.8, 44, 0.44, 11]],
] as const;

const CLAUDE = [
  ["claude-sonnet-5-6", [2, 10, 0.1, 2.5], [2.2, 11, 0.11, 2.75]],
  ["claude-opus-5-6", [4, 20, 0.2, 5], [4.4, 22, 0.22, 5.5]],
] as const;

const rates = ([input, output, cacheRead, cacheWrite]: readonly number[]) => ({
  input,
  output,
  cacheRead,
  cacheWrite,
});

describe("Bedrock rows read from the AWS Price List on 2026-12-25", () => {
  it.each(GPT)("prices %s global and regional", (name, global, regional) => {
    expect(findBedrockListPricing(`global.openai.${name}`)).toMatchObject(
      rates(global),
    );
    expect(findBedrockListPricing(`us.openai.${name}`)).toMatchObject(
      rates(regional),
    );
    // In-region, as bedrock-mantle sends it
    expect(findBedrockListPricing(`openai.${name}`)).toMatchObject(
      rates(regional),
    );
  });

  it.each(CLAUDE)("prices %s global and regional", (name, global, regional) => {
    expect(findModelPricing(`global.anthropic.${name}`)).toMatchObject(
      rates(global),
    );
    expect(findModelPricing(`us.anthropic.${name}`)).toMatchObject(
      rates(regional),
    );
    expect(findBedrockListPricing(`anthropic.${name}`)).toMatchObject(
      rates(regional),
    );
  });

  it("bills a prompt over 272K at the long-context rows", () => {
    const cost = calculateRequestCost("bedrock", "global.openai.gpt-6.2-sol", {
      promptTokens: 300_000,
      completionTokens: 1_000_000,
    });
    // long_ctx_global_standard: $4 in, $15 out
    expect(cost?.cost).toBeCloseTo(1.2 + 15, 6);
  });

  it("gives no price for a model no table has", () => {
    expect(findBedrockListPricing("us.openai.gpt-unknown-9")).toBeNull();
    expect(findBedrockListPricing("us.anthropic.claude-opus-5-7")).toBeNull();
  });
});
