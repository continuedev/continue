import { ModelConfig } from "@continuedev/config-yaml";
import { BaseLlmApi } from "@continuedev/openai-adapters";
import type { ChatHistoryItem } from "core/index.js";
import { resetPromptProgressSupport } from "core/llm/localServers.js";
import {
  newOutputMeter,
  noteOutput,
  readingStatus,
  type OutputReading,
} from "core/llm/outputRate.js";
import { render } from "ink-testing-library";
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  ActionStatus,
  OUTPUT_TICK_MS,
  spinnerMessage,
} from "../ui/components/ActionStatus.js";

import {
  OUTPUT_READING_INTERVAL_MS,
  outputMeterSinkFor,
} from "./outputMeter.js";
import { streamChatResponse } from "./streamChatResponse.js";

/*
 * The live output rate on the CLI's status row (plans/io-monitor.md 4.5):
 * the same number, unit and wording as the IDE's activity line, from
 * core/llm/outputRate.ts. The stream hands a reading to the row at most once
 * a second; the row's own clock lets the rate fall, go, and turn into "no
 * data for N s" when nothing arrives.
 */

vi.mock("./handleToolCalls.js", async () => {
  const actual = await vi.importActual<object>("./handleToolCalls.js");
  return {
    ...actual,
    getRequestTools: vi.fn(async () => []),
    handleToolCalls: vi.fn(async () => false),
  };
});

vi.mock("../session.js", async () => {
  const actual = await vi.importActual<object>("../session.js");
  return {
    ...actual,
    getSessionTaskPlan: () => undefined,
    getSessionLoop: () => undefined,
    trackSessionUsage: vi.fn(),
  };
});

vi.mock("../services/index.js", () => ({
  services: {
    systemMessage: {
      getSystemMessage: vi.fn(async () => "sys"),
      turnTail: vi.fn(() => undefined),
    },
    toolPermissions: {
      getState: vi.fn(() => ({ currentMode: "enabled" })),
      isHeadless: vi.fn(() => false),
    },
    chatHistory: {
      isReady: vi.fn(() => false),
      getHistory: vi.fn(() => []),
    },
  },
}));

vi.mock("../util/logger.js", () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

const cloudModel = {
  provider: "openai",
  name: "gpt",
  model: "gpt-4.1",
  apiKey: "k",
  defaultCompletionOptions: { contextLength: 100_000, maxTokens: 100 },
} as ModelConfig;

const history: ChatHistoryItem[] = [
  { message: { role: "user", content: "write" }, contextItems: [] },
];

const chunk = (delta: object, usage?: object) => ({
  id: "c",
  object: "chat.completion.chunk",
  choices: [{ index: 0, delta, finish_reason: "stop" }],
  ...(usage && { usage }),
});

function llmApiStreaming(steps: { at: number; chunk: unknown }[]) {
  return {
    chatCompletionStream: vi.fn().mockImplementation(async () => ({
      [Symbol.asyncIterator]: async function* () {
        for (const step of steps) {
          vi.setSystemTime(step.at);
          yield step.chunk;
        }
      },
    })),
  } as unknown as BaseLlmApi;
}

/** A reply of 40 characters every 100 ms from `from` to `to` */
const steady = (from: number, to: number) => {
  const steps = [];
  for (let at = from; at <= to; at += 100) {
    steps.push({ at, chunk: chunk({ content: "x".repeat(40) }) });
  }
  return steps;
};

beforeEach(() => {
  resetPromptProgressSupport();
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response("{}", { status: 404 })),
  );
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("the stream's output readings", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"], now: 0 });
  });

  it("hands over a reading at most once a second, and clears it when the reply ends", async () => {
    const onOutputReading = vi.fn();
    await streamChatResponse(
      history,
      cloudModel,
      llmApiStreaming(steady(1_000, 5_000)),
      new AbortController(),
      { onOutputReading, onContent: vi.fn() },
    );
    const readings = onOutputReading.mock.calls.map((c) => c[0]) as (
      OutputReading | undefined
    )[];
    // 41 chunks in 4 s: the first at once, then one a second
    expect(readings.at(-1)).toBeUndefined();
    const given = readings.slice(0, -1) as OutputReading[];
    expect(given.map((r) => r.at)).toEqual([1_000, 2_000, 3_000, 4_000, 5_000]);
    for (let i = 1; i < given.length; i++) {
      expect(given[i].at - given[i - 1].at).toBeGreaterThanOrEqual(
        OUTPUT_READING_INTERVAL_MS,
      );
    }
    // Counts and times only: no text of the reply
    expect(JSON.stringify(given)).not.toContain("xxx");
    expect(given.at(-1)!.meter.chars).toBe(41 * 40);
  });

  it("counts reasoning and tool-call arguments as output, and the provider's running count", () => {
    let now = 1_000;
    const onOutputReading = vi.fn();
    const sink = outputMeterSinkFor({ onOutputReading }, () => now)!;
    sink.chunk(chunk({ reasoning_content: "abcd" }) as any);
    now = 2_000;
    sink.chunk(
      chunk({
        tool_calls: [
          { index: 0, id: "t", function: { name: "Read", arguments: "" } },
        ],
      }) as any,
    );
    now = 3_100;
    sink.chunk(
      chunk(
        { tool_calls: [{ index: 0, function: { arguments: '{"a":1}' } }] },
        { prompt_tokens: 10, completion_tokens: 7 },
      ) as any,
    );
    const given = onOutputReading.mock.calls.map(
      (c) => c[0],
    ) as OutputReading[];
    expect(given.at(-1)!.meter.chars).toBe(4 + 7);
    expect(given.at(-1)!.meter.counts).toEqual([{ at: 3_100, tokens: 7 }]);
    // A reading is a copy: the next chunk does not change one already given
    const before = given[0].meter.chars;
    sink.chunk(chunk({ content: "more" }) as any);
    expect(given[0].meter.chars).toBe(before);
  });

  it("gives no reading for a reply without output, and none to nobody", () => {
    const onOutputReading = vi.fn();
    const sink = outputMeterSinkFor({ onOutputReading }, () => 500)!;
    sink.chunk(chunk({}) as any);
    sink.chunk(chunk({ content: "" }) as any);
    sink.end();
    expect(onOutputReading).not.toHaveBeenCalled();
    // Nobody shows it (headless, `cn serve`): nothing is counted
    expect(outputMeterSinkFor({})).toBeUndefined();
    expect(outputMeterSinkFor(undefined)).toBeUndefined();
  });

  it("counts a chunk without output as data, so no silence is said over it", () => {
    let now = 1_000;
    const onOutputReading = vi.fn();
    const sink = outputMeterSinkFor({ onOutputReading }, () => now)!;
    sink.chunk(chunk({ content: "x".repeat(400) }) as any);
    for (now = 2_000; now <= 20_000; now += 1_000) {
      sink.chunk(chunk({}) as any);
    }
    const latest = onOutputReading.mock.calls.at(-1)![0] as OutputReading;
    expect(latest.at).toBe(20_000);
    expect(latest.meter.chars).toBe(400);
    expect(readingStatus(latest, 20_500).noData).toBeUndefined();
    expect(readingStatus(latest, 36_000).noData).toBe("no data for 16 s");
  });

  it("clears the reading once, at the end", () => {
    let now = 1_000;
    const onOutputReading = vi.fn();
    const sink = outputMeterSinkFor({ onOutputReading }, () => now)!;
    sink.chunk(chunk({ content: "hello" }) as any);
    now = 1_200;
    sink.end();
    sink.end();
    expect(onOutputReading.mock.calls.map((c) => c[0]?.at)).toEqual([
      1_000,
      undefined,
    ]);
  });
});

