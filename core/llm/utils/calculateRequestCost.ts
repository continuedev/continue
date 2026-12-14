import { Usage } from "../..";

export interface CostBreakdown {
  cost: number;
  breakdown: string;
}

function calculateAnthropicCost(
  model: string,
  usage: Usage,
): CostBreakdown | null {
  // Normalize model name to handle various formats
  const normalizedModel = model.toLowerCase();

  // Define pricing per million tokens (MTok) by model family prefix
  const pricing: Record<
    string,
    { input: number; output: number; cacheWrite: number; cacheRead: number }
  > = {
    // Claude Fable 5.2
    "claude-fable-5-2": {
      input: 8,
      output: 40,
      cacheWrite: 10,
      cacheRead: 0.2,
    },

    // Claude Fable 5.1
    "claude-fable-5-1": {
      input: 10,
      output: 50,
      cacheWrite: 12.5,
      cacheRead: 0.25,
    },

    // Claude Fable 5
    "claude-fable-5": {
      input: 10,
      output: 50,
      cacheWrite: 12.5,
      cacheRead: 1,
    },

    // Claude Opus 5.5
    "claude-opus-5-5": {
      input: 4,
      output: 20,
      cacheWrite: 5,
      cacheRead: 0.2,
    },

    // Claude Opus 5
    "claude-opus-5": {
      input: 5,
      output: 25,
      cacheWrite: 6.25,
      cacheRead: 0.5,
    },

    // Claude Sonnet 5.5
    "claude-sonnet-5-5": {
      input: 2,
      output: 10,
      cacheWrite: 2.5,
      cacheRead: 0.1,
    },

    // Claude Sonnet 5
    "claude-sonnet-5": {
      input: 2,
      output: 10,
      cacheWrite: 2.5,
      cacheRead: 0.2,
    },

    // Claude Haiku 5.5
    "claude-haiku-5-5": {
      input: 0.1,
      output: 0.5,
      cacheWrite: 0.125,
      cacheRead: 0.01,
    },

    // Claude Opus 4.8
    "claude-opus-4-8": {
      input: 5,
      output: 25,
      cacheWrite: 6.25,
      cacheRead: 0.5,
    },

    // Claude Opus 4.7
    "claude-opus-4-7": {
      input: 5,
      output: 25,
      cacheWrite: 6.25,
      cacheRead: 0.5,
    },

    // Claude Haiku 4.5
    "claude-haiku-4-5": {
      input: 1,
      output: 5,
      cacheWrite: 1.25,
      cacheRead: 0.1,
    },

    // Claude Sonnet 4.5
    "claude-sonnet-4-5": {
      input: 3,
      output: 15,
      cacheWrite: 3.75,
      cacheRead: 0.3,
    },

    // Claude Sonnet 4 (also matches dated ids)
    "claude-sonnet-4": {
      input: 3,
      output: 15,
      cacheWrite: 3.75,
      cacheRead: 0.3,
    },

    // Claude Opus 4.1
    "claude-opus-4-1": {
      input: 15,
      output: 75,
      cacheWrite: 18.75,
      cacheRead: 1.5,
    },

    // Claude Opus 4 (claude-opus-4-0 and claude-opus-4-20250514). A bare
    // "claude-opus-4" prefix would also catch future, cheaper Opus 4.x ids.
    "claude-opus-4-0": {
      input: 15,
      output: 75,
      cacheWrite: 18.75,
      cacheRead: 1.5,
    },
    "claude-opus-4-2025": {
      input: 15,
      output: 75,
      cacheWrite: 18.75,
      cacheRead: 1.5,
    },

    // Claude Sonnet 4.6
    "claude-sonnet-4-6": {
      input: 3,
      output: 15,
      cacheWrite: 3.75,
      cacheRead: 0.3,
    },

    // Claude Opus 4.6
    "claude-opus-4-6": {
      input: 5,
      output: 25,
      cacheWrite: 6.25,
      cacheRead: 0.5,
    },

    // Claude Opus 4.5 (previous generation)
    "claude-opus-4-5": {
      input: 5,
      output: 25,
      cacheWrite: 6.25,
      cacheRead: 0.5,
    },

    // Claude 3 Opus (legacy)
    "claude-3-opus": {
      input: 15,
      output: 75,
      cacheWrite: 18.75,
      cacheRead: 1.5,
    },

    // Claude 3.7 Sonnet (legacy)
    "claude-3-7-sonnet": {
      input: 3,
      output: 15,
      cacheWrite: 3.75,
      cacheRead: 0.3,
    },

    // Claude 3.5 Sonnet (legacy)
    "claude-3-5-sonnet": {
      input: 3,
      output: 15,
      cacheWrite: 3.75,
      cacheRead: 0.3,
    },

    // Claude Haiku 3.5 (legacy)
    "claude-3-5-haiku": {
      input: 0.8,
      output: 4,
      cacheWrite: 1,
      cacheRead: 0.08,
    },

    // Legacy Claude 3 Haiku
    "claude-3-haiku": {
      input: 0.25,
      output: 1.25,
      cacheWrite: 0.3,
      cacheRead: 0.03,
    },
  };

  // Sort keys by length (longest first) to match most specific patterns first
  const sortedKeys = Object.keys(pricing).sort((a, b) => b.length - a.length);

  let modelPricing = null;
  for (const prefix of sortedKeys) {
    if (normalizedModel.startsWith(prefix)) {
      modelPricing = pricing[prefix];
      break;
    }
  }

  if (!modelPricing) {
    return null; // Unknown model
  }

  // Calculate costs
  const inputCost = (usage.promptTokens / 1_000_000) * modelPricing.input;
  const outputCost = (usage.completionTokens / 1_000_000) * modelPricing.output;

  // Build breakdown components
  const breakdownParts: string[] = [];

  // Input tokens breakdown
  if (usage.promptTokens > 0) {
    breakdownParts.push(
      `Input: ${usage.promptTokens.toLocaleString()} tokens × $${modelPricing.input}/MTok = $${inputCost.toFixed(6)}`,
    );
  }

  // Output tokens breakdown
  if (usage.completionTokens > 0) {
    breakdownParts.push(
      `Output: ${usage.completionTokens.toLocaleString()} tokens × $${modelPricing.output}/MTok = $${outputCost.toFixed(6)}`,
    );
  }

  // Handle prompt caching costs if available
  let cacheCost = 0;
  if (usage.promptTokensDetails) {
    const { cachedTokens, cacheWriteTokens } = usage.promptTokensDetails;

    if (cacheWriteTokens && cacheWriteTokens > 0) {
      const cacheWriteCost =
        (cacheWriteTokens / 1_000_000) * modelPricing.cacheWrite;
      cacheCost += cacheWriteCost;
      breakdownParts.push(
        `Cache Write: ${cacheWriteTokens.toLocaleString()} tokens × $${modelPricing.cacheWrite}/MTok = $${cacheWriteCost.toFixed(6)}`,
      );
    }

    if (cachedTokens && cachedTokens > 0) {
      const cacheReadCost = (cachedTokens / 1_000_000) * modelPricing.cacheRead;
      cacheCost += cacheReadCost;
      breakdownParts.push(
        `Cache Read: ${cachedTokens.toLocaleString()} tokens × $${modelPricing.cacheRead}/MTok = $${cacheReadCost.toFixed(6)}`,
      );
    }
  }

  const totalCost = inputCost + outputCost + cacheCost;

  // Build final breakdown string
  let breakdown = `Model: ${model}\n`;
  breakdown += breakdownParts.join("\n");
  if (breakdownParts.length > 1) {
    breakdown += `\nTotal: $${totalCost.toFixed(6)}`;
  }

  return {
    cost: totalCost,
    breakdown,
  };
}

