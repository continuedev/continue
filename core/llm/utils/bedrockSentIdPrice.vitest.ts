import { afterEach, describe, expect, it } from "vitest";
import type { Usage } from "../..";
import { llmToSerializedModelDescription } from "../../config/load";
import { costOf } from "../../util/costOf";
import { costMarkOf, costSince } from "../../util/loopCost";
import Bedrock from "../llms/Bedrock";
import { applyCrossRegionInference } from "../llms/bedrockHelpers";
import { setBedrockPriceList } from "./bedrockPriceListPricing";
import {
  bedrockExpectedModelId,
  calculateRequestCost,
  findModelPricing,
} from "./calculateRequestCost";
import { addRequestUsage } from "./sessionUsage";

const M = 1_000_000;

/** A request of a million input and output tokens, sent as `sentModelId`. */
const request = (sentModelId?: string): Usage => ({
  promptTokens: M,
  completionTokens: M,
  ...(sentModelId ? { response: { sentModelId } } : {}),
});

const price = (
  model: string,
  sentModelId?: string,
  provider = "bedrock",
): number | undefined =>
  calculateRequestCost(provider, model, request(sentModelId), {
    community: false,
  })?.cost;

/**
 * Global input and output, dollars per million, for every model the AWS Price
 * List (us-east-1; AmazonBedrock 20261223182958 and
 * AmazonBedrockFoundationModels 20261222182239) has a global and a regional
 * standard row for, 1.1 apart, and that the tables here price.
 */
const SPLIT: [string, number, number][] = [
  ["anthropic.claude-haiku-4-5-20251001-v1:0", 1, 5],
  ["anthropic.claude-haiku-5-5", 0.1, 0.5],
  ["anthropic.claude-sonnet-4-5-20250929-v1:0", 3, 15],
  ["anthropic.claude-sonnet-4-6", 3, 15],
  ["anthropic.claude-sonnet-5", 2, 10],
  ["anthropic.claude-sonnet-5-5", 2, 10],
  ["anthropic.claude-sonnet-5-6", 2, 10],
  ["anthropic.claude-opus-4-5-20251101-v1:0", 5, 25],
  ["anthropic.claude-opus-4-6-v1", 5, 25],
  ["anthropic.claude-opus-4-7", 5, 25],
  ["anthropic.claude-opus-4-8", 5, 25],
  ["anthropic.claude-opus-5", 5, 25],
  ["anthropic.claude-opus-5-5", 4, 20],
  ["anthropic.claude-opus-5-6", 4, 20],
  ["anthropic.claude-fable-5", 10, 50],
  ["anthropic.claude-fable-5-1", 10, 50],
  ["anthropic.claude-fable-5-2", 8, 40],
  ["anthropic.claude-mythos-5-1", 10, 50],
  ["anthropic.claude-mythos-5-2", 8, 40],
  ["openai.gpt-5.6-sol", 5, 30],
  ["openai.gpt-5.6-terra", 2, 12],
  ["openai.gpt-5.6-luna", 0.2, 1.2],
  ["openai.gpt-6-astra", 10, 50],
  ["openai.gpt-6-sol", 2, 10],
  ["openai.gpt-6-luna", 0.1, 0.5],
  ["openai.gpt-6.1-sol", 2, 10],
  ["openai.gpt-6.1-terra", 1, 5],
  ["openai.gpt-6.2-sol", 2, 10],
  ["openai.gpt-6.2-astra", 8, 40],
  ["openai.gpt-6.3-astra", 8, 40],
  ["openai.gpt-daybreak-blue-5.6-sol", 5, 30],
  ["xai.grok-4.6", 2, 6],
  ["xai.grok-4.7", 2, 6],
  ["amazon.ergo-1.0", 1, 3],
  ["moonshotai.kimi-k3", 3, 15],
];

/** One rate whatever the ID: no global and regional pair of rows. */
const ONE_RATE: [string, number, number][] = [
  ["xai.grok-4.3", 1.25, 2.5],
  ["openai.gpt-oss-120b-1:0", 0.15, 0.6],
  ["qwen.qwen3-32b-v1:0", 0.15, 0.6],
  ["anthropic.claude-3-5-haiku-20241022-v1:0", 0.8, 4],
  ["anthropic.claude-sonnet-4-20250514-v1:0", 3, 15],
  ["anthropic.claude-opus-4-1-20250805-v1:0", 15, 75],
];

