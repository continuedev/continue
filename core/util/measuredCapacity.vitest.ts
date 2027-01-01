import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import MockLLM from "../llm/llms/Mock";
import {
  CAPACITY_MARGIN,
  CAPACITY_TTL_DAYS,
  acceptCapacityLimit,
  capacityLimitOf,
  clearCapacityLimit,
  effectiveContextLength,
  findCapacityLimit,
  readCapacityEntries,
  recordCapacityFailure,
  resetCapacityCache,
  withCapacityFailure,
} from "./measuredCapacity";
import {
  measuredFactsPath,
  readMeasuredEntries,
  recordProbe,
} from "./measuredFacts";

const MODEL = {
  provider: "openai",
  apiBase: "http://127.0.0.1:8088/v1",
  model: "local-model",
};
const KEY = { provider: "openai", host: "127.0.0.1", model: "local-model" };

let dir: string;
let file: string;

beforeEach(() => {
  resetCapacityCache();
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "capacity-"));
  file = path.join(dir, "measured-facts.json");
});

afterEach(() => {
  resetCapacityCache();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("the remembered capacity limit", () => {
  it("plans for the failed size less the margin, and only lowers a window", () => {
    expect(capacityLimitOf(625000)).toBe(Math.floor(625000 * CAPACITY_MARGIN));
    const entry = { limit: 562500, accepted: true };
    expect(effectiveContextLength(1048576, entry)).toBe(562500);
    expect(effectiveContextLength(262144, entry)).toBe(262144);
    expect(effectiveContextLength(1048576, undefined)).toBe(1048576);
    expect(effectiveContextLength(1048576, { limit: 562500 })).toBe(1048576);
  });

  it("keeps the smaller limit when a later failure is larger", () => {
    const first = withCapacityFailure(undefined, KEY, 625000, "2026-12-09");
    const larger = withCapacityFailure(first, KEY, 700000, "2026-12-10");
    expect(larger.limit).toBe(first.limit);
    expect(larger.failedAt).toBe(625000);
    expect(larger.count).toBe(2);
    const smaller = withCapacityFailure(larger, KEY, 500000, "2026-12-11");
    expect(smaller.limit).toBe(capacityLimitOf(500000));
    expect(smaller.firstSeen).toBe("2026-12-09");
  });

  it("starts over once an entry has expired", () => {
    const old = withCapacityFailure(undefined, KEY, 400000, "2026-11-01");
    const next = withCapacityFailure(old, KEY, 625000, "2026-12-09");
    expect(next.limit).toBe(capacityLimitOf(625000));
    expect(next.count).toBe(1);
  });

  it("is persisted beside the probe entries, and each writer keeps the other's", () => {
    recordProbe(
      {
        provider: "openai",
        apiBase: MODEL.apiBase,
        model: MODEL.model,
        api: "openai-chat",
        outcome: "native",
        fingerprint: "abc",
        now: "2026-12-08",
      },
      file,
    );
    const entry = recordCapacityFailure(
      { ...MODEL, failedAt: 625000 },
      "2026-12-09",
      file,
    );
    expect(entry).toMatchObject({ ...KEY, failedAt: 625000, limit: 562500 });
    expect(readMeasuredEntries(file)).toHaveLength(1);

    // A probe written after it keeps the capacity entry
    recordProbe(
      {
        provider: "openai",
        apiBase: MODEL.apiBase,
        model: MODEL.model,
        api: "openai-chat",
        outcome: "native",
        fingerprint: "abc",
        now: "2026-12-09",
      },
      file,
    );
    resetCapacityCache();
    expect(readCapacityEntries(file)).toHaveLength(1);
    expect(findCapacityLimit(MODEL, "2026-12-10", file)?.limit).toBe(562500);
    const raw = JSON.parse(fs.readFileSync(file, "utf8"));
    expect(Object.keys(raw).sort()).toEqual([
      "capacity",
      "entries",
      "schemaVersion",
    ]);
    // Host name only: no port, scheme or path
    expect(JSON.stringify(raw.capacity)).not.toContain("8088");
  });

  it("expires, and is keyed by server and model", () => {
    recordCapacityFailure({ ...MODEL, failedAt: 625000 }, "2026-12-09", file);
    expect(findCapacityLimit(MODEL, "2026-12-09", file)).toBeDefined();
    const expires = new Date("2026-12-09T00:00:00Z");
    expires.setUTCDate(expires.getUTCDate() + CAPACITY_TTL_DAYS + 1);
    expect(
      findCapacityLimit(MODEL, expires.toISOString().slice(0, 10), file),
    ).toBeUndefined();
    expect(
      findCapacityLimit({ ...MODEL, model: "other" }, "2026-12-09", file),
    ).toBeUndefined();
    expect(
      findCapacityLimit(
        { ...MODEL, apiBase: "http://gpu-box:8088/v1" },
        "2026-12-09",
        file,
      ),
    ).toBeUndefined();
    // A model with no address is never keyed
    expect(
      recordCapacityFailure(
        { provider: "anthropic", model: "m", failedAt: 1000 },
        "2026-12-09",
        file,
      ),
    ).toBeUndefined();
  });

  it("is cleared", () => {
    recordCapacityFailure({ ...MODEL, failedAt: 625000 }, "2026-12-09", file);
    expect(clearCapacityLimit(MODEL, file)).toBe(true);
    expect(findCapacityLimit(MODEL, "2026-12-09", file)).toBeUndefined();
    expect(clearCapacityLimit(MODEL, file)).toBe(false);
  });

  it("with recording off, holds for this process and writes nothing", () => {
    const config = path.join(dir, "config.yaml");
    fs.writeFileSync(config, "probes:\n  record: false\n");
    const entry = recordCapacityFailure(
      { ...MODEL, failedAt: 625000 },
      "2026-12-09",
      file,
      config,
    );
    expect(entry?.limit).toBe(562500);
    expect(fs.existsSync(file)).toBe(false);
    expect(findCapacityLimit(MODEL, "2026-12-09", file)?.limit).toBe(562500);
  });
});

describe("a model object reads the limit", () => {
  it("lowers contextLength to it, and back when it is cleared", () => {
    const llm = new MockLLM({
      model: MODEL.model,
      apiBase: MODEL.apiBase,
      contextLength: 1048576,
    });
    // The model objects read the person's own file
    const real = measuredFactsPath();
    const before = llm.contextLength;
    expect(before).toBe(1048576);
    const unaccepted = recordCapacityFailure({
      provider: llm.providerName,
      apiBase: MODEL.apiBase,
      model: MODEL.model,
      failedAt: 625000,
    });
    expect(unaccepted?.limit).toBe(562500);
    expect(llm.capacityLimit?.failedAt).toBe(625000);
    expect(llm.contextLength).toBe(1048576);
    expect(llm.planningContextLength).toBe(1048576);
    const acceptedNow = acceptCapacityLimit({
      provider: llm.providerName,
      apiBase: MODEL.apiBase,
      model: MODEL.model,
    });
    expect(acceptedNow?.accepted).toBe(true);
    expect(llm.contextLength).toBe(562500);
    const entry = recordCapacityFailure({
      provider: llm.providerName,
      apiBase: MODEL.apiBase,
      model: MODEL.model,
      failedAt: 625000,
      accepted: true,
    });
    try {
      expect(entry?.limit).toBe(562500);
      expect(entry?.accepted).toBe(true);
      expect(llm.capacityLimit?.failedAt).toBe(625000);
      expect(llm.contextLength).toBe(562500);
      expect(llm.planningContextLength).toBe(562500);
      expect(llm.uncappedContextLength).toBe(1048576);
      // A window already smaller than the limit is left alone
      const small = new MockLLM({
        model: MODEL.model,
        apiBase: MODEL.apiBase,
        contextLength: 131072,
      });
      expect(small.contextLength).toBe(131072);
    } finally {
      clearCapacityLimit({
        provider: llm.providerName,
        apiBase: MODEL.apiBase,
        model: MODEL.model,
      });
    }
    expect(llm.contextLength).toBe(1048576);
    expect(real).toBe(measuredFactsPath());
  });
});
