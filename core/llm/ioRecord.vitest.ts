import { describe, expect, it } from "vitest";

import type { RequestTiming, Usage } from "../index.js";
import {
  describeModelRecord,
  describeRequestInput,
  formatDuration,
  formatTokensIn,
  IoMonitor,
  requestFigures,
  selectModelRecord,
  UNSPECIFIED,
} from "./ioRecord";

const T0 = 1_000_000;

function timing(over: Partial<RequestTiming> = {}): RequestTiming {
  return {
    sentAt: T0,
    phase: "writing",
    phaseSince: T0,
    phases: [],
    outputChars: 400,
    firstTokenMs: { value: 1_800, source: "measured" },
    outputTokens: { value: 1_240, source: "server" },
    outputRate: { value: 38, source: "measured" },
    ...over,
  };
}

const hosted: Usage = {
  promptTokens: 2_300,
  completionTokens: 1_240,
  promptTokensDetails: { cachedTokens: 38_900 },
};

describe("the per-model record", () => {
  it("counts requests, failures, cancels and retries per provider and model", () => {
    let now = T0;
    const io = new IoMonitor(() => now);
    const base = { provider: "bedrock", model: "haiku" };
    io.recordModelRequest({ ...base, outcome: "success", timing: timing() });
    io.recordModelRequest({ ...base, outcome: "error", retries: 2 });
    io.recordModelRequest({ ...base, outcome: "cancelled" });
    now = T0 + 5;
    io.recordModelRequest({
      provider: "openai",
      model: "qwen",
      outcome: "success",
    });
    const { models, since } = io.snapshot();
    expect(since).toBe(T0);
    // The model used last comes first
    expect(models.map((m) => m.key)).toEqual(["openai/qwen", "bedrock/haiku"]);
    expect(models[1]).toMatchObject({
      kind: "model",
      requests: 3,
      failures: 1,
      cancelled: 1,
      retries: 2,
    });
  });

  it("adds tokens in and out, and counts the cached part into the prompt where the provider leaves it out", () => {
    const io = new IoMonitor(() => T0);
    const end = {
      provider: "bedrock",
      model: "us.anthropic.claude-haiku-4-5-20251001-v1:0",
      outcome: "success" as const,
      usage: hosted,
      timing: timing(),
    };
    io.recordModelRequest(end);
    io.recordModelRequest(end);
    const [m] = io.snapshot().models;
    expect(m.promptTokens).toBe(2 * (2_300 + 38_900));
    expect(m.cachedTokens).toBe(2 * 38_900);
    expect(m.outputTokens).toBe(2_480);
    expect(m.outputTokensEstimated).toBe(false);
    expect(describeModelRecord(m).tokensIn).toBe("82,400 (77,800 cached)");
  });

  it("keeps the average and the last output rate, and the average, last and slowest first token", () => {
    const io = new IoMonitor(() => T0);
    const end = (rate: number, first: number) => ({
      provider: "p",
      model: "m",
      outcome: "success" as const,
      timing: timing({
        outputRate: { value: rate, source: "measured" },
        firstTokenMs: { value: first, source: "measured" },
      }),
    });
    io.recordModelRequest(end(30, 1_000));
    io.recordModelRequest(end(60, 4_000));
    io.recordModelRequest(end(45, 1_000));
    const [m] = io.snapshot().models;
    expect(m.outputRate).toMatchObject({
      count: 3,
      average: 45,
      last: 45,
      min: 30,
      max: 60,
      estimated: 0,
    });
    expect(m.firstToken).toEqual({
      count: 3,
      averageMs: 2_000,
      lastMs: 1_000,
      slowestMs: 4_000,
    });
    const row = describeModelRecord(m);
    expect(row.outputRateAverage).toBe("45 tok/s");
    expect(row.firstTokenAverage).toBe("2.0 s");
    expect(row.firstTokenLast).toBe("1.0 s");
  });

  it("says about for an average any part of which was estimated, and for estimated output", () => {
    const io = new IoMonitor(() => T0);
    const base = { provider: "p", model: "m", outcome: "success" as const };
    io.recordModelRequest({ ...base, timing: timing() });
    io.recordModelRequest({
      ...base,
      timing: timing({
        outputRate: { value: 42, source: "estimate" },
        outputTokens: { value: 100, source: "estimate" },
      }),
    });
    const row = describeModelRecord(io.snapshot().models[0]);
    expect(row.outputRateAverage).toBe("about 40 tok/s");
    expect(row.outputRateLast).toBe("about 42 tok/s");
    expect(row.tokensOut).toBe("about 1,340");
  });

  it("says unspecified for what no request reported", () => {
    const io = new IoMonitor(() => T0);
    io.recordModelRequest({ provider: "p", model: "m", outcome: "error" });
    const row = describeModelRecord(io.snapshot().models[0]);
    expect(row).toMatchObject({
      name: "p/m",
      requests: "1",
      failures: "1",
      retries: "0",
      tokensIn: UNSPECIFIED,
      tokensOut: UNSPECIFIED,
      outputRateAverage: UNSPECIFIED,
      outputRateLast: UNSPECIFIED,
      firstTokenAverage: UNSPECIFIED,
      firstTokenLast: UNSPECIFIED,
      promptRate: UNSPECIFIED,
    });
  });

  it("keeps the prompt read rate only from a server that reports it", () => {
    const io = new IoMonitor(() => T0);
    io.recordModelRequest({
      provider: "openai",
      model: "local",
      title: "Strata",
      outcome: "success",
      usage: { promptTokens: 417_856, completionTokens: 729 },
      timing: timing({
        prefill: {
          read: 401_472,
          cached: 16_384,
          rate: 4_649,
          source: "server",
        },
      }),
    });
    io.recordModelRequest({
      provider: "anthropic",
      model: "claude",
      outcome: "success",
      usage: hosted,
      timing: timing(),
    });
    const rows = io.snapshot().models.map(describeModelRecord);
    const local = rows.find((r) => r.name === "Strata (openai)")!;
    expect(local.promptRate).toBe("4,649 tok/s");
    expect(local.tokensIn).toBe("417,856 (16,384 cached)");
    expect(rows.find((r) => r.key === "anthropic/claude")!.promptRate).toBe(
      UNSPECIFIED,
    );
  });

  it("is empty again after a reset, as after a restart", () => {
    let now = T0;
    const io = new IoMonitor(() => now);
    io.recordModelRequest({ provider: "p", model: "m", outcome: "success" });
    now = T0 + 60_000;
    io.reset();
    expect(io.snapshot()).toEqual({ since: T0 + 60_000, models: [] });
  });

  it("hands out copies: a view cannot change the record", () => {
    const io = new IoMonitor(() => T0);
    io.recordModelRequest({ provider: "p", model: "m", outcome: "success" });
    io.snapshot().models[0].requests = 99;
    expect(io.snapshot().models[0].requests).toBe(1);
  });

  it("holds numbers and names only, whatever the usage carried", () => {
    const io = new IoMonitor(() => T0);
    io.recordModelRequest({
      provider: "p",
      model: "m",
      outcome: "success",
      usage: hosted,
      timing: timing({ toolName: "run_terminal_command" }),
    });
    const text = JSON.stringify(io.snapshot());
    expect(text).not.toContain("run_terminal_command");
    expect(text).not.toContain("phases");
  });
});

