import fs from "node:fs";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  getBedrockPriceList,
  setBedrockPriceList,
  type BedrockPriceList,
} from "./bedrockPriceListPricing";
import { calculateRequestCost } from "./calculateRequestCost";

/**
 * Every Bedrock model ID the repository knows (the hand-written list in
 * packages/llm-info/src/providers/bedrock.ts and the generated model cards)
 * against the price tables in calculateRequestCost.ts, with no downloaded
 * price list and no community catalogue: what the terminal agent prices
 * with, and what an IDE prices with before it has downloaded the AWS Price
 * List.
 *
 * A model with no price is listed in KNOWN_UNPRICED with the reason. A new
 * model ID without a price fails here, so the gap is seen when the model is
 * added and not when a run reports its cost as unknown.
 */

const PROBE = { promptTokens: 1000, completionTokens: 1000 };

function priced(model: string): boolean {
  return (
    calculateRequestCost("bedrock", model, PROBE, { community: false }) !== null
  );
}

/**
 * The `model: "..."` entries of a file in packages/llm-info. Read as text,
 * the way egressAllowlist.vitest.ts reads the source tree: an import from
 * outside core would move the root of core's build output.
 */
function modelIdsIn(file: string): string[] {
  const text = fs.readFileSync(
    path.resolve(__dirname, "../../../packages/llm-info/src/providers", file),
    "utf8",
  );
  return [...text.matchAll(/^\s*model: "([^"]+)",$/gm)].map((m) => m[1]);
}

const CATALOGUE: string[] = [
  ...new Set([
    ...modelIdsIn("bedrock.ts"),
    ...modelIdsIn("bedrockModelCards.generated.ts"),
  ]),
].sort();

/**
 * Why a group of catalogue IDs has no row in the price tables. The AWS Price
 * List was checked with this repository's own reader (parseBedrockOffer and
 * priceListPricing) on 2026-12-20: offer AmazonBedrock, region us-east-1,
 * version 20261211204013, published 2026-12-11. The rows copied into
 * BEDROCK_PRICING since were read from version 20261222070400 on 2026-12-23.
 */
const REASONS = {
  notChat:
    "An embeddings, rerank, speech-to-speech or video model: it is not used as a chat model, and no text-token price is recorded for it",
  noMatchingRow:
    "The AWS Price List has no standard on-demand input and output row that the name match (nameMatchesModelId) ties to this ID. Some have a row under a name the ID does not spell (Mistral7B, MistralLarge, MistralSmall, Mixtral8x7B, PixtralLarge2502) that nobody has confirmed is this model, Llama 3.1 405B has batch rows only, and the rest have none. Cost unknown everywhere",
  openAiNoRow:
    "An OpenAI GPT model on Bedrock, priced from OpenAI's list (findBedrockOpenAIPricing): OPENAI_PRICES has no row for it and the AWS Price List has none either. Cost unknown everywhere",
} as const;

const KNOWN_UNPRICED: Record<string, keyof typeof REASONS> = {
  "amazon.nova-2-5-sonic": "notChat",
  "amazon.nova-2-sonic-v1:0": "notChat",
  "amazon.titan-embed-g1-text-02": "notChat",
  "amazon.titan-embed-text-v1": "notChat",
  "amazon.titan-embed-text-v2:0": "notChat",
  "cohere.embed-english-v3": "notChat",
  "cohere.embed-multilingual-v3": "notChat",
  "cohere.embed-v4:0": "notChat",
  "cohere.rerank-v3-5:0": "notChat",
  "twelvelabs.pegasus-1-5-v1:0": "notChat",
  "ai21.jamba-1-5-large-v1:0": "noMatchingRow",
  "ai21.jamba-1-5-mini-v1:0": "noMatchingRow",
  "cohere.command-r-plus-v1:0": "noMatchingRow",
  "cohere.command-r-v1:0": "noMatchingRow",
  "deepseek.v3-v1:0": "noMatchingRow",
  "meta.llama3-1-405b-instruct-v1:0": "noMatchingRow",
  "mistral.mistral-7b-instruct-v0:2": "noMatchingRow",
  "mistral.mistral-large-2402-v1:0": "noMatchingRow",
  "mistral.mistral-small-2402-v1:0": "noMatchingRow",
  "mistral.mixtral-8x7b-instruct-v0:1": "noMatchingRow",
  "mistral.pixtral-large-2502-v1:0": "noMatchingRow",
  "moonshotai.kimi-k3.1": "noMatchingRow",
  "writer.palmyra-x4-v1:0": "noMatchingRow",
  "writer.palmyra-x5-v1:0": "noMatchingRow",
  "zai.glm-5.3": "noMatchingRow",
  "zai.glm-5.4": "noMatchingRow",
  "openai.gpt-5.6-cyber": "openAiNoRow",
  "openai.gpt-6-cyber": "openAiNoRow",
  "openai.gpt-daybreak-blue-6-luna": "openAiNoRow",
  "openai.gpt-daybreak-blue-6-sol": "openAiNoRow",
};

