import { describe, expect, it } from "vitest";
import {
  clampCompactionTarget,
  compactionNotches,
  maxCompactionTarget,
  MIN_COMPACTION_TARGET,
  targetShare,
  thresholdsForTarget,
} from "./compactionTarget";
import { CONTEXT_THRESHOLDS, outputReserve } from "./contextThresholds";

describe("maxCompactionTarget", () => {
  it("is the window less the safety buffer and the reply reserve", () => {
    // 1M window: safety 1,000, reserve capped at 10% of the window or maxTokens
    expect(maxCompactionTarget(1_000_000, 32_000)).toBe(
      1_000_000 - 1_000 - 32_000,
    );
  });

  it("reserves at most a tenth of the window for a huge reply limit", () => {
    const reserve = outputReserve(100_000, 1_000_000);
    expect(reserve).toBe(10_000);
    expect(maxCompactionTarget(100_000, 1_000_000)).toBe(
      100_000 - 1_000 - 10_000,
    );
  });

  it("reserves a thousand tokens when no reply limit is given", () => {
    expect(maxCompactionTarget(128_000)).toBe(128_000 - 1_000 - 1_000);
  });

  it("is zero for a window that cannot hold the buffer and the reserve", () => {
    // 1,000 tokens of reserve and 20 of safety leave nothing in a 1,000 window
    expect(maxCompactionTarget(1_000, 4_096)).toBe(0);
    expect(maxCompactionTarget(1_020, 4_096)).toBe(0);
    expect(maxCompactionTarget(1_500, 4_096)).toBe(470);
  });

  it("is zero for no window, a negative one and NaN", () => {
    expect(maxCompactionTarget(0)).toBe(0);
    expect(maxCompactionTarget(-5)).toBe(0);
    expect(maxCompactionTarget(Number.NaN)).toBe(0);
    expect(maxCompactionTarget(Number.POSITIVE_INFINITY)).toBe(0);
  });
});

describe("clampCompactionTarget", () => {
  it("keeps a value in range as it is", () => {
    expect(clampCompactionTarget(200_000, 1_000_000, 32_000)).toBe(200_000);
  });

  it("never goes above the window's room", () => {
    const max = maxCompactionTarget(200_000, 8_000);
    expect(clampCompactionTarget(5_000_000, 200_000, 8_000)).toBe(max);
    expect(clampCompactionTarget(200_000, 200_000, 8_000)).toBe(max);
  });

  it("never goes below the lowest target", () => {
    expect(clampCompactionTarget(1, 200_000, 8_000)).toBe(
      MIN_COMPACTION_TARGET,
    );
    expect(clampCompactionTarget(-100, 200_000, 8_000)).toBe(
      MIN_COMPACTION_TARGET,
    );
  });

  it("lets the window's room win when it is below the lowest target", () => {
    const max = maxCompactionTarget(9_000);
    expect(max).toBeLessThan(MIN_COMPACTION_TARGET);
    expect(clampCompactionTarget(100, 9_000)).toBe(max);
    expect(clampCompactionTarget(100_000, 9_000)).toBe(max);
  });

  it("rounds to a whole number", () => {
    expect(clampCompactionTarget(50_000.6, 1_000_000, 32_000)).toBe(50_001);
  });

  it("is zero for a window with no room", () => {
    expect(clampCompactionTarget(50_000, 0)).toBe(0);
  });
});

describe("compactionNotches", () => {
  it("ends at the most the window allows", () => {
    const notches = compactionNotches({ window: 1_000_000, maxTokens: 32_000 });
    expect(notches[notches.length - 1]).toBe(
      maxCompactionTarget(1_000_000, 32_000),
    );
  });

  it("is ascending, without repeats and inside the allowed range", () => {
    const notches = compactionNotches({
      window: 1_000_000,
      maxTokens: 32_000,
      current: 150_000,
    });
    expect(notches).toEqual([...new Set(notches)].sort((a, b) => a - b));
    expect(notches[0]).toBeGreaterThanOrEqual(MIN_COMPACTION_TARGET);
    expect(Math.max(...notches)).toBeLessThanOrEqual(
      maxCompactionTarget(1_000_000, 32_000),
    );
  });

  it("offers the usual sizes that fit and none that do not", () => {
    const notches = compactionNotches({ window: 200_000, maxTokens: 8_000 });
    expect(notches).toContain(131_072);
    expect(notches).not.toContain(262_144);
    expect(notches).not.toContain(1_000_000);
  });

  it("includes the current value", () => {
    const notches = compactionNotches({
      window: 1_000_000,
      maxTokens: 32_000,
      current: 150_000,
    });
    expect(notches).toContain(150_000);
  });

  it("clamps a current value that is above the window's room", () => {
    const max = maxCompactionTarget(200_000, 8_000);
    const notches = compactionNotches({
      window: 200_000,
      maxTokens: 8_000,
      current: 900_000,
    });
    expect(notches).not.toContain(900_000);
    expect(notches[notches.length - 1]).toBe(max);
  });

  it("does not repeat the top when the current value is the top", () => {
    const max = maxCompactionTarget(200_000, 8_000);
    const notches = compactionNotches({
      window: 200_000,
      maxTokens: 8_000,
      current: max,
    });
    expect(notches.filter((n) => n === max)).toHaveLength(1);
  });

  it("has one stop for a window that only allows one", () => {
    const max = maxCompactionTarget(9_000);
    expect(compactionNotches({ window: 9_000 })).toEqual([max]);
  });

  it("is empty for no usable window", () => {
    expect(compactionNotches({ window: 0 })).toEqual([]);
    expect(compactionNotches({ window: 1_000, maxTokens: 4_096 })).toEqual([]);
  });

  it("ignores a current value that is not a number", () => {
    const base = compactionNotches({ window: 200_000, maxTokens: 8_000 });
    expect(
      compactionNotches({
        window: 200_000,
        maxTokens: 8_000,
        current: Number.NaN,
      }),
    ).toEqual(base);
  });
});

