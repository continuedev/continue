import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ChatMessage } from "../index.js";
import llamaCpp from "./__fixtures__/llamacpp/stream-drafts.json";
import { ioMonitor } from "./ioRecord";
import OpenAI from "./llms/OpenAI";
import { resetPromptProgressSupport } from "./localServers";
import { reportRetry } from "./retryNotice";

const T0 = Date.UTC(2026, 11, 20, 12, 0, 0);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(T0);
  resetPromptProgressSupport();
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response("{}", { status: 404 })),
  );
  ioMonitor.reset();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  ioMonitor.reset();
});

type Step = { at: number; chunk?: unknown; fail?: Error; retry?: boolean };

/** An OpenAI-compatible server whose stream is `steps`, each at its time. */
function server(steps: Step[]) {
  const llm = new OpenAI({
    model: "qwen",
    title: "Qwen local",
    apiBase: "http://127.0.0.1:8083/v1/",
    apiKey: "k",
  });
  (llm as any).openaiAdapter = {
    chatCompletionStream: async function* () {
      for (const s of steps) {
        vi.setSystemTime(T0 + s.at);
        if (s.retry) {
          reportRetry({
            attempt: 2,
            of: 3,
            waitMs: 10,
            reason: "rate limited",
          });
          // The notice is handed over while the provider waits
          await new Promise((resolve) => setTimeout(resolve, 5));
          continue;
        }
        if (s.fail) throw s.fail;
        yield s.chunk;
      }
    },
  };
  (llm as any).logger = { createInteractionLog: () => ({ logItem: () => {} }) };
  return llm;
}

async function collect(llm: OpenAI, stopAfter = Infinity) {
  const out: ChatMessage[] = [];
  for await (const m of llm.streamChat(
    [{ role: "user", content: "x" }],
    new AbortController().signal,
  )) {
    out.push(m);
    if (out.length >= stopAfter) break;
  }
  return out;
}

const [reasoning, text, last] = llamaCpp.chunks;

describe("a model request counts into the I/O record", () => {
  it("records a finished request: tokens, first token, the rates and their sources", async () => {
    await collect(
      server([
        { at: 1000, chunk: reasoning },
        { at: 2000, chunk: text },
        { at: 6000, chunk: last },
      ]),
    );
    const [m] = ioMonitor.snapshot().models;
    expect(m).toMatchObject({
      kind: "model",
      provider: "openai",
      model: "qwen",
      title: "Qwen local",
      requests: 1,
      failures: 0,
      cancelled: 0,
      retries: 0,
    });
    expect(m.promptTokens).toBeGreaterThan(0);
    expect(m.outputTokens).toBeGreaterThan(0);
    expect(m.firstToken).toMatchObject({ count: 1, lastMs: 1000 });
    // llama.cpp's own clock for both rates
    expect(m.outputRate).toMatchObject({ last: 80, lastSource: "server" });
    expect(m.promptRate).toMatchObject({ last: 2500, lastSource: "server" });
    expect(m.last).toMatchObject({ outcome: "success", cachedTokens: 10_000 });
  });

  it("records a failed request as a failure, with what had arrived", async () => {
    await expect(
      collect(
        server([
          { at: 1000, chunk: text },
          { at: 1500, fail: new Error("upstream exploded") },
        ]),
      ),
    ).rejects.toThrow();
    const [m] = ioMonitor.snapshot().models;
    expect(m).toMatchObject({ requests: 1, failures: 1, cancelled: 0 });
    expect(m.firstToken?.lastMs).toBe(1000);
    // Not the error's text, nor anything else that is not a number or a name
    expect(JSON.stringify(m)).not.toContain("exploded");
  });

  it("records a stopped request as cancelled, not as a failure", async () => {
    await collect(
      server([
        { at: 1000, chunk: reasoning },
        { at: 2000, chunk: text },
        { at: 6000, chunk: last },
      ]),
      1,
    );
    expect(ioMonitor.snapshot().models[0]).toMatchObject({
      requests: 1,
      failures: 0,
      cancelled: 1,
    });
  });

  it("counts the tries after a failed one", async () => {
    vi.useRealTimers();
    await collect(
      server([
        { at: 0, retry: true },
        { at: 1000, chunk: text },
        { at: 6000, chunk: last },
      ]),
    );
    expect(ioMonitor.snapshot().models[0]).toMatchObject({
      requests: 1,
      retries: 1,
    });
  });

  it("adds up the requests of one model", async () => {
    for (let i = 0; i < 3; i++) {
      await collect(
        server([
          { at: 1000, chunk: text },
          { at: 6000, chunk: last },
        ]),
      );
    }
    const { models } = ioMonitor.snapshot();
    expect(models).toHaveLength(1);
    expect(models[0].requests).toBe(3);
    expect(models[0].outputRate?.count).toBe(3);
  });
});

describe("autocomplete, edit and one-shot calls count into the record too", () => {
  /** `llm` answering the text-completion and FIM calls with `texts` */
  function completions(texts: { at: number; text: string }[]) {
    const llm = server([]);
    (llm as any).openaiAdapter = {
      fimStream: async function* () {
        for (const t of texts) {
          vi.setSystemTime(T0 + t.at);
          yield { choices: [{ index: 0, delta: { content: t.text } }] };
        }
      },
      completionStream: async function* () {
        for (const t of texts) {
          vi.setSystemTime(T0 + t.at);
          yield { choices: [{ index: 0, text: t.text }] };
        }
      },
      completionNonStream: async () => {
        vi.setSystemTime(T0 + 2_000);
        return { choices: [{ index: 0, text: "done" }] };
      },
    };
    (llm as any).shouldUseOpenAIAdapter = () => true;
    return llm;
  }
  const signal = () => new AbortController().signal;
  const pieces = [
    { at: 400, text: "x".repeat(200) },
    { at: 1_400, text: "x".repeat(200) },
  ];

  for (const method of ["streamFim", "streamComplete"] as const) {
    const run = (llm: OpenAI) =>
      method === "streamFim"
        ? llm.streamFim("a", "b", signal())
        : llm.streamComplete("a", signal());

    it(`records ${method}: the time to the first token and an estimated output`, async () => {
      for await (const _ of run(completions(pieces)));
      const [m] = ioMonitor.snapshot().models;
      expect(m).toMatchObject({
        requests: 1,
        failures: 0,
        cancelled: 0,
        outputTokens: 100,
        outputTokensEstimated: true,
      });
      expect(m.firstToken?.lastMs).toBe(400);
      expect(JSON.stringify(m)).not.toContain("xxx");
    });

    it(`records a dropped ${method} as cancelled`, async () => {
      for await (const _ of run(completions(pieces))) break;
      expect(ioMonitor.snapshot().models[0]).toMatchObject({
        requests: 1,
        failures: 0,
        cancelled: 1,
      });
    });
  }

  it("records a one-shot completion, with no first token to report", async () => {
    await completions([]).complete("a", signal());
    const [m] = ioMonitor.snapshot().models;
    expect(m).toMatchObject({ requests: 1, failures: 0 });
    // The whole reply arrives at once: its time is not a time to first token
    expect(m.firstToken).toBeUndefined();
  });
});
