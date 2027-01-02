import { afterEach, describe, expect, it, vi } from "vitest";
import {
  contextCorrectionFor,
  resetContextCorrections,
} from "../llm/contextOverflow";
import { MAX_OVERFLOW_RETRIES, withOverflowRetry } from "./overflowRetry";

const overflow = (actual = 1_000_003) =>
  new Error(`prompt is too long: ${actual} tokens > 1000000 maximum`);

afterEach(() => resetContextCorrections());

describe("withOverflowRetry", () => {
  it("returns the result of a request that fits, without retrying", async () => {
    const run = vi.fn(async (n: number) => n);
    expect(await withOverflowRetry(10_000, run, { headTokens: 100 })).toBe(
      10_000,
    );
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("runs again with a smaller budget after an overflow", async () => {
    const run = vi
      .fn()
      .mockRejectedValueOnce(overflow())
      .mockImplementationOnce(async (n: number) => n);
    const got = await withOverflowRetry(810_000, run, { headTokens: 10_000 });
    expect(run).toHaveBeenCalledTimes(2);
    expect(got).toBeLessThan(810_000);
    // the head is not part of what shrinks
    expect(got).toBe(
      Math.floor(820_000 * (1_000_000 / 1_000_003) * 0.85) - 10_000,
    );
  });

  it("gives up after the retries and throws the provider's error", async () => {
    const run = vi.fn().mockRejectedValue(overflow());
    await expect(
      withOverflowRetry(810_000, run, { headTokens: 0 }),
    ).rejects.toThrow("prompt is too long");
    expect(run).toHaveBeenCalledTimes(MAX_OVERFLOW_RETRIES + 1);
  });

  it("runs again with a smaller budget after a KV capacity refusal", async () => {
    const run = vi
      .fn()
      .mockRejectedValueOnce(
        new Error(
          "the KV pool has no room for this prompt (the KV pool has no room and no running slot to preempt)",
        ),
      )
      .mockImplementationOnce(async (n: number) => n);
    const got = await withOverflowRetry(810_000, run, { headTokens: 10_000 });
    expect(run).toHaveBeenCalledTimes(2);
    expect(got).toBe(Math.floor(820_000 * 0.7) - 10_000);
  });

  it("does not retry another error, or after an abort", async () => {
    const other = vi.fn().mockRejectedValue(new Error("connection reset"));
    await expect(
      withOverflowRetry(10_000, other, { headTokens: 0 }),
    ).rejects.toThrow("connection reset");
    expect(other).toHaveBeenCalledTimes(1);

    const controller = new AbortController();
    controller.abort();
    const aborted = vi.fn().mockRejectedValue(overflow());
    await expect(
      withOverflowRetry(10_000, aborted, {
        headTokens: 0,
        signal: controller.signal,
      }),
    ).rejects.toThrow();
    expect(aborted).toHaveBeenCalledTimes(1);
  });

  it("stops when the budget cannot shrink below the floor", async () => {
    const run = vi.fn().mockRejectedValue(overflow());
    await expect(
      withOverflowRetry(1_200, run, { headTokens: 0 }),
    ).rejects.toThrow("prompt is too long");
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("teaches the model's correction from what the provider counted", async () => {
    const run = vi
      .fn()
      .mockRejectedValueOnce(overflow(1_067_710))
      .mockResolvedValueOnce("ok");
    await withOverflowRetry(810_000, run, {
      headTokens: 0,
      model: "claude-x",
      lastRequestEstimate: () => 995_000,
    });
    expect(contextCorrectionFor("claude-x")).toBeCloseTo(
      (1_067_710 / 995_000) * 1.05,
      6,
    );
    expect(contextCorrectionFor("other")).toBe(1);
  });

  it("learns nothing without an estimate or a model", async () => {
    const run = vi
      .fn()
      .mockRejectedValueOnce(overflow())
      .mockResolvedValueOnce("ok");
    await withOverflowRetry(810_000, run, {
      headTokens: 0,
      model: "m",
    });
    expect(contextCorrectionFor("m")).toBe(1);
  });
});
