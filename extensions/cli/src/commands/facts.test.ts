import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  recordCapacityFailure,
  resetCapacityCache,
} from "core/util/measuredCapacity.js";
import { describe, expect, it } from "vitest";

import { configuredModels, factsCommand, selectModels } from "./facts.js";

const config = {
  models: [
    { name: "Local Llama", provider: "ollama", model: "llama3.1" },
    {
      name: "Box",
      provider: "ollama",
      model: "qwen3-coder",
      apiBase: "http://box.lan:11434/v1",
    },
    { name: "no provider", model: "x" },
    "junk",
  ],
};

const tmpFile = () => join(mkdtempSync(join(tmpdir(), "facts-")), "m.json");

async function run(opts: Parameters<typeof factsCommand>[0]) {
  const lines: string[] = [];
  const code = await factsCommand({
    config,
    measuredFile: tmpFile(),
    now: "2026-11-20",
    out: (l) => lines.push(l),
    ...opts,
  });
  return { code, text: lines.join("\n") };
}

describe("configuredModels", () => {
  it("keeps entries that name a provider and a model", () => {
    expect(configuredModels(config).map((m) => m.name)).toEqual([
      "Local Llama",
      "Box",
    ]);
    expect(configuredModels(undefined)).toEqual([]);
  });
});

describe("selectModels", () => {
  it("matches by name or by model id", () => {
    expect(selectModels(config, { model: "Box" })).toHaveLength(1);
    expect(selectModels(config, { model: "llama3.1" })[0].name).toBe(
      "Local Llama",
    );
    expect(selectModels(config, { model: "nope" })).toEqual([]);
  });
  it("builds one from flags without reading the config", () => {
    expect(
      selectModels(
        {},
        { provider: "vllm", model: "m", apiBase: "http://h/v1" },
      ),
    ).toEqual([
      { name: "m", provider: "vllm", model: "m", apiBase: "http://h/v1" },
    ]);
  });
});

describe("factsCommand", () => {
  it("reports every configured model when none is named", async () => {
    const { code, text } = await run({});
    expect(code).toBe(0);
    expect(text).toContain("llama3.1 on Ollama /v1");
    expect(text).toContain("qwen3-coder on Ollama /v1");
    expect(text).toContain("toolChoice:");
  });

  it("filters by --model and prints JSON on request", async () => {
    const { code, text } = await run({ model: "Box", json: true });
    expect(code).toBe(0);
    const parsed = JSON.parse(text);
    expect(parsed).toHaveLength(1);
    expect(parsed[0].model).toBe("qwen3-coder");
    expect(parsed[0].facts.length).toBeGreaterThan(5);
  });

  it("says so, and fails, for an unknown model or an empty config", async () => {
    const a = await run({ model: "nope" });
    expect(a.code).toBe(1);
    expect(a.text).toContain('No model named "nope"');
    const b = await run({ config: {} });
    expect(b.code).toBe(1);
    expect(b.text).toContain("No models in config.yaml");
  });

  it("needs --model with --provider", async () => {
    const r = await run({ provider: "ollama" });
    expect(r.code).toBe(1);
    expect(r.text).toContain("--provider needs --model");
  });

  it("looks a model up by flags", async () => {
    const r = await run({ provider: "no-such", model: "m" });
    expect(r.code).toBe(0);
    expect(r.text).toContain("toolsHonoured: unspecified");
  });

  it("shows a remembered capacity limit and clears it", async () => {
    resetCapacityCache();
    const measuredFile = tmpFile();
    recordCapacityFailure(
      {
        provider: "ollama",
        apiBase: "http://box.lan:11434/v1",
        model: "qwen3-coder",
        failedAt: 625000,
      },
      "2026-11-19",
      measuredFile,
    );
    const shown = await run({ model: "Box", measuredFile });
    expect(shown.text).toContain(
      "capacity: the server had no room at 625,000 positions",
    );
    expect(shown.text).toContain("--clear-capacity");
    expect(shown.text).toContain("--accept-capacity");
    const accepted = await run({
      model: "Box",
      measuredFile,
      acceptCapacity: true,
    });
    expect(accepted.text).toContain(
      "Accepted the capacity limit of qwen3-coder",
    );
    expect(accepted.text).toContain("compaction plans for");
    const cleared = await run({
      model: "Box",
      measuredFile,
      clearCapacity: true,
    });
    expect(cleared.text).toContain("Cleared the capacity limit of qwen3-coder");
    expect(cleared.text).not.toContain("capacity: the server had no room");
    expect((await run({ clearCapacity: true, measuredFile })).text).toContain(
      "--clear-capacity needs --model",
    );
  });
});
