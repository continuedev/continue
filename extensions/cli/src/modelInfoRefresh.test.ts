import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { MODELS_DEV_TRIMMED } from "core/llm/communityCatalogFixtures.js";
import { createCommunityRefresher } from "core/llm/communityCatalogStore.js";
import {
  createOpenRouterRefresher,
  STARTUP_DELAY_MS,
} from "core/llm/modelCatalogRefresh.js";
import { readModelCatalogSettings } from "core/llm/modelCatalogStore.js";
import { setCommunityCatalog } from "core/llm/utils/communityPricing.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  modelUnpriced,
  startModelInfoRefresh,
  stopModelInfoRefresh,
} from "./modelInfoRefresh.js";

vi.mock("@continuedev/fetch", () => ({
  fetchwithRequestOptions: (...args: unknown[]) =>
    (globalThis as any).fetch(...args),
}));

const HOUR = 60 * 60 * 1000;

describe("startModelInfoRefresh", () => {
  afterEach(() => stopModelInfoRefresh());

  it("does not start under a test runner", () => {
    const create = vi.fn();
    expect(
      startModelInfoRefresh(create as never, { VITEST: "true" }),
    ).toBeUndefined();
    expect(create).not.toHaveBeenCalled();
  });

  it("starts once per process, with a short start-up delay and without blocking", () => {
    const start = vi.fn();
    const create = vi.fn(() => ({ start, stop: vi.fn() }));
    const r = startModelInfoRefresh(create as never, {});
    expect(r).toBeDefined();
    expect(start).toHaveBeenCalledWith({ delayMs: 1000, jitterMs: 2000 });
    startModelInfoRefresh(create as never, {});
    expect(create).toHaveBeenCalledTimes(1);
  });
});

describe("terminal agent: openrouter.ai only while an OpenRouter model is configured", () => {
  let dir: string;
  let urls: string[];
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "cli-openrouter-wanted-"));
    urls = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        urls.push(String(url));
        return new Response(
          JSON.stringify({
            data: [
              {
                id: "a/b",
                name: "B",
                pricing: { prompt: "0.000001", completion: "0.000002" },
              },
            ],
          }),
        );
      }),
    );
    vi.useFakeTimers({ now: Date.parse("2026-11-13T12:00:00Z") });
  });
  afterEach(() => {
    stopModelInfoRefresh();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  /** The run as `chat` starts it, with the cache file and setting in `dir`. */
  const run = async (
    providers: () => string[] | undefined,
    forMs = STARTUP_DELAY_MS + 48 * HOUR,
  ) => {
    const create = ((opts: Parameters<typeof createOpenRouterRefresher>[0]) =>
      createOpenRouterRefresher({
        ...opts,
        requestOptions: undefined,
        file: path.join(dir, "openrouter.json"),
        settings: () => ({ policy: "automatic", refreshHours: 24 }),
      })) as typeof createOpenRouterRefresher;
    startModelInfoRefresh(create, {}, { configuredProviders: providers });
    await vi.advanceTimersByTimeAsync(forMs);
    stopModelInfoRefresh();
    return urls;
  };

  it("Bedrock models only: never contacts openrouter.ai, in two days of running", async () => {
    expect(await run(() => ["bedrock", "bedrock"])).toEqual([]);
  });

  it("Bedrock models and a local OpenAI-compatible one: never contacts it either", async () => {
    expect(await run(() => ["bedrock", "openai"])).toEqual([]);
  });

  it("an OpenRouter model among the configured ones: downloads the list", async () => {
    const got = await run(() => ["bedrock", "OpenRouter"]);
    expect(got.length).toBeGreaterThanOrEqual(1);
    expect(got.every((u) => new URL(u).host === "openrouter.ai")).toBe(true);
  });

  it("waits for the configuration to load before deciding, then checks at once", async () => {
    // The first check fires 1 to 3 seconds after start-up; here the
    // configuration takes 10 seconds to load
    let providers: string[] | undefined;
    setTimeout(() => (providers = ["openrouter"]), 10_000);
    const got = await run(() => providers, 15_000);
    expect(got).toEqual(["https://openrouter.ai/api/v1/models"]);
  });

  it("a configuration that never loads: no request", async () => {
    expect(await run(() => undefined)).toEqual([]);
  });
});

describe("modelUnpriced: when models.dev could not price the model, it is not asked", () => {
  it("is false for a local server and for a provider models.dev does not map", () => {
    const local = {
      provider: "openai",
      model: "qwen4-coder",
      apiBase: "http://127.0.0.1:8080/v1/",
    };
    expect(modelUnpriced({ provider: "openai", model: "qwen4-coder" })).toBe(
      true,
    );
    expect(modelUnpriced(local)).toBe(false);
    expect(modelUnpriced({ provider: "lmstudio", model: "qwen4-coder" })).toBe(
      false,
    );
  });

  it("is false for the Bedrock model whose missing price sent a run to models.dev", () => {
    expect(
      modelUnpriced({
        provider: "bedrock",
        model: "mistral.ministral-3-8b-instruct",
      }),
    ).toBe(false);
  });
});