describe("the status row's rate and silence", () => {
  const T0 = 1_000_000;

  /** A reading taken at T0 + `to` of 400 characters a second since T0 */
  function reading(to: number, counted = false): OutputReading {
    const meter = newOutputMeter();
    for (let t = 0; t <= to; t += 100) {
      noteOutput(meter, T0 + t, 40, counted ? 1 + t / 20 : undefined);
    }
    return { meter, at: T0 + to };
  }

  function row(output: OutputReading | undefined) {
    return (
      <ActionStatus
        visible={true}
        startTime={T0}
        message={spinnerMessage(false, undefined)}
        output={output}
      />
    );
  }

  beforeEach(() => {
    vi.useFakeTimers({ now: T0 + 4_000 });
  });

  const advance = async (ms: number) => {
    await vi.advanceTimersByTimeAsync(ms);
  };

  it("shows the rate as an estimate, in the IDE's words", () => {
    const { lastFrame, unmount } = render(row(reading(4_000)));
    expect(lastFrame()).toMatch(/about 1\d\d tok\/s/);
    expect(lastFrame()).toContain("esc to interrupt");
    unmount();
  });

  it("keeps the timer and the hint where they are as the rate comes and goes", () => {
    const column = (output: OutputReading | undefined) => {
      const line = render(row(output)).lastFrame()!.split("\n")[0];
      return [line.indexOf("("), line.indexOf("esc to interrupt")];
    };
    const without = column(undefined);
    expect(without[0]).toBeGreaterThanOrEqual(0);
    expect(column(reading(400))).toEqual(without);
    expect(column(reading(100_000))).toEqual(without);
  });

  it("shows a counted rate without about", () => {
    const { lastFrame, unmount } = render(row(reading(4_000, true)));
    expect(lastFrame()).toContain("50 tok/s");
    expect(lastFrame()).not.toContain("about");
    unmount();
  });

  it("shows nothing without a reading, and no rate in the first second", () => {
    const none = render(row(undefined));
    expect(none.lastFrame()).not.toContain("tok/s");
    none.unmount();
    vi.setSystemTime(T0 + 800);
    const early = render(row(reading(800)));
    expect(early.lastFrame()).not.toContain("tok/s");
    early.unmount();
  });

  it("lets the rate fall and go when no reading follows, then says no data, never the last rate", async () => {
    const { lastFrame, unmount } = render(row(reading(4_000)));
    const rate = () =>
      Number(/about ([\d.]+) tok\/s/.exec(lastFrame() ?? "")?.[1]);
    const live = rate();
    expect(live).toBeGreaterThan(90);
    await advance(2_000);
    expect(rate()).toBeLessThan(live);
    await advance(2_000);
    // Four seconds of nothing: no rate, and not yet a stall
    expect(lastFrame()).not.toContain("tok/s");
    expect(lastFrame()).not.toContain("no data");
    await advance(11_000);
    expect(lastFrame()).toContain("no data for 15 s");
    expect(lastFrame()).not.toContain("tok/s");
    await advance(5_000);
    expect(lastFrame()).toContain("no data for 20 s");
    unmount();
  });

  it("returns to a rate when a new reading arrives after a silence", async () => {
    const { lastFrame, rerender, unmount } = render(row(reading(4_000)));
    await advance(20_000);
    expect(lastFrame()).toContain("no data for 20 s");
    const meter = reading(4_000).meter;
    for (let t = 24_000; t <= 26_000; t += 100) noteOutput(meter, T0 + t, 40);
    vi.setSystemTime(T0 + 26_000);
    rerender(row({ meter, at: T0 + 26_000 }));
    await advance(OUTPUT_TICK_MS);
    expect(lastFrame()).not.toContain("no data");
    expect(lastFrame()).toMatch(/about \d+ tok\/s/);
    unmount();
  });
});