describe("Bedrock catalogue prices", () => {
  let before: BedrockPriceList | undefined;
  beforeEach(() => {
    before = getBedrockPriceList();
    setBedrockPriceList(undefined);
  });
  afterEach(() => setBedrockPriceList(before));

  it("knows a useful number of Bedrock model IDs", () => {
    expect(CATALOGUE.length).toBeGreaterThan(100);
  });

  it("prices every catalogue model, or lists it as known to be unpriced with the reason", () => {
    const unpriced = CATALOGUE.filter((id) => !priced(id));
    const unlisted = unpriced.filter((id) => !(id in KNOWN_UNPRICED));
    expect(
      unlisted,
      `Bedrock model ID(s) with no price. Add a row to BEDROCK_PRICING (core/llm/utils/calculateRequestCost.ts) from the AWS Price List, recording the offer version it was read from, or add the ID to KNOWN_UNPRICED in this file with the reason:\n${unlisted.join("\n")}`,
    ).toEqual([]);
  });

  it("has no stale entry: a listed model is in the catalogue and still unpriced", () => {
    const stale = Object.keys(KNOWN_UNPRICED).filter(
      (id) => !CATALOGUE.includes(id) || priced(id),
    );
    expect(
      stale,
      `Remove from KNOWN_UNPRICED (now priced, or no longer in the catalogue):\n${stale.join("\n")}`,
    ).toEqual([]);
    for (const reason of Object.values(KNOWN_UNPRICED)) {
      expect(REASONS[reason].length).toBeGreaterThan(20);
    }
  });

  it("prices the Ministral 3 family from the AWS Price List", () => {
    // USE1-Ministral-3-8b-Instruct-input-tokens and -output-tokens: $0.00015
    // per 1K tokens each (offer version 20261211204013)
    const usage = { promptTokens: 1_000_000, completionTokens: 1_000_000 };
    const cost = (model: string) =>
      calculateRequestCost("bedrock", model, usage, { community: false });
    expect(cost("mistral.ministral-3-8b-instruct")?.cost).toBeCloseTo(0.3, 6);
    expect(cost("mistral.ministral-3-14b-instruct")?.cost).toBeCloseTo(0.4, 6);
    expect(cost("mistral.ministral-3-3b-instruct")?.cost).toBeCloseTo(0.2, 6);
    expect(cost("mistral.ministral-3-8b-instruct")?.breakdown).toContain(
      "Prices: AWS Price List, us-east-1 on-demand",
    );
    expect(cost("mistral.ministral-3-8b-instruct")?.priceSource?.url).toContain(
      "pricing.us-east-1.amazonaws.com",
    );
  });

  it("prices the models copied from the AWS Price List on 2026-12-23, per million tokens in and out", () => {
    // Offer version 20261222070400, us-east-1, standard tier. The rows are per
    // 1K tokens in the offer (grok-4.3 per 1M), so each figure below is the
    // offer's times 1000.
    const usage = { promptTokens: 1_000_000, completionTokens: 1_000_000 };
    const cost = (model: string) =>
      calculateRequestCost("bedrock", model, usage, { community: false })?.cost;
    const rows: [string, number, number][] = [
      ["deepseek.r1-v1:0", 1.35, 5.4],
      ["deepseek.v3.1", 0.58, 1.68],
      ["google.gemma-3-4b-it", 0.04, 0.08],
      ["google.gemma-3-12b-it", 0.09, 0.29],
      ["google.gemma-3-27b-it", 0.23, 0.38],
      ["google.gemma-4-e2b", 0.04, 0.08],
      ["google.gemma-4-26b-a4b", 0.13, 0.4],
      ["google.gemma-4-31b", 0.14, 0.4],
      ["meta.llama3-8b-instruct-v1:0", 0.3, 0.6],
      ["meta.llama3-70b-instruct-v1:0", 2.65, 3.5],
      ["meta.llama3-1-8b-instruct-v1:0", 0.22, 0.22],
      ["meta.llama3-1-70b-instruct-v1:0", 0.72, 0.72],
      ["meta.llama3-2-1b-instruct-v1:0", 0.1, 0.1],
      ["meta.llama3-2-3b-instruct-v1:0", 0.15, 0.15],
      ["meta.llama3-2-11b-instruct-v1:0", 0.16, 0.16],
      ["meta.llama3-2-90b-instruct-v1:0", 0.72, 0.72],
      ["meta.llama3-3-70b-instruct-v1:0", 0.72, 0.72],
      ["minimax.minimax-m2", 0.3, 1.2],
      ["minimax.minimax-m2.1", 0.3, 1.2],
      ["mistral.devstral-2-123b", 0.4, 2],
      ["mistral.magistral-small-2509", 0.5, 1.5],
      ["mistral.voxtral-mini-3b-2507", 0.04, 0.04],
      ["mistral.voxtral-small-24b-2507", 0.1, 0.3],
      ["moonshot.kimi-k2-thinking", 0.6, 2.5],
      ["moonshotai.kimi-k2-thinking", 0.6, 2.5],
      ["nvidia.nemotron-nano-3-30b", 0.06, 0.24],
      ["nvidia.nemotron-nano-9b-v2", 0.06, 0.23],
      ["nvidia.nemotron-nano-12b-v2", 0.2, 0.6],
      ["openai.gpt-oss-safeguard-120b", 0.15, 0.6],
      ["openai.gpt-oss-safeguard-20b", 0.07, 0.2],
      ["qwen.qwen3-235b-a22b-2507-v1:0", 0.22, 0.88],
      ["qwen.qwen3-coder-480b-a35b-v1:0", 0.45, 1.8],
      ["qwen.qwen3-coder-480b-a35b-instruct", 0.45, 1.8],
      ["qwen.qwen3-next-80b-a3b-instruct", 0.14, 1.2],
      ["writer.palmyra-vision-7b", 0.15, 0.6],
      ["zai.glm-4.7", 0.6, 2.2],
      ["zai.glm-4.7-flash", 0.07, 0.4],
      ["xai.grok-4.3", 1.25, 2.5],
    ];
    for (const [model, input, output] of rows) {
      expect(cost(model), model).toBeCloseTo(input + output, 6);
    }
  });

  it("prices a Grok, Ergo or Kimi K3 ID sent bare at the in-region rows, and a global profile at the global rows", () => {
    // `-mantle-...-standard` is 1.1 times `-mantle-...-global-standard`:
    // grok-4.6 $2.20 / $6.60 against $2 / $6; ergo $1.10 / $3.30 against
    // $1 / $3; kimi-k3 $3.30 / $16.50 against $3 / $15
    const usage = { promptTokens: 1_000_000, completionTokens: 1_000_000 };
    // Each ID as it was sent
    const cost = (model: string) =>
      calculateRequestCost(
        "bedrock",
        model,
        { ...usage, response: { sentModelId: model } },
        { community: false },
      )?.cost;
    expect(cost("xai.grok-4.6")).toBeCloseTo(2.2 + 6.6, 6);
    expect(cost("xai.grok-4.7")).toBeCloseTo(2.2 + 6.6, 6);
    expect(cost("us.xai.grok-4.6")).toBeCloseTo(2.2 + 6.6, 6);
    expect(cost("global.xai.grok-4.6")).toBeCloseTo(2 + 6, 6);
    expect(cost("amazon.ergo-1.0")).toBeCloseTo(1.1 + 3.3, 6);
    expect(cost("global.amazon.ergo-1.0")).toBeCloseTo(1 + 3, 6);
    expect(cost("moonshotai.kimi-k3")).toBeCloseTo(3.3 + 16.5, 6);
    expect(cost("global.moonshotai.kimi-k3")).toBeCloseTo(3 + 15, 6);
    // grok-4.3 has a standard row and no global row: no factor on any prefix
    expect(cost("us.xai.grok-4.3")).toBeCloseTo(1.25 + 2.5, 6);
    // a model with no global row is not scaled
    expect(cost("us.moonshotai.kimi-k2-thinking")).toBeCloseTo(0.6 + 2.5, 6);
    expect(cost("us.amazon.nova-pro-v1:0")).toBeCloseTo(0.8 + 3.2, 6);
  });

  it("does not price a neighbouring ID with the row of a model whose key it starts with", () => {
    // zai.glm-4.7-flash has its own row ahead of zai.glm-4.7, and a k3.1 or
    // GLM 5.x ID is not the K3 or GLM 4.7 row
    expect(priced("moonshotai.kimi-k3.1")).toBe(false);
    expect(priced("zai.glm-5.3")).toBe(false);
    expect(priced("deepseek.v3-v1:0")).toBe(false);
  });
});