describe("targetShare", () => {
  it("is the target over the window", () => {
    expect(targetShare(250_000, 1_000_000)).toBe(0.25);
  });

  it("never passes one", () => {
    expect(targetShare(2_000_000, 1_000_000)).toBe(1);
  });

  it("is zero for no window or no target", () => {
    expect(targetShare(100, 0)).toBe(0);
    expect(targetShare(0, 1_000)).toBe(0);
    expect(targetShare(-1, 1_000)).toBe(0);
    expect(targetShare(100, Number.NaN)).toBe(0);
  });
});

describe("thresholdsForTarget", () => {
  const cloud = CONTEXT_THRESHOLDS.cloud;
  const local = CONTEXT_THRESHOLDS.local;

  it("returns the shares as they are with no target", () => {
    expect(thresholdsForTarget(cloud, 1_000_000)).toBe(cloud);
    expect(thresholdsForTarget(cloud, 1_000_000, undefined)).toBe(cloud);
  });

  it("moves the force mark to the target", () => {
    const t = thresholdsForTarget(cloud, 1_000_000, 200_000);
    expect(t.force * 1_000_000).toBeCloseTo(200_000, 6);
  });

  it("keeps the order: drop-to below prepare below force", () => {
    for (const shares of [cloud, local]) {
      const t = thresholdsForTarget(shares, 1_000_000, 100_000);
      expect(t.dropTo).toBeLessThan(t.prepare);
      expect(t.prepare).toBeLessThan(t.force);
    }
  });

  it("keeps the proportions of the marks", () => {
    const t = thresholdsForTarget(local, 1_000_000, 425_000);
    expect(t.prepare / t.force).toBeCloseTo(local.prepare / local.force, 9);
    expect(t.dropTo / t.force).toBeCloseTo(local.dropTo / local.force, 9);
  });

  it("shrinks the verbatim tail with the marks, not its token cap", () => {
    const t = thresholdsForTarget(cloud, 1_000_000, 90_000);
    expect(t.tailShare).toBeLessThan(cloud.tailShare);
    expect(t.tailMaxTokens).toBe(cloud.tailMaxTokens);
  });

  it("caps the tail token limit by the room a small window has left", () => {
    const t = thresholdsForTarget(local, 16_384, 10_000);
    expect(t.tailMaxTokens).toBeLessThan(local.tailMaxTokens);
    expect(t.tailMaxTokens).toBeLessThan(16_384);
  });

  it("keeps the tail below the force mark", () => {
    const t = thresholdsForTarget(cloud, 1_000_000, 90_000);
    expect(t.tailShare).toBeLessThan(t.force);
  });

  it("never raises a mark: a target at the force mark changes nothing", () => {
    expect(thresholdsForTarget(cloud, 1_000_000, 900_000)).toBe(cloud);
  });

  it("never raises a mark: a target above the force mark changes nothing", () => {
    expect(thresholdsForTarget(cloud, 1_000_000, 990_000)).toBe(cloud);
    expect(thresholdsForTarget(local, 1_000_000, 5_000_000)).toBe(local);
  });

  it("acts just below the force mark", () => {
    const t = thresholdsForTarget(cloud, 1_000_000, 899_999);
    expect(t).not.toBe(cloud);
    expect(t.force).toBeLessThan(cloud.force);
  });

  it("ignores a target that is zero, negative or not a number", () => {
    expect(thresholdsForTarget(cloud, 1_000_000, 0)).toBe(cloud);
    expect(thresholdsForTarget(cloud, 1_000_000, -5)).toBe(cloud);
    expect(thresholdsForTarget(cloud, 1_000_000, Number.NaN)).toBe(cloud);
  });

  it("ignores a window that is not usable", () => {
    expect(thresholdsForTarget(cloud, 0, 1_000)).toBe(cloud);
    expect(thresholdsForTarget(cloud, Number.NaN, 1_000)).toBe(cloud);
  });

  it("does not change the table it was given", () => {
    const before = { ...cloud };
    thresholdsForTarget(cloud, 1_000_000, 100_000);
    expect(cloud).toEqual(before);
  });
});
