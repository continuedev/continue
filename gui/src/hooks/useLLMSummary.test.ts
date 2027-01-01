import { renderHook } from "@testing-library/react";
import type { RequestTiming, Usage } from "core";
import { describe, expect, it } from "vitest";
import useLLMSummary, { firstOutputItem } from "./useLLMSummary";
import type { LLMInteraction, LLMResult } from "./useLLMLog";

const T0 = 1_000_000;

const message = (timestamp: number, m: any): LLMResult =>
  ({
    kind: "message",
    interactionId: "i",
    timestamp,
    message: m,
  }) as LLMResult;

// A llama.cpp-style local server: progress for 86 s, then the reply
const results: LLMResult[][] = [
  [
    message(T0 + 1_000, {
      role: "assistant",
      content: "",
      promptProgress: { total: 10, cache: 0, processed: 1, timeMs: 1 },
    }),
    message(T0 + 50_000, {
      role: "assistant",
      content: "",
      promptProgress: { total: 10, cache: 0, processed: 9, timeMs: 1 },
    }),
    message(T0 + 86_000, { role: "assistant", content: "Hi" }),
    message(T0 + 96_000, { role: "assistant", content: " there" }),
  ],
];

function interaction(
  timing?: Partial<RequestTiming>,
  usage?: Usage,
): LLMInteraction {
  return {
    start: {
      kind: "startChat",
      interactionId: "i",
      timestamp: T0,
      messages: [],
      options: { model: "qwen" },
      provider: "openai",
    },
    results,
    end: {
      kind: "success",
      interactionId: "i",
      timestamp: T0 + 96_000,
      promptTokens: 10,
      generatedTokens: 500,
      thinkingTokens: 0,
      usage,
      ...(timing && { timing: timing as RequestTiming }),
    },
  } as unknown as LLMInteraction;
}

describe("console To First Token (J21)", () => {
  it("skips prompt progress when finding the first token", () => {
    expect(firstOutputItem(results)?.timestamp).toBe(T0 + 86_000);
  });

  it("without a timing record, counts from the first reply item", () => {
    const { result } = renderHook(() => useLLMSummary(interaction()));
    expect(result.current.toFirstToken).toBe(86_000);
    // 500 tokens over the 10 s after the first token
    expect(result.current.tokensPerSecond).toBe(50);
  });

  it("uses the request's timing record when the end carries one", () => {
    const { result } = renderHook(() =>
      useLLMSummary(
        interaction({
          firstTokenMs: { value: 85_900, source: "measured" },
          outputRate: { value: 74.5, source: "server" },
        }),
      ),
    );
    expect(result.current.toFirstToken).toBe(85_900);
    expect(result.current.tokensPerSecond).toBe(74.5);
  });
});

describe("the input side of a request", () => {
  it("gives prompt tokens, cached tokens, first token and the server's read rate", () => {
    const { result } = renderHook(() =>
      useLLMSummary(
        interaction(
          {
            firstTokenMs: { value: 900, source: "measured" },
            prefill: {
              read: 2_000,
              cached: 10_000,
              rate: 4_512,
              source: "server",
            },
          },
          {
            promptTokens: 12_000,
            completionTokens: 300,
            promptTokensDetails: { cachedTokens: 10_000 },
          },
        ),
      ),
    );
    expect(result.current.input).toEqual({
      promptTokens: "12,000",
      cachedTokens: "10,000",
      firstToken: "0.9 s",
      promptRate: "4,512 tok/s",
    });
  });

  it("says unspecified for what a hosted provider does not report", () => {
    const { result } = renderHook(() =>
      useLLMSummary(
        interaction(
          { firstTokenMs: { value: 1_800, source: "measured" } },
          { promptTokens: 500, completionTokens: 20 },
        ),
      ),
    );
    expect(result.current.input).toEqual({
      promptTokens: "500",
      cachedTokens: "unspecified",
      firstToken: "1.8 s",
      promptRate: "unspecified",
    });
  });

  it("has no input side before the request has ended", () => {
    const open = { ...interaction(), end: undefined } as LLMInteraction;
    const { result } = renderHook(() => useLLMSummary(open));
    expect(result.current.input).toBeUndefined();
  });
});

describe("the output rate and its source", () => {
  it("is the record's rate, worded by its source", () => {
    const rate = (r: RequestTiming["outputRate"]) =>
      renderHook(() => useLLMSummary(interaction({ outputRate: r }))).result
        .current.outputRate;
    expect(rate({ value: 74.5, source: "server" })).toBe("75 tok/s");
    expect(rate({ value: 61, source: "measured" })).toBe("61 tok/s");
    expect(rate({ value: 42, source: "estimate" })).toBe("about 42 tok/s");
  });

  it("is an estimate without a record: the tokens are this client's own count", () => {
    const { result } = renderHook(() => useLLMSummary(interaction()));
    expect(result.current.outputRate).toBe("about 50 tok/s");
  });
});
