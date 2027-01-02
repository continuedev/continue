import { describe, expect, test, vi } from "vitest";

import Ollama from "./Ollama.js";

function createOllama(
  show: () => Promise<{ status: number; json: () => Promise<unknown> }>,
) {
  const ollama = new Ollama({ model: "codellama" });
  (ollama as any).fetch = async (url: URL) => {
    if (url.pathname === "/api/show") {
      return show();
    }
    return { status: 200, ok: true, json: async () => ({}) };
  };
  return ollama;
}

describe("Ollama /api/show before FIM", () => {
  test("prepareForCompletion learns FIM from the template", async () => {
    const ollama = createOllama(async () => ({
      status: 200,
      json: async () => ({ template: "{{ .Prompt }}{{ .Suffix }}" }),
    }));
    expect(ollama.supportsFim()).toBe(false);
    await ollama.prepareForCompletion(new AbortController().signal);
    expect(ollama.supportsFim()).toBe(true);
  });

  test("retries after a failed show", async () => {
    let calls = 0;
    const ollama = createOllama(async () => {
      calls += 1;
      if (calls === 1) {
        return { status: 500, json: async () => ({}) };
      }
      return {
        status: 200,
        json: async () => ({ template: "{{ .Prompt }}{{ .Suffix }}" }),
      };
    });
    await ollama.prepareForCompletion(new AbortController().signal);
    expect(ollama.supportsFim()).toBe(false);
    await ollama.prepareForCompletion(new AbortController().signal);
    expect(ollama.supportsFim()).toBe(true);
    expect(calls).toBe(2);
  });

  test("a waiter abort does not hang, and a later call can still finish show", async () => {
    let release: (() => void) | undefined;
    const started = new Promise<void>((resolve) => {
      release = resolve;
    });
    let finish:
      | ((value: { status: number; json: () => Promise<unknown> }) => void)
      | undefined;
    const ollama = createOllama(
      () =>
        new Promise((resolve) => {
          finish = resolve;
          release?.();
        }),
    );
    const abort = new AbortController();
    const waiting = ollama.prepareForCompletion(abort.signal);
    await started;
    abort.abort();
    await expect(
      Promise.race([
        waiting,
        new Promise((_, reject) =>
          setTimeout(() => reject(new Error("prepare hung after abort")), 500),
        ),
      ]),
    ).resolves.toBeUndefined();
    finish?.({
      status: 200,
      json: async () => ({ template: "{{ .Prompt }}{{ .Suffix }}" }),
    });
    await ollama.prepareForCompletion(new AbortController().signal);
    expect(ollama.supportsFim()).toBe(true);
  });
});