/** Daybreak and Claude have a long-context tier or none; a million tokens passes it. */
const short = (model: string, sentModelId?: string) =>
  calculateRequestCost(
    "bedrock",
    model,
    {
      promptTokens: 10_000,
      completionTokens: 10_000,
      ...(sentModelId ? { response: { sentModelId } } : {}),
    },
    { community: false },
  )?.cost;

afterEach(() => setBedrockPriceList(undefined));

describe("a Bedrock request is priced by the ID that was sent", () => {
  it.each(SPLIT)("%s: global, regional and unknown", (id, input, output) => {
    const list = (input + output) / 100;
    expect(short(id, `global.${id}`)).toBeCloseTo(list, 8);
    expect(short(id, `us.${id}`)).toBeCloseTo(list * 1.1, 8);
    expect(short(id, `eu.${id}`)).toBeCloseTo(list * 1.1, 8);
    // Sent bare: the region it was sent to served it
    expect(short(id, id)).toBeCloseTo(list * 1.1, 8);
    // Not recorded: nothing says which, so no premium is added
    expect(short(id)).toBeCloseTo(list, 8);
  });

  it.each(ONE_RATE)("%s has one rate", (id, input, output) => {
    for (const sent of [undefined, id, `us.${id}`, `global.${id}`]) {
      expect(short(id, sent)).toBeCloseTo((input + output) / 100, 8);
    }
  });

  it.each([
    ["xai.grok-4.6", 8],
    ["amazon.ergo-1.0", 4],
    ["moonshotai.kimi-k3", 18],
  ])("a bare %s with crossRegionInference global", (id, global) => {
    expect(price(id, `global.${id}`)).toBeCloseTo(global, 6);
  });

  it("a bare Claude ID sent with a geographic prefix or in-region", () => {
    const id = "anthropic.claude-sonnet-4-6";
    expect(price(id, `us.${id}`)).toBeCloseTo(19.8, 6);
    expect(price(id, id)).toBeCloseTo(19.8, 6);
  });

  it("bedrock-mantle sends the configured ID, recorded or not", () => {
    expect(
      price("anthropic.claude-sonnet-4-6", undefined, "bedrock-mantle"),
    ).toBeCloseTo(19.8, 6);
    expect(price("xai.grok-4.6", undefined, "bedrock-mantle")).toBeCloseTo(
      8.8,
      6,
    );
  });

  it("says when the endpoint of an old record is not known", () => {
    const note = (model: string, sent?: string) =>
      calculateRequestCost("bedrock", model, request(sent))!.breakdown;
    for (const id of ["xai.grok-4.6", "anthropic.claude-opus-5-5"]) {
      expect(note(id)).toContain("endpoint not recorded");
      expect(note(id, id)).not.toContain("endpoint not recorded");
      expect(note(id, `global.${id}`)).not.toContain("endpoint not recorded");
    }
    expect(note("qwen.qwen3-32b-v1:0")).not.toContain("endpoint not recorded");
  });

  it("prices Nova 2 Lite's global row for a bare ID sent as global.", () => {
    const id = "amazon.nova-2-lite-v1:0";
    expect(price(id, `global.${id}`)).toBeCloseTo(2.8, 6);
    expect(price(id, id)).toBeCloseTo(3.08, 6);
  });

  it("takes the downloaded Price List's route from the sent ID", () => {
    const row = (route: "in-region" | "global", usdPerMTok: number) =>
      (["input", "output"] as const).map((kind) => ({
        model: "xai.grok-4.6",
        kind,
        tier: "standard" as const,
        route,
        usdPerMTok,
        usagetype: `${route}-${kind}`,
      }));
    setBedrockPriceList({
      schemaVersion: 1,
      region: "us-east-1",
      source: "test",
      fetchedAt: "2026-12-23T00:00:00Z",
      rows: [...row("in-region", 7), ...row("global", 5)],
    });
    expect(price("xai.grok-4.6", "global.xai.grok-4.6")).toBeCloseTo(10, 6);
    expect(price("xai.grok-4.6", "xai.grok-4.6")).toBeCloseTo(14, 6);
  });

  it("keeps the sent ID with the session totals that price again", () => {
    const usage = addRequestUsage(
      undefined,
      "bedrock",
      "anthropic.claude-sonnet-4-6",
      request("us.anthropic.claude-sonnet-4-6"),
    );
    expect(usage.totalCost).toBeCloseTo(19.8, 6);
    expect(costSince({}, costMarkOf(usage)).amount).toBeCloseTo(19.8, 6);
  });

  it("prices token totals by the ID they are expected to be sent as", () => {
    const tokens = { input: M, output: M, cacheRead: 0, cacheWrite: 0 };
    const model = { provider: "bedrock", model: "anthropic.claude-sonnet-4-6" };
    const amount = (crossRegionInference?: string) =>
      costOf(tokens, {
        ...model,
        sentModelId: bedrockExpectedModelId({
          ...model,
          crossRegionInference,
        }),
      }).amount;
    expect(amount()).toBeCloseTo(19.8, 6);
    expect(amount("auto")).toBeCloseTo(19.8, 6);
    expect(amount("global")).toBeCloseTo(18, 6);
  });

  it.each([undefined, "auto", "us", "eu", "apac", "global", "us-gov"])(
    "expects the price of what crossRegionInference %s sends",
    (setting) => {
      const model = "anthropic.claude-sonnet-4-6";
      const sent = applyCrossRegionInference(model, setting, "us-east-1");
      expect(
        findModelPricing(
          model,
          undefined,
          bedrockExpectedModelId({
            provider: "bedrock",
            model,
            crossRegionInference: setting,
          }),
        ),
      ).toEqual(findModelPricing(model, undefined, sent));
    },
  );

  it.each([
    ["auto", "us-gov-west-1"],
    ["auto", "us-east-1"],
    ["us-gov", "us-gov-west-1"],
  ])(
    "expects the price of what %s sends from %s",
    (crossRegionInference, region) => {
      const model = "anthropic.claude-sonnet-4-6";
      expect(
        findModelPricing(
          model,
          undefined,
          bedrockExpectedModelId({
            provider: "bedrock",
            model,
            crossRegionInference,
            region,
          }),
        ),
      ).toEqual(
        findModelPricing(
          model,
          undefined,
          applyCrossRegionInference(model, crossRegionInference, region),
        ),
      );
    },
  );

  it.each(["us-gov-west-1", "us-gov-east-1", "us-east-1"])(
    "expects the us-gov. prefix that auto adds in %s",
    (region) => {
      const model = "anthropic.claude-sonnet-4-6";
      const sent = applyCrossRegionInference(model, "auto", region);
      const expected = bedrockExpectedModelId({
        provider: "bedrock",
        model,
        crossRegionInference: "auto",
        region,
      });
      expect(expected).toBe(region.startsWith("us-gov-") ? sent : model);
      expect(findModelPricing(model, undefined, expected)).toEqual(
        findModelPricing(model, undefined, sent),
      );
    },
  );

  it("gives the chat window the region the estimate needs", async () => {
    const described = llmToSerializedModelDescription(
      new Bedrock({
        model: "anthropic.claude-sonnet-4-6",
        region: "us-gov-west-1",
      }),
    );
    expect(described.region).toBe("us-gov-west-1");
  });

  it("adds the premium to the built-in cache prices a downloaded list lacks", () => {
    const model = "openai.gpt-daybreak-blue-5.6-sol";
    const row = (kind: "input" | "output", usdPerMTok: number) => ({
      model: "openai.gpt-daybreak-blue-5.6-sol",
      kind,
      tier: "standard" as const,
      route: "in-region" as const,
      usdPerMTok,
      usagetype: `USE1-${kind}`,
    });
    setBedrockPriceList({
      schemaVersion: 1,
      region: "us-east-1",
      source: "test",
      fetchedAt: "2026-12-20T00:00:00Z",
      rows: [row("input", 4.4), row("output", 22)],
    });
    const cost = calculateRequestCost(
      "bedrock",
      model,
      {
        promptTokens: 0,
        completionTokens: 0,
        promptTokensDetails: { cachedTokens: 100_000 },
        response: { sentModelId: model },
      },
      { community: false },
    );
    expect(cost?.breakdown).toContain("cache prices from the built-in table");
    expect(cost?.cost).toBeCloseTo(0.055, 8);
  });

  it("expects no Bedrock ID for another provider", () => {
    expect(
      bedrockExpectedModelId({ provider: "anthropic", model: "claude-x" }),
    ).toBeUndefined();
  });
});
