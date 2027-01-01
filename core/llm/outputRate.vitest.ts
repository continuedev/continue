import { describe, expect, it } from "vitest";

import type { ChatMessage } from "../index.js";
import {
  formatNoData,
  formatOutputRate,
  liveOutputRate,
  newOutputMeter,
  noteOutput,
  noteOutputMessages,
  outputStatus,
  SAMPLE_BUCKET_MS,
  silentMs,
} from "./outputRate";
import { LIVE_WINDOW_MS, RequestTimer, STALL_MS } from "./requestTiming";

const T0 = 1_000_000;

/** `perSecond` characters a second from `from` to `to`, every 100 ms. */
function stream(from: number, to: number, perSecond: number) {
  const meter = newOutputMeter();
  for (let t = from; t <= to; t += 100) noteOutput(meter, t, perSecond / 10);
  return meter;
}

describe("the live output rate", () => {
  it("states no rate over less than one second of output", () => {
    const meter = stream(T0, T0 + 900, 400);
    expect(liveOutputRate(meter, T0 + 900)).toBeUndefined();
    expect(outputStatus(meter, T0 + 900)).toEqual({});
  });

  it("is an estimate from characters at four per token, said with about", () => {
    // 400 characters a second is about 100 tokens a second
    const meter = stream(T0, T0 + 5_000, 400);
    const rate = liveOutputRate(meter, T0 + 5_000);
    expect(rate?.source).toBe("estimate");
    expect(rate?.value).toBeGreaterThanOrEqual(100);
    expect(rate?.value).toBeLessThanOrEqual(110);
    expect(outputStatus(meter, T0 + 5_000).rate).toMatch(
      /^about 1\d\d tok\/s$/,
    );
  });

  it("is a moving average of the last three seconds, not of the whole reply", () => {
    const meter = stream(T0, T0 + 10_000, 400);
    // Ten more seconds at a tenth of the pace
    for (let t = T0 + 10_100; t <= T0 + 20_000; t += 100) {
      noteOutput(meter, t, 4);
    }
    const rate = liveOutputRate(meter, T0 + 20_000);
    expect(rate?.value).toBeGreaterThanOrEqual(10);
    expect(rate?.value).toBeLessThanOrEqual(11);
  });

  it("gives no estimate before twenty tokens' worth of characters", () => {
    const meter = newOutputMeter();
    noteOutput(meter, T0, 30);
    noteOutput(meter, T0 + 2_000, 30);
    expect(liveOutputRate(meter, T0 + 2_000)).toBeUndefined();
  });

  it("falls and then clears when the stream goes quiet: the last value is never kept", () => {
    const meter = stream(T0, T0 + 5_000, 400);
    const live = liveOutputRate(meter, T0 + 5_000)!.value;
    const later = liveOutputRate(meter, T0 + 6_500)!.value;
    expect(later).toBeLessThan(live);
    const last = liveOutputRate(meter, T0 + 7_900)!.value;
    expect(last).toBeLessThan(later);
    expect(
      liveOutputRate(meter, T0 + 5_000 + LIVE_WINDOW_MS + 1),
    ).toBeUndefined();
    expect(outputStatus(meter, T0 + 10_000)).toEqual({});
  });

  it("says no data, and no rate, from the stall threshold on", () => {
    const meter = stream(T0, T0 + 5_000, 400);
    const end = T0 + 5_000;
    expect(outputStatus(meter, end + STALL_MS - 1).noData).toBeUndefined();
    expect(outputStatus(meter, end + STALL_MS)).toEqual({
      noData: "no data for 15 s",
    });
    expect(outputStatus(meter, end + 75_000)).toEqual({
      noData: "no data for 1 min 15 s",
    });
    expect(silentMs(meter, end + 20_000)).toBe(20_000);
  });

  it("does not call a stream quiet while other data of it arrives", () => {
    const meter = stream(T0, T0 + 5_000, 400);
    // Something that is not output (prompt progress, a hold) arrived later
    expect(outputStatus(meter, T0 + 25_000, T0 + 24_000)).toEqual({});
  });

  it("resumes with a rate when data comes back after a stall", () => {
    const meter = stream(T0, T0 + 5_000, 400);
    expect(outputStatus(meter, T0 + 30_000).noData).toBe("no data for 25 s");
    for (let t = T0 + 30_000; t <= T0 + 32_000; t += 100) {
      noteOutput(meter, t, 40);
    }
    const status = outputStatus(meter, T0 + 32_000);
    expect(status.noData).toBeUndefined();
    expect(status.rate).toMatch(/^about \d+ tok\/s$/);
  });

  it("is measured, without about, when the provider counts tokens while it streams", () => {
    const meter = newOutputMeter();
    for (let i = 0; i <= 40; i++) {
      // 50 tokens a second by the provider's count; the characters say 100
      noteOutput(meter, T0 + i * 100, 40, 1 + i * 5);
    }
    const rate = liveOutputRate(meter, T0 + 4_000);
    expect(rate?.source).toBe("measured");
    expect(rate?.value).toBeCloseTo(50, 0);
    expect(outputStatus(meter, T0 + 4_000).rate).toBe("50 tok/s");
  });

  it("stays an estimate when the provider counted once (Anthropic's first event)", () => {
    const meter = newOutputMeter();
    noteOutput(meter, T0, 40, 1);
    for (let t = T0 + 100; t <= T0 + 4_000; t += 100) noteOutput(meter, t, 40);
    expect(liveOutputRate(meter, T0 + 4_000)?.source).toBe("estimate");
  });

  it("keeps a bounded window however many chunks arrive", () => {
    const meter = newOutputMeter();
    for (let t = T0; t < T0 + 60_000; t += 5) noteOutput(meter, t, 3, t - T0);
    expect(meter.samples.length).toBeLessThanOrEqual(
      LIVE_WINDOW_MS / SAMPLE_BUCKET_MS + 2,
    );
    expect(meter.chars).toBe(36_000);
  });
});

