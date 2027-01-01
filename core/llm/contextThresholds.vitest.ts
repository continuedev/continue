import { describe, expect, it } from "vitest";
import {
  COMPACTION_SUMMARY_TOKENS,
  CONTEXT_THRESHOLDS,
  compactionSummaryReplyTokens,
  countingSafetyBuffer,
  outputReserve,
  verbatimTailRoom,
} from "./contextThresholds";
import { tailBudget } from "../util/compactionPlan";

describe("compactionSummaryReplyTokens", () => {
  it("keeps the usual summary size on a large window", () => {
    expect(compactionSummaryReplyTokens(128_000)).toBe(
      COMPACTION_SUMMARY_TOKENS,
    );
  });

  it("scales the summary reply down on a 16K–32K window", () => {
    expect(compactionSummaryReplyTokens(16_384)).toBeLessThan(
      COMPACTION_SUMMARY_TOKENS,
    );
    expect(compactionSummaryReplyTokens(16_384)).toBe(
      Math.floor(16_384 * 0.25),
    );
    expect(compactionSummaryReplyTokens(32_768)).toBe(
      COMPACTION_SUMMARY_TOKENS,
    );
  });

  it("is zero for no window", () => {
    expect(compactionSummaryReplyTokens(0)).toBe(0);
    expect(compactionSummaryReplyTokens(Number.NaN)).toBe(0);
  });
});

describe("verbatim tail and summary on a small planning window", () => {
  it.each([16_384, 32_768])(
    "summary plus tail plus output reserve fit a %s-token window",
    (window) => {
      const summary = compactionSummaryReplyTokens(window);
      const tail = tailBudget({
        window,
        thresholds: CONTEXT_THRESHOLDS.local,
      });
      const reserve = outputReserve(window);
      expect(summary + tail + reserve).toBeLessThanOrEqual(window);
      expect(tail).toBeLessThanOrEqual(verbatimTailRoom(window));
      expect(CONTEXT_THRESHOLDS.local.tailMaxTokens).toBeGreaterThan(window);
    },
  );

  it("leaves the counting buffer out of the tail's room", () => {
    const window = 16_384;
    expect(verbatimTailRoom(window)).toBe(
      Math.floor(
        window -
          compactionSummaryReplyTokens(window) -
          outputReserve(window) -
          countingSafetyBuffer(window),
      ),
    );
  });
});
