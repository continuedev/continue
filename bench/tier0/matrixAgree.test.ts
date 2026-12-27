import { describe, expect, it } from "vitest";

import { findBedrockPricing } from "../../core/llm/utils/calculateRequestCost";
import { resolveToolDialectPreset } from "../../core/util/toolDialectPresets";
import { loadMatrix } from "../src/common.mjs";
import { loadProbes } from "../probe.mjs";

/**
 * Tier 0 of the model benchmark (roadmap row I43): the model matrix, the probe
 * definitions and the tool-dialect preset table agree. Every matrix row names
 * a defined provider, an effort writer the runner knows and efforts that
 * writer can spell; a row is priced, or is on the explicit list of unpriced
 * rows (scored as estimated); every probed family points at a row that exists; and every model
 * id either resolves to a preset or is on the explicit list of ids the preset
 * table does not cover. Nothing here needs a provider or a network.
 *
 * Run from extensions/cli: npx vitest run --dir ../../bench/tier0
 */
const matrix = loadMatrix();
const probes = loadProbes();
const rows: any[] = matrix.models;

const EFFORT_WRITERS = ["bedrock-reasoning", "openai-effort", "none"];
const EFFORTS = ["none", "low", "medium", "high", "default"];

/**
 * Rows with no price, which the runner scores at the CLI's fallback rate and
 * flags "estimated". Empty since roadmap row I39 priced the last eight from
 * BEDROCK_PRICING. A row not on this list must carry a price; a row on it
 * that gains one must leave it.
 */
const UNPRICED = new Set<string>([]);

/** The rows roadmap row I39 priced, which once made up the unpriced list. */
const PRICED_BY_I39 = [
  "qwen3-next-80b",
  "kimi-k2-thinking",
  "glm5",
  "minimax-m25",
  "nemotron3-super",
  "glm5-mantle",
  "minimax-m25-mantle",
  "gemma3-27b",
];

/**
 * The measured rows priced from BEDROCK_PRICING before rows carried their own
 * date: the date in matrix.yaml's header is theirs. Closed list: any other row
 * priced from the table says when the price was read in its `source`.
 */
const DATED_BY_HEADER = new Set<string>([
  "qwen3-32b",
  "qwen3-coder-30b",
  "qwen3-coder-next",
  "mistral-large-3",
  "deepseek-v32",
  "gpt-oss-120b",
  "kimi-k25",
]);

/** Rows whose model id no preset pattern matches today. A new unmatched row fails the test. */
const NO_PRESET = new Set<string>([]);

describe("the model matrix", () => {
  it("has unique row ids and unique model ids", () => {
    const ids = rows.map((r) => r.id);
    expect(new Set(ids).size).toBe(ids.length);
    const models = rows.map((r) => `${r.provider}/${r.model}`);
    expect(new Set(models).size).toBe(models.length);
  });

  it("names a defined provider, a model id and a family on every row", () => {
    for (const r of rows) {
      expect(matrix.providers[r.provider], `${r.id} provider`).toBeDefined();
      expect(typeof r.model, `${r.id} model`).toBe("string");
      expect(typeof r.family, `${r.id} family`).toBe("string");
    }
  });

  it("uses only effort writers the runner knows, with efforts that writer can spell", () => {
    for (const r of rows) {
      expect(EFFORT_WRITERS, `${r.id} effort`).toContain(r.effort);
      expect(Array.isArray(r.efforts), `${r.id} efforts`).toBe(true);
      for (const e of r.efforts) expect(EFFORTS, `${r.id} ${e}`).toContain(e);
      if (r.effort === "none") {
        // a family with no switch has nothing to sweep
        expect(r.efforts, r.id).not.toContain("high");
      }
    }
  });

  it("prices every row that is not on the explicit unpriced list, with a source", () => {
    for (const r of rows) {
      if (UNPRICED.has(r.id)) {
        expect(r.price, `${r.id} has a price: take it off the list`).toBe(
          undefined,
        );
        continue;
      }
      expect(r.price, `${r.id} has no price`).toBeDefined();
      expect(typeof r.price.input, `${r.id} input`).toBe("number");
      expect(typeof r.price.output, `${r.id} output`).toBe("number");
      expect(String(r.price.source ?? ""), `${r.id} source`).not.toBe("");
    }
  });

  it("carries the BEDROCK_PRICING figures on every row whose source names that table", () => {
    const fromTable = rows.filter((r) =>
      String(r.price?.source ?? "").includes("BEDROCK_PRICING"),
    );
    for (const id of PRICED_BY_I39)
      expect(
        fromTable.some((r) => r.id === id),
        `${id} is not priced from BEDROCK_PRICING`,
      ).toBe(true);
    for (const r of fromTable) {
      const table = findBedrockPricing(r.model);
      expect(table, `${r.id} (${r.model}) has no table row`).not.toBeNull();
      expect(r.price.input, `${r.id} input`).toBe(table!.input);
      expect(r.price.output, `${r.id} output`).toBe(table!.output);
    }
  });

  it("says when the price was read on every table-priced row the header's date does not cover", () => {
    const undated = rows
      .filter((r) => String(r.price?.source ?? "").includes("BEDROCK_PRICING"))
      .filter((r) => !DATED_BY_HEADER.has(r.id))
      .filter((r) => !/read \d{4}-\d{2}-\d{2}/.test(r.price.source))
      .map((r) => r.id);
    expect(undated).toEqual([]);
  });

  it("keeps the unpriced list to rows that exist", () => {
    for (const id of UNPRICED)
      expect(
        rows.some((r) => r.id === id),
        id,
      ).toBe(true);
  });

  it("matches a tool-dialect preset for every model id not on the exception list", () => {
    for (const r of rows) {
      if (NO_PRESET.has(r.id)) continue;
      const preset = resolveToolDialectPreset(r.model);
      expect(preset, `${r.id} (${r.model}) matches no preset`).toBeDefined();
    }
  });

  it("keeps the exception list to rows that exist and still match nothing", () => {
    for (const id of NO_PRESET) {
      const row = rows.find((r) => r.id === id);
      expect(row, id).toBeDefined();
      expect(resolveToolDialectPreset(row.model), id).toBeUndefined();
    }
  });
});

describe("the probe definitions against the matrix", () => {
  it("point every family at a row, and no two families at one row", () => {
    const seen = new Map<string, string>();
    for (const [id, fam] of Object.entries<any>(probes.families)) {
      expect(
        rows.some((r) => r.id === fam.row),
        `${id} row ${fam.row}`,
      ).toBe(true);
      expect(seen.get(fam.row), `${id} shares ${fam.row}`).toBeUndefined();
      seen.set(fam.row, id);
    }
  });

  it("use the route that the row's provider can serve", () => {
    for (const [id, fam] of Object.entries<any>(probes.families)) {
      const row = rows.find((r) => r.id === fam.row);
      const converse = row.provider === "bedrock";
      expect(fam.route === "converse", `${id} route ${fam.route}`).toBe(
        converse,
      );
    }
  });
});