describe("the input side of one request", () => {
  it("gives prompt tokens, cached tokens, first token and the read rate", () => {
    const f = requestFigures(
      {
        provider: "openai",
        model: "local",
        outcome: "success",
        usage: {
          promptTokens: 12_000,
          completionTokens: 300,
          promptTokensPerSecond: 4_512,
          promptTokensDetails: { cachedTokens: 10_000 },
        },
        timing: timing({ firstTokenMs: { value: 900, source: "measured" } }),
      },
      T0,
    );
    expect(describeRequestInput(f)).toEqual({
      promptTokens: "12,000",
      cachedTokens: "10,000",
      firstToken: "0.9 s",
      promptRate: "4,512 tok/s",
    });
  });

  it("says unspecified where the provider gives nothing", () => {
    const f = requestFigures(
      {
        provider: "openai",
        model: "gpt",
        outcome: "success",
        usage: { promptTokens: 500, completionTokens: 20 },
        timing: timing(),
      },
      T0,
    );
    expect(describeRequestInput(f)).toMatchObject({
      promptTokens: "500",
      cachedTokens: UNSPECIFIED,
      promptRate: UNSPECIFIED,
    });
    expect(describeRequestInput({})).toEqual({
      promptTokens: UNSPECIFIED,
      cachedTokens: UNSPECIFIED,
      firstToken: UNSPECIFIED,
      promptRate: UNSPECIFIED,
    });
    expect(formatTokensIn(500, undefined)).toBe("500 (cached unspecified)");
  });

  it("words durations by size", () => {
    expect(formatDuration(1_840)).toBe("1.8 s");
    expect(formatDuration(86_400)).toBe("1 min 26 s");
    expect(formatDuration(14_200)).toBe("14 s");
  });
});

describe("selectModelRecord", () => {
  it("gives the record of one provider and model, or none", () => {
    const io = new IoMonitor(() => T0);
    io.recordModelRequest({ provider: "a", model: "m", outcome: "success" });
    io.recordModelRequest({ provider: "b", model: "m", outcome: "error" });
    const snapshot = io.snapshot();
    expect(selectModelRecord(snapshot, "a", "m")?.failures).toBe(0);
    expect(selectModelRecord(snapshot, "b", "m")?.failures).toBe(1);
    expect(selectModelRecord(snapshot, "a", "other")).toBeUndefined();
    expect(selectModelRecord(undefined, "a", "m")).toBeUndefined();
  });
});
