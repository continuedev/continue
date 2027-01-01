import { costOf, type CostModel, type CostResult } from "core/util/costOf";

/**
 * The price of a million tokens at the rate of a short prompt. Asked of
 * `costOf` as a thousand: a million in one request would take the long-context
 * tier of a model that has one.
 */
export function perMillion(
  tokens: { input: number; output: number },
  model: CostModel,
  options?: Parameters<typeof costOf>[2],
): CostResult {
  const result = costOf(
    {
      input: tokens.input * 1000,
      output: tokens.output * 1000,
      cacheRead: 0,
      cacheWrite: 0,
    },
    model,
    options,
  );
  return typeof result.amount === "number"
    ? { ...result, amount: Math.round(result.amount * 1e9) / 1e6 }
    : result;
}
