import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import {
  acquireLocalRequestSlot,
  resetLocalRequestGates,
} from "../llm/localRequestGate";
import MockLLM from "../llm/llms/Mock";
import { testConfigHandler, testIde } from "../test/fixtures";
import { localPathToUri } from "../util/pathToUri";
import { CompletionProvider } from "./CompletionProvider";
import { AutocompleteInput } from "./util/types";

let dir = "";

function inputAt(file: string, completionId: string): AutocompleteInput {
  return {
    isUntitledFile: false,
    completionId,
    filepath: localPathToUri(file),
    pos: { line: 1, character: 2 },
    recentlyEditedRanges: [],
    recentlyVisitedRanges: [],
  };
}

describe("Tab speed: selection, cancel, and local chat gate", () => {
  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "tab-speed-"));
  });
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));
  afterEach(() => {
    resetLocalRequestGates();
    vi.restoreAllMocks();
  });

  it("uses the dedicated autocomplete model when Tab is pointed at the chat model", async () => {
    const llama = new MockLLM({
      title: "Llama 3.1 8B",
      model: "llama3.1:8b",
    });
    llama.completion = "from-llama";
    const qwen = new MockLLM({
      title: "Qwen2.5-Coder 1.5B",
      model: "qwen2.5-coder:1.5b-base",
      autocompleteOptions: { debounceDelay: 250, modelTimeout: 60_000 },
    });
    qwen.completion = "from-qwen";

    vi.spyOn(testConfigHandler, "loadConfig").mockResolvedValue({
      config: {
        modelsByRole: {
          autocomplete: [qwen, llama],
          chat: [llama],
        },
        selectedModelByRole: { autocomplete: llama, chat: llama },
        tabAutocompleteOptions: { debounceDelay: 0, useCache: false },
      },
    } as any);

    const file = path.join(dir, "pick.ts");
    fs.writeFileSync(file, "function add(a: number, b: number) {\n  \n}\n");
    const provider = new CompletionProvider(
      testConfigHandler,
      testIde,
      async () => llama,
      () => {},
      async () => [],
    );

    const llamaStream = vi.spyOn(llama, "streamComplete");
    const qwenStream = vi.spyOn(qwen, "streamComplete");
    const result = await provider.provideInlineCompletionItems(
      inputAt(file, "pick-1"),
      undefined,
      true,
    );

    expect(result?.completion).toBe("from-qwen");
    expect(qwenStream).toHaveBeenCalled();
    expect(llamaStream).not.toHaveBeenCalled();
  });

  it("does not start a model request after the keystroke is cancelled", async () => {
    const llm = new MockLLM({
      model: "mock",
      autocompleteOptions: { modelTimeout: 60_000 },
    });
    llm.completion = "return a + b;";
    const streamComplete = vi.spyOn(llm, "streamComplete");

    const file = path.join(dir, "cancel.ts");
    fs.writeFileSync(file, "function add(a: number, b: number) {\n  \n}\n");
    const provider = new CompletionProvider(
      testConfigHandler,
      testIde,
      async () => llm,
      () => {},
      async () => [],
    );

    const abort = new AbortController();
    abort.abort();
    const result = await provider.provideInlineCompletionItems(
      inputAt(file, "cancel-1"),
      abort.signal,
      true,
    );

    expect(result).toBeUndefined();
    expect(streamComplete).not.toHaveBeenCalled();
  });

  it("aborts an in-flight completion when a later keystroke cannot reuse it", async () => {
    const llm = new MockLLM({
      model: "mock",
      autocompleteOptions: { modelTimeout: 60_000, useCache: false },
    });

    let firstSignal: AbortSignal | undefined;
    vi.spyOn(llm, "streamComplete").mockImplementation(
      async function* (_prompt, signal) {
        firstSignal ??= signal;
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(resolve, 5_000);
          signal.addEventListener("abort", () => {
            clearTimeout(timer);
            reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
          });
        });
        yield "slow";
        return {
          modelTitle: llm.title ?? "mock",
          modelProvider: "mock",
          prompt: _prompt,
          completion: "slow",
          completionOptions: { model: "mock" },
        };
      },
    );

    const file1 = path.join(dir, "stale-a.ts");
    const file2 = path.join(dir, "stale-b.ts");
    fs.writeFileSync(file1, "function add(a: number, b: number) {\n  \n}\n");
    fs.writeFileSync(file2, "function mul(a: number, b: number) {\n  \n}\n");

    const provider = new CompletionProvider(
      testConfigHandler,
      testIde,
      async () => llm,
      () => {},
      async () => [],
    );

    const first = provider.provideInlineCompletionItems(
      inputAt(file1, "stale-1"),
      undefined,
      true,
    );

    await vi.waitFor(() => {
      expect(firstSignal).toBeDefined();
    });

    const second = provider.provideInlineCompletionItems(
      inputAt(file2, "stale-2"),
      undefined,
      true,
    );

    await vi.waitFor(() => {
      expect(firstSignal?.aborted).toBe(true);
    });

    provider.cancel();
    await Promise.allSettled([first, second]);
  });

  it("returns when the keystroke is cancelled before the first token", async () => {
    const llm = new MockLLM({
      model: "mock",
      autocompleteOptions: { modelTimeout: 60_000, useCache: false },
    });
    vi.spyOn(llm, "streamComplete").mockImplementation(async function* () {
      await new Promise(() => {});
      yield "never";
      return {
        modelTitle: llm.title ?? "mock",
        modelProvider: "mock",
        prompt: "",
        completion: "never",
        completionOptions: { model: "mock" },
      };
    });

    const file = path.join(dir, "hang.ts");
    fs.writeFileSync(file, "function add(a: number, b: number) {\n  \n}\n");
    const provider = new CompletionProvider(
      testConfigHandler,
      testIde,
      async () => llm,
      () => {},
      async () => [],
    );

    const abort = new AbortController();
    const pending = provider.provideInlineCompletionItems(
      inputAt(file, "hang-1"),
      abort.signal,
      true,
    );
    await vi.waitFor(() => {
      expect(llm.streamComplete).toHaveBeenCalled();
    });
    abort.abort();
    await expect(
      Promise.race([
        pending,
        new Promise((_, reject) =>
          setTimeout(
            () => reject(new Error("completion hung after abort")),
            1_000,
          ),
        ),
      ]),
    ).resolves.toBeUndefined();
  });

  it("hits the cache on a second identical prefix and caps Tab maxTokens", async () => {
    const llm = new MockLLM({
      model: "mock",
      autocompleteOptions: { modelTimeout: 60_000, useCache: true },
    });
    llm.completion = "return a + b;";
    const streamComplete = vi.spyOn(llm, "streamComplete");

    const file = path.join(dir, "cache-hit.ts");
    fs.writeFileSync(file, "function add(a: number, b: number) {\n  \n}\n");
    const provider = new CompletionProvider(
      testConfigHandler,
      testIde,
      async () => llm,
      () => {},
      async () => [],
    );

    const first = await provider.provideInlineCompletionItems(
      inputAt(file, "cache-1"),
      undefined,
      true,
    );
    const second = await provider.provideInlineCompletionItems(
      inputAt(file, "cache-2"),
      undefined,
      true,
    );

    expect(first?.completion).toBe("return a + b;");
    expect(second?.cacheHit).toBe(true);
    expect(streamComplete).toHaveBeenCalledTimes(1);
    expect(streamComplete.mock.calls[0][2]?.maxTokens).toBeLessThanOrEqual(256);
  });

  it("does not wait for a chat-sized local request slot", async () => {
    const llm = new MockLLM({
      model: "mock",
      apiBase: "http://127.0.0.1:11434/",
      autocompleteOptions: { modelTimeout: 60_000 },
    });
    llm.completion = "return a + b;";

    const release = await acquireLocalRequestSlot("http://127.0.0.1:11434/");
    try {
      const file = path.join(dir, "gate.ts");
      fs.writeFileSync(file, "function add(a: number, b: number) {\n  \n}\n");
      const provider = new CompletionProvider(
        testConfigHandler,
        testIde,
        async () => llm,
        () => {},
        async () => [],
      );

      const started = Date.now();
      const result = await provider.provideInlineCompletionItems(
        inputAt(file, "gate-1"),
        undefined,
        true,
      );
      expect(Date.now() - started).toBeLessThan(2_000);
      expect(result?.completion).toBe("return a + b;");
    } finally {
      release();
    }
  });
});