function calculateOpenAICost(
  model: string,
  usage: Usage,
): CostBreakdown | null {
  // Normalize model name
  const normalizedModel = model.toLowerCase();

  // Define pricing per million tokens (MTok) by model family prefix
  const pricing: Record<string, { input: number; output: number }> = {
    // GPT-6, GPT-5 and GPT-4.1 families. Every family is listed: a missing one would fall
    // through to a shorter prefix ("gpt-5", "gpt-4") and be billed at that model's price.
    "gpt-6.3-astra": { input: 8, output: 40 },
    "gpt-6.2-astra": { input: 8, output: 40 },
    "gpt-6.2-sol": { input: 2, output: 10 },
    "gpt-6.1-terra": { input: 1, output: 5 },
    "gpt-6.1-sol": { input: 2, output: 10 },
    "gpt-6-astra": { input: 10, output: 50 },
    "gpt-6-sol": { input: 2, output: 10 },
    "gpt-6-luna": { input: 0.1, output: 0.5 },
    "gpt-5.6-sol": { input: 5, output: 30 },
    "gpt-5.6-terra": { input: 2, output: 12 },
    "gpt-5.6-luna": { input: 0.2, output: 1.2 },
    "gpt-5.5-pro": { input: 30, output: 180 },
    "gpt-5.5": { input: 5, output: 30 },
    "gpt-5.4-pro": { input: 30, output: 180 },
    "gpt-5.4-mini": { input: 0.75, output: 4.5 },
    "gpt-5.4-nano": { input: 0.2, output: 1.25 },
    "gpt-5.4": { input: 2.5, output: 15 },
    "gpt-5.3-codex": { input: 1.75, output: 14 },
    "gpt-5.2-pro": { input: 21, output: 168 },
    "gpt-5.2": { input: 1.75, output: 14 },
    "gpt-5.1": { input: 1.25, output: 10 },
    "gpt-5-mini": { input: 0.25, output: 2 },
    "gpt-5-nano": { input: 0.05, output: 0.4 },
    "gpt-5": { input: 1.25, output: 10 },
    "gpt-6-cyber": { input: 20, output: 100 },
    "gpt-5.6-cyber": { input: 12.5, output: 75 },
    "gpt-5.5-cyber": { input: 12.5, output: 75 },
    "gpt-5-pro": { input: 15, output: 120 },
    "o3-pro": { input: 20, output: 80 },
    "o3-mini": { input: 1.1, output: 4.4 },
    "gpt-4.1-mini": { input: 0.4, output: 1.6 },
    "gpt-4.1-nano": { input: 0.1, output: 0.4 },
    "gpt-4.1": { input: 2, output: 8 },
    "o4-mini": { input: 1.1, output: 4.4 },
    "o3-deep-research": { input: 10, output: 40 },
    "o4-mini-deep-research": { input: 2, output: 8 },
    o3: { input: 2, output: 8 },
    "gpt-6-rosalind": { input: 10, output: 50 },
    "gpt-rosalind": { input: 5, output: 25 },

    // GPT-4o models (most specific first)
    "gpt-4o-mini": { input: 0.15, output: 0.6 },
    "gpt-4o-2024-05-13": { input: 5, output: 15 },
    "gpt-4o": { input: 2.5, output: 10 },

    // GPT-4 Turbo models
    "gpt-4-turbo": { input: 10, output: 30 },

    // GPT-3.5 Turbo models (most specific first)
    "gpt-3.5-turbo-instruct": { input: 1.5, output: 2 },
    "gpt-3.5-turbo-16k": { input: 3, output: 4 },
    "gpt-3.5-turbo-0125": { input: 0.5, output: 1.5 },
    "gpt-3.5-turbo-1106": { input: 1, output: 2 },
    "gpt-3.5-turbo-0613": { input: 1.5, output: 2 },
    "gpt-3.5-turbo-0301": { input: 1.5, output: 2 },
    // The bare alias points to gpt-3.5-turbo-0125
    "gpt-3.5-turbo": { input: 0.5, output: 1.5 },

    // GPT-4 32k context
    "gpt-4-32k": { input: 60, output: 120 },

    // Base GPT-4 (fallback for other gpt-4 variants)
    "gpt-4": { input: 30, output: 60 },
  };

  // Sort keys by length (longest first) to match most specific patterns first
  const sortedKeys = Object.keys(pricing).sort((a, b) => b.length - a.length);

  let modelPricing = null;
  for (const prefix of sortedKeys) {
    if (normalizedModel.startsWith(prefix)) {
      modelPricing = pricing[prefix];
      break;
    }
  }

  if (!modelPricing) {
    return null; // Unknown model
  }

  // Calculate costs
  const inputCost = (usage.promptTokens / 1_000_000) * modelPricing.input;
  const outputCost = (usage.completionTokens / 1_000_000) * modelPricing.output;

  // Build breakdown components
  const breakdownParts: string[] = [];

  if (usage.promptTokens > 0) {
    breakdownParts.push(
      `Input: ${usage.promptTokens.toLocaleString()} tokens × $${modelPricing.input}/MTok = $${inputCost.toFixed(6)}`,
    );
  }

  if (usage.completionTokens > 0) {
    breakdownParts.push(
      `Output: ${usage.completionTokens.toLocaleString()} tokens × $${modelPricing.output}/MTok = $${outputCost.toFixed(6)}`,
    );
  }

  const totalCost = inputCost + outputCost;

  // Build final breakdown string
  let breakdown = `Model: ${model}\n`;
  breakdown += breakdownParts.join("\n");
  if (breakdownParts.length > 1) {
    breakdown += `\nTotal: $${totalCost.toFixed(6)}`;
  }

  return {
    cost: totalCost,
    breakdown,
  };
}

export function calculateRequestCost(
  provider: string,
  model: string,
  usage: Usage,
): CostBreakdown | null {
  switch (provider.toLowerCase()) {
    case "anthropic":
      return calculateAnthropicCost(model, usage);
    case "openai":
      return calculateOpenAICost(model, usage);
    default:
      return null;
  }
}
