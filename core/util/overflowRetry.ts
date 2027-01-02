import { parseCapacityOverflow } from "../llm/capacityOverflow.js";
import {
  budgetAfterOverflow,
  contextCorrectionFor,
  correctionFromOverflow,
  learnContextCorrection,
  OVERFLOW_RETRY_SHRINK,
  parseContextOverflow,
} from "../llm/contextOverflow.js";

/** How many times a refused summary request is built again, smaller. */
export const MAX_OVERFLOW_RETRIES = 3;

export interface OverflowRetryOptions {
  /** Tokens the request carries besides the span: its system message and tools. */
  headTokens: number;
  /** The model name, to remember what the refusal showed about its counting. */
  model?: string;
  /**
   * Our estimate of the whole request the provider just refused (head and
   * prompt), when the caller measured it. With the provider's count it gives
   * the model's correction, so the chat and the next compaction budget from
   * the same truth.
   */
  lastRequestEstimate?: () => number | undefined;
  signal?: AbortSignal;
  maxRetries?: number;
  /** Smallest budget worth trying. */
  floor?: number;
}

/**
 * Runs `run(requestTokens)`; when the provider refuses the request as too
 * long ("prompt is too long: 1000003 tokens > 1000000 maximum"), it runs
 * again with a budget shrunk by how far over the limit the provider counted
 * (budgetAfterOverflow), up to `maxRetries` times. A capacity refusal (the
 * KV pool had no room) shrinks the same way by OVERFLOW_RETRY_SHRINK: the
 * live conversation may still occupy cache, so a smaller summary can fit.
 * Any other error, an aborted signal, or a budget that cannot shrink
 * further throws the provider's own error.
 */
export async function withOverflowRetry<T>(
  requestTokens: number,
  run: (requestTokens: number) => Promise<T>,
  options: OverflowRetryOptions,
): Promise<T> {
  const {
    headTokens,
    model,
    lastRequestEstimate,
    signal,
    maxRetries = MAX_OVERFLOW_RETRIES,
    floor = 1_024,
  } = options;
  let budget = requestTokens;
  for (let attempt = 0; ; attempt++) {
    try {
      return await run(budget);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const overflow = parseContextOverflow(message);
      const capacity = overflow ? undefined : parseCapacityOverflow(message);
      if (
        (!overflow && !capacity) ||
        signal?.aborted ||
        attempt >= maxRetries
      ) {
        throw error;
      }
      if (overflow) {
        const estimate = lastRequestEstimate?.();
        if (model && estimate) {
          const factor = correctionFromOverflow(
            overflow,
            estimate,
            contextCorrectionFor(model),
          );
          if (factor !== undefined) learnContextCorrection(model, factor);
        }
      }
      const total = overflow
        ? budgetAfterOverflow(overflow, budget + headTokens, floor)
        : Math.floor((budget + headTokens) * OVERFLOW_RETRY_SHRINK);
      const next = total === undefined ? undefined : total - headTokens;
      if (next === undefined || next < floor || next >= budget) throw error;
      budget = next;
    }
  }
}