describe("terminal agent parity: the shared setting", () => {
  let dir: string;
  let urls: string[];
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "cli-model-info-"));
    urls = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        urls.push(String(url));
        return new Response(
          JSON.stringify({
            data: [
              {
                id: "a/b",
                name: "B",
                pricing: { prompt: "0.000001", completion: "0.000002" },
              },
            ],
          }),
        );
      }),
    );
    vi.useFakeTimers({ now: Date.parse("2026-11-13T12:00:00Z") });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const run = async (configYaml: string, env: NodeJS.ProcessEnv = {}) => {
    const config = path.join(dir, "config.yaml");
    fs.writeFileSync(config, configYaml);
    const r = createOpenRouterRefresher({
      file: path.join(dir, "openrouter.json"),
      settings: () =>
        readModelCatalogSettings(config, path.join(dir, "none.json"), env),
    });
    r.start({ delayMs: 1000, jitterMs: 2000 });
    await vi.advanceTimersByTimeAsync(STARTUP_DELAY_MS + 48 * HOUR);
    r.stop();
    return urls.length;
  };

  it("automatic (default, no line in config.yaml): fetches a missing list", async () => {
    expect(await run("name: x\nversion: 1\n")).toBeGreaterThanOrEqual(1);
    expect(urls.every((u) => new URL(u).host === "openrouter.ai")).toBe(true);
  });

  it("modelCatalog: manual never fetches automatically", async () => {
    expect(await run("name: x\nversion: 1\nmodelCatalog: manual\n")).toBe(0);
  });

  it("modelCatalog: off never fetches", async () => {
    expect(await run("name: x\nversion: 1\nmodelCatalog: off\n")).toBe(0);
  });

  it("CONTINUOUS_MODEL_INFO_UPDATES=off overrides config.yaml", async () => {
    expect(
      await run("name: x\nversion: 1\nmodelCatalog: automatic\n", {
        CONTINUOUS_MODEL_INFO_UPDATES: "off",
      }),
    ).toBe(0);
  });
});

describe("terminal agent: the community catalogue follows the same setting", () => {
  let dir: string;
  let urls: string[];
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "cli-community-"));
    urls = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        urls.push(String(url));
        return new Response(JSON.stringify(MODELS_DEV_TRIMMED));
      }),
    );
    vi.useFakeTimers({ now: Date.parse("2026-11-13T12:00:00Z") });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    setCommunityCatalog(undefined);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const run = async (
    configYaml: string,
    model: { provider: string; model: string },
  ) => {
    const config = path.join(dir, "config.yaml");
    fs.writeFileSync(config, configYaml);
    const r = createCommunityRefresher({
      unpriced: () => modelUnpriced(model),
      file: path.join(dir, "models-dev.json"),
      settings: () =>
        readModelCatalogSettings(config, path.join(dir, "none.json"), {}),
    });
    r.start({ delayMs: 1000, jitterMs: 2000 });
    await vi.advanceTimersByTimeAsync(STARTUP_DELAY_MS + 48 * HOUR);
    r.stop();
    return urls.length;
  };
  const unpriced = { provider: "mistral", model: "mistral-large-latest" };
  const priced = { provider: "anthropic", model: "claude-sonnet-4-5" };

  it("automatic and an unpriced model: fetches models.dev only", async () => {
    expect(await run("name: x\nversion: 1\n", unpriced)).toBeGreaterThanOrEqual(
      1,
    );
    expect(urls.every((u) => u === "https://models.dev/api.json")).toBe(true);
  });

  it("automatic and a priced model: never fetches", async () => {
    expect(await run("name: x\nversion: 1\n", priced)).toBe(0);
  });

  it("manual and off: never fetch in the background", async () => {
    expect(
      await run("name: x\nversion: 1\nmodelCatalog: manual\n", unpriced),
    ).toBe(0);
    expect(
      await run("name: x\nversion: 1\nmodelCatalog: off\n", unpriced),
    ).toBe(0);
  });

  it("starts the community check only when the run's model is known", () => {
    stopModelInfoRefresh();
    const start = vi.fn();
    const create = vi.fn(() => ({ start, stop: vi.fn() }));
    const createCommunity = vi.fn(() => ({ start, stop: vi.fn() }));
    startModelInfoRefresh(
      create as never,
      {},
      {
        createCommunity: createCommunity as never,
      },
    );
    expect(createCommunity).not.toHaveBeenCalled();
    stopModelInfoRefresh();
    startModelInfoRefresh(
      create as never,
      {},
      {
        createCommunity: createCommunity as never,
        currentModel: () => unpriced,
      },
    );
    expect(createCommunity).toHaveBeenCalledTimes(1);
    stopModelInfoRefresh();
  });
});
