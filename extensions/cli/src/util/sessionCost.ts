import type { SessionUsage } from "core/index.js";
import { priceSourceLines } from "core/llm/utils/priceSourceText.js";
import { summarizeSessionUsage } from "core/llm/utils/sessionUsage.js";

/**
 * The session's cost for a summary: "$1.234567", or "unspecified" when a
 * model has no known price. No rate is ever invented for such a model; when
 * other requests were priced their sum is given as a lower bound. " (estimate)"
 * marks a total priced from token counts made here, for want of the
 * provider's own.
 */
export function formatSessionCost(usage: {
  totalCost: number;
  costEstimated?: boolean;
  byModel?: SessionUsage["byModel"];
}): string {
  const { requests, unpriced, pricedCost } = countUnpriced(usage.byModel);
  if (unpriced > 0 && unpriced === requests) return "unspecified";
  if (unpriced > 0) {
    return `unspecified (at least $${pricedCost.toFixed(6)}: ${unpriced} of ${requests} requests have no known price)`;
  }
  return `$${usage.totalCost.toFixed(6)}${usage.costEstimated ? " (estimate)" : ""}`;
}

/** The status bar's figure, or undefined while there is nothing to show. */
export function statusCost(usage: SessionUsage): string | undefined {
  const { unpriced } = countUnpriced(usage.byModel);
  if (unpriced > 0) return "unspecified";
  return usage.totalCost > 0 ? `$${usage.totalCost.toFixed(4)}` : undefined;
}

/** The requests that have no price, and what the others cost. */
function countUnpriced(byModel: SessionUsage["byModel"]) {
  const models = Object.values(byModel ?? {});
  const total = (pick: (m: (typeof models)[number]) => number) =>
    models.reduce((sum, m) => sum + pick(m), 0);
  const requests = total((m) => m.requests);
  return {
    requests,
    unpriced: requests - total((m) => m.pricedRequests),
    pricedCost: total((m) => m.cost),
  };
}

/** For each model with no price, its name and how to give it one. */
function unpricedLines(usage: SessionUsage | undefined): string[] {
  return Object.values(usage?.byModel ?? {})
    .filter((m) => m.requests > m.pricedRequests)
    .map((m) =>
      m.provider === "unattributed"
        ? "No price is recorded for the usage reported by parallel Loop workers"
        : `No price for ${m.provider}/${m.model}: set pricing: (input and output, US dollars per million tokens) on the model in config.yaml`,
    );
}

/**
 * The "price source and date" lines under a session's cost: "Prices:
 * Anthropic list prices, as of 2026-11-02", "Prices: community catalogue
 * (models.dev), 2026-11-10 — estimate", and the served-tier note when a
 * provider reported a non-standard tier. Empty when nothing was priced.
 */
export function formatPriceSourceLines(
  usage: SessionUsage | undefined,
  now = Date.now(),
): string[] {
  const summary = summarizeSessionUsage(usage);
  const unpriced = unpricedLines(usage);
  if (summary.cost === undefined) return unpriced;
  return [
    ...priceSourceLines(summary.priceSources, summary.servedTiers, now),
    ...unpriced,
  ];
}
