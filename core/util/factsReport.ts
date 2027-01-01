/**
 * The report behind `continuous facts`: every surface fact resolved for one
 * model, with the layer that answered it, its level, source, date, whether it
 * is stale and any drift note. It reads the generated facts file and the local
 * measured-facts file and sends no request.
 */

import {
  type CapacityEntry,
  describeCapacityLimit,
  findCapacityLimit,
} from "./measuredCapacity.js";
import { findMeasured, measuredFactsOf } from "./measuredFacts.js";
import {
  FACT_NAMES,
  resolveSurfaceFacts,
  surfaceFamily,
  surfaceForProvider,
  type ResolvedFact,
  type SurfaceQuery,
  type SurfaceRow,
} from "./surfaceFacts.js";
import { resolveToolDialectPreset } from "./toolDialectPresets.js";

export const FACTS_DOC = "docs/reference/surface-facts.mdx";
const API = "openai-chat";

export interface FactsReportInput {
  provider: string;
  model: string;
  apiBase?: string;
  /** ISO date, YYYY-MM-DD. */
  now: string;
  /** Measured-facts file; defaults to the person's own. */
  measuredFile?: string;
  /** Facts data to read; defaults to the generated file. For tests. */
  rows?: SurfaceRow[];
}

export interface FactsReport {
  provider: string;
  model: string;
  surface: SurfaceQuery;
  label?: string;
  family?: string;
  /** True when a local measured result for this exact endpoint was found. */
  measured: boolean;
  facts: ResolvedFact[];
  /** The size the server ran out of room at, while it is remembered. */
  capacity?: CapacityEntry;
}

export function buildFactsReport(input: FactsReportInput): FactsReport {
  const known = surfaceForProvider(input.provider);
  const family = surfaceFamily(
    resolveToolDialectPreset(input.model)?.id,
    input.model,
  );
  const surface: SurfaceQuery = known?.query ?? {
    provider: input.provider,
    api: API,
  };
  const entry = findMeasured(
    {
      provider: input.provider,
      apiBase: input.apiBase,
      model: input.model,
      api: surface.api,
    },
    input.measuredFile,
  );
  const capacity = findCapacityLimit(
    { provider: input.provider, apiBase: input.apiBase, model: input.model },
    input.now,
    input.measuredFile,
  );
  const all = resolveSurfaceFacts({
    ...surface,
    ...(family ? { modelFamily: family } : {}),
    now: input.now,
    ...(input.rows ? { rows: input.rows } : {}),
    ...(entry ? { measured: measuredFactsOf(entry) } : {}),
  });
  return {
    provider: input.provider,
    model: input.model,
    surface,
    ...(known ? { label: known.label } : {}),
    ...(family ? { family } : {}),
    measured: !!entry,
    facts: FACT_NAMES.map((n) => all[n] as ResolvedFact),
    ...(capacity ? { capacity } : {}),
  };
}

function show(v: unknown): string {
  return typeof v === "string" ? v : JSON.stringify(v);
}

function describeFact(f: ResolvedFact): string {
  if (f.layer === "none" || f.value === undefined) {
    return `${f.name}: unspecified (no layer knows it)`;
  }
  const k = f.k !== undefined && f.n !== undefined ? ` ${f.k}/${f.n}` : "";
  const parts = [
    `${f.layer} layer`,
    `${f.level}${k}`,
    `read ${f.readOn}`,
    ...(f.stale ? ["stale: shown, never acted on"] : []),
    `source ${f.source}`,
  ];
  return `${f.name}: ${show(f.value)} (${parts.join(", ")})${f.drift ? `\n    ${f.drift}` : ""}`;
}

export function formatFactsReport(r: FactsReport): string[] {
  const where = r.label ?? `${r.provider} (${r.surface.api})`;
  const lines = [
    `${r.model} on ${where}${r.family ? `, model family ${r.family}` : ""}`,
    r.measured
      ? "A local test of this endpoint was found and is used where it is recent."
      : "No local test of this endpoint was found: run `continuous test-connection --model` to add one.",
  ];
  for (const f of r.facts) lines.push(`  ${describeFact(f)}`);
  if (r.capacity) {
    lines.push(
      r.capacity.accepted === true
        ? `  capacity: ${describeCapacityLimit(r.capacity)}. Clear it: continuous facts --model ${r.model} --clear-capacity`
        : `  capacity: ${describeCapacityLimit(r.capacity)}. Accept it: continuous facts --model ${r.model} --accept-capacity. Clear it: continuous facts --model ${r.model} --clear-capacity`,
    );
  }
  lines.push(`What each level may change: ${FACTS_DOC}`);
  return lines;
}
