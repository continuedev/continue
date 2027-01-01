/**
 * `continuous facts [--model name] [--provider P] [--api-base URL] [--json]`:
 * every provider fact resolved for a model, with the layer that answered it,
 * its level, source, date, stale flag and any drift note (core/util/factsReport.ts).
 * Reads the models in config.yaml, the local measured-facts file and what
 * each local server last reported (core/llm/serverFactsStore.ts), with the
 * settings that disagree with it. Sends no request and writes nothing,
 * except `--clear-capacity` and `--accept-capacity`, which change the model's
 * remembered capacity limit (core/util/measuredCapacity.ts), and `--refresh`, which asks each
 * local OpenAI-compatible server's status endpoints again (GETs only). With
 * no --model it reports every model in the config.
 */

import * as fs from "node:fs";
import * as path from "node:path";

import { buildFactsReport, formatFactsReport } from "core/util/factsReport.js";
import {
  acceptCapacityLimit,
  clearCapacityLimit,
} from "core/util/measuredCapacity.js";
import { getContinueGlobalPath } from "core/util/paths.js";
import * as YAML from "yaml";

import {
  formatServerSection,
  refreshConfiguredServers,
  serverSection,
} from "./serverFactsReport.js";

export interface FactsOptions {
  model?: string;
  provider?: string;
  apiBase?: string;
  json?: boolean;
  /** Forget the model's remembered capacity limit, then report. */
  clearCapacity?: boolean;
  /** Accept the remembered capacity limit, then report. */
  acceptCapacity?: boolean;
  /** Ask each local server's status endpoints again before reporting. */
  refresh?: boolean;
  /** For tests. */
  config?: unknown;
  measuredFile?: string;
  serverFactsFile?: string;
  now?: string;
  out?: (line: string) => void;
}

export interface ConfiguredModel {
  name: string;
  provider: string;
  model: string;
  apiBase?: string;
  /** The entry as written, for the server checks (serverFactsReport.ts). */
  entry?: Record<string, unknown>;
}

function str(v: unknown): string | undefined {
  return typeof v === "string" && v.trim() ? v.trim() : undefined;
}

/** The `models:` entries that name a provider and a model. */
export function configuredModels(config: unknown): ConfiguredModel[] {
  const models = (config as { models?: unknown } | null)?.models;
  if (!Array.isArray(models)) return [];
  const out: ConfiguredModel[] = [];
  for (const m of models) {
    if (!m || typeof m !== "object") continue;
    const e = m as Record<string, unknown>;
    const provider = str(e.provider);
    const model = str(e.model) ?? str(e.name);
    if (!provider || !model) continue;
    const apiBase = str(e.apiBase);
    out.push({
      name: str(e.name) ?? model,
      provider,
      model,
      ...(apiBase ? { apiBase } : {}),
      entry: e,
    });
  }
  return out;
}

function readConfig(): unknown {
  const file = path.join(getContinueGlobalPath(), "config.yaml");
  try {
    return fs.existsSync(file) ? YAML.parse(fs.readFileSync(file, "utf8")) : {};
  } catch {
    return undefined;
  }
}

/** The models to report: one given by flags, or the config's, filtered by --model. */
export function selectModels(
  config: unknown,
  o: Pick<FactsOptions, "model" | "provider" | "apiBase">,
): ConfiguredModel[] {
  if (o.provider) {
    const model = o.model;
    return model
      ? [
          {
            name: model,
            provider: o.provider,
            model,
            ...(o.apiBase ? { apiBase: o.apiBase } : {}),
          },
        ]
      : [];
  }
  const all = configuredModels(config);
  if (!o.model) return all;
  return all.filter((m) => m.name === o.model || m.model === o.model);
}

export async function factsCommand(options: FactsOptions): Promise<number> {
  const out = options.out ?? ((l: string) => console.log(l));
  if (options.provider && !options.model) {
    out("--provider needs --model.");
    return 1;
  }
  const config = "config" in options ? options.config : readConfig();
  if (config === undefined) {
    out("Could not read config.yaml.");
    return 1;
  }
  const picked = selectModels(config, options);
  if (picked.length === 0) {
    out(
      options.model
        ? `No model named "${options.model}" in config.yaml. Give --provider as well to look one up by flags.`
        : "No models in config.yaml. Give --provider and --model to look one up.",
    );
    return 1;
  }
  if (options.acceptCapacity) {
    if (!options.model) {
      out("--accept-capacity needs --model.");
      return 1;
    }
    for (const m of picked) {
      const entry = acceptCapacityLimit(m, options.measuredFile);
      out(
        entry
          ? `Accepted the capacity limit of ${m.model}: compaction plans for ${entry.limit.toLocaleString("en-US")} tokens.`
          : `${m.model} had no capacity limit to accept.`,
      );
    }
  }
  if (options.clearCapacity) {
    if (!options.model) {
      out("--clear-capacity needs --model.");
      return 1;
    }
    for (const m of picked) {
      const cleared = clearCapacityLimit(m, options.measuredFile);
      out(
        cleared
          ? `Cleared the capacity limit of ${m.model}: compaction plans for its configured window again.`
          : `${m.model} had no capacity limit to clear.`,
      );
    }
  }
  if (options.refresh) {
    await refreshConfiguredServers(picked, options.serverFactsFile);
  }
  const now = options.now ?? new Date().toISOString().slice(0, 10);
  const reports = picked.map((m) => ({
    ...buildFactsReport({
      provider: m.provider,
      model: m.model,
      apiBase: m.apiBase,
      now,
      measuredFile: options.measuredFile,
    }),
    ...serverSection(m, options.serverFactsFile),
  }));
  if (options.json) {
    out(JSON.stringify(reports, null, 2));
    return 0;
  }
  reports.forEach((r, i) => {
    if (i > 0) out("");
    for (const line of formatFactsReport(r)) out(line);
    for (const line of formatServerSection(r)) out(line);
  });
  return 0;
}