describe("counting from chunks", () => {
  const chunks: ChatMessage[] = [
    { role: "thinking", content: "abcd" },
    { role: "assistant", content: "efgh" },
    {
      role: "assistant",
      content: "",
      toolCalls: [{ type: "function", function: { arguments: '{"a":' } }],
    },
    // Not output: none of these counts
    {
      role: "assistant",
      content: "",
      promptProgress: { total: 10, cache: 0, processed: 5, timeMs: 1 },
    },
    { role: "assistant", content: "", recoveryHold: "start" },
  ];

  it("counts reasoning, text and tool arguments, and nothing else", () => {
    const meter = newOutputMeter();
    noteOutputMessages(meter, T0, chunks);
    expect(meter.chars).toBe(13);
    expect(meter.firstAt).toBe(T0);
  });

  it("does not start the clock on a batch without output", () => {
    const meter = newOutputMeter();
    noteOutputMessages(meter, T0, chunks.slice(3));
    expect(meter.firstAt).toBeUndefined();
    expect(outputStatus(meter, T0 + 60_000)).toEqual({});
  });

  it("agrees with the request's own timing record on the same stream", () => {
    let now = T0;
    const timer = new RequestTimer(() => now);
    const meter = newOutputMeter();
    for (; now <= T0 + 6_000; now += 100) {
      const m: ChatMessage = { role: "assistant", content: "x".repeat(24) };
      timer.chunk(m);
      noteOutputMessages(meter, now, [m]);
    }
    now = T0 + 6_000;
    expect(liveOutputRate(meter, now)?.value).toBeCloseTo(
      timer.snapshot().outputRate!.value,
      0,
    );
  });
});

describe("formatting", () => {
  it("rounds to whole tokens from 10 on and one decimal below", () => {
    expect(formatOutputRate({ value: 38.4, source: "measured" })).toBe(
      "38 tok/s",
    );
    expect(formatOutputRate({ value: 4.56, source: "server" })).toBe(
      "4.6 tok/s",
    );
    expect(formatOutputRate({ value: 3, source: "estimate" })).toBe(
      "about 3 tok/s",
    );
    expect(formatOutputRate({ value: 4649, source: "server" })).toBe(
      "4,649 tok/s",
    );
  });

  it("never says an estimate without about", () => {
    for (const value of [0.4, 9.96, 42, 1200]) {
      expect(formatOutputRate({ value, source: "estimate" })).toMatch(
        /^about /,
      );
    }
  });

  it("words a silence in seconds, then minutes", () => {
    expect(formatNoData(12_400)).toBe("no data for 12 s");
    expect(formatNoData(120_000)).toBe("no data for 2 min");
  });
});
