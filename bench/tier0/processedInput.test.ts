import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { Usage } from "../../core/index.js";
import { totalInputTokens } from "../../core/llm/utils/cacheStats";
import {
  getCurrentSession,
  isSessionPersistenceEnabled,
  setSessionPersistence,
  startNewSession,
  trackSessionUsage,
} from "../../extensions/cli/src/session.js";
import { priceRun } from "../src/common.mjs";
import { processedTokens, uncachedInputTokens } from "../src/runFacts.mjs";

/**
 * The bench's token budget and its prices read the CLI's session totals, and
 * must count what the CLI counted, for every provider and model family
 * (plans/ROADMAP.md row I16). The CLI's `promptTokens` total is the processed
 * input (`totalInputTokens`), cache reads and writes included, whichever way
 * the provider reports them. The bench once added the cache again for Nova
 * and later for Claude; this file fails if any family's count drifts again.
 *
 * Run from extensions/cli: npx vitest run --dir ../../bench/tier0
 * CI runs this file in the CLI test job (.github/workflows/cli-pr-checks.yml).
 */
const request = (
  promptTokens: number,
  completionTokens: number,
  cachedTokens = 0,
  cacheWriteTokens = 0,
): Usage => ({
  promptTokens,
  completionTokens,
  promptTokensDetails: { cachedTokens, cacheWriteTokens },
});

// Per request, as each provider reports it. Anthropic and Bedrock leave the
// cache out of the prompt count; OpenAI-style providers include it.
const FAMILIES: {
  name: string;
  provider: string;
  model: string;
  requests: Usage[];
}[] = [
  {
    name: "Claude on Anthropic",
    provider: "anthropic",
    model: "claude-haiku-4-5-20251001",
    requests: [
      request(40, 50, 0, 2000),
      request(60, 70, 2000, 300),
      request(25, 30, 2300, 0),
    ],
  },
  {
    name: "Claude on Bedrock",
    provider: "bedrock",
    model: "us.anthropic.claude-haiku-4-5-20251001-v1:0",
    requests: [
      // The whole prompt was a cache write: inputTokens 0
      request(0, 50, 0, 2000),
      request(60, 70, 2000, 300),
      request(25, 30, 2300, 0),
    ],
  },
  {
    name: "Nova on Bedrock",
    provider: "bedrock",
    model: "us.amazon.nova-lite-v1:0",
    requests: [
      request(40, 50, 0, 2000),
      request(60, 70, 2000, 300),
      request(25, 30, 2300, 0),
    ],
  },
  {
    name: "an OpenAI-style provider",
    provider: "openai",
    model: "gpt-4o-mini",
    requests: [
      request(2040, 50, 0, 0),
      request(2360, 70, 2000, 0),
      request(2325, 30, 2300, 0),
    ],
  },
];

const PRICE = { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 };

describe("processed input: the bench counts what the CLI counted", () => {
  let persisted = true;
  beforeAll(() => {
    persisted = isSessionPersistenceEnabled();
    setSessionPersistence(false);
  });
  afterAll(() => {
    startNewSession();
    setSessionPersistence(persisted);
  });

  describe.each(FAMILIES)("$name", ({ provider, model, requests }) => {
    const sessionUsage = () => {
      startNewSession();
      for (const usage of requests) {
        trackSessionUsage(0, usage, provider, model);
      }
      return getCurrentSession().usage!;
    };
    const sum = (f: (u: Usage) => number) =>
      requests.reduce((n, u) => n + f(u), 0);
    const input = sum((u) => totalInputTokens(provider, model, u));
    const output = sum((u) => u.completionTokens);
    const read = sum((u) => u.promptTokensDetails?.cachedTokens ?? 0);
    const write = sum((u) => u.promptTokensDetails?.cacheWriteTokens ?? 0);

    it("the token budget sees each input token once", () => {
      expect(processedTokens(sessionUsage())).toBe(input + output);
    });

    it("the uncached part is the input less the cache reads and writes", () => {
      expect(uncachedInputTokens(sessionUsage())).toBe(input - read - write);
    });

    it("the list price charges each cache token once", () => {
      const cost = priceRun({ model, price: PRICE }, sessionUsage());
      const expected =
        ((input - read - write) * PRICE.input +
          read * PRICE.cacheRead +
          write * PRICE.cacheWrite +
          output * PRICE.output) /
        1e6;
      expect(cost.list).toBeCloseTo(expected, 12);
      expect(cost.tokens).toEqual({
        in: input,
        out: output,
        cacheRead: read,
        cacheWrite: write,
      });
    });

    it("the cache read ratio is reads over all input", () => {
      const cost = priceRun({ model, price: PRICE }, sessionUsage());
      expect(cost.cacheReadRatio).toBeCloseTo(read / input, 12);
    });
  });
});
