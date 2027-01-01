/**
 * `environment.detail`: how much the model is told about the machine and the
 * workspace (plans/research/env-disclosure-master-plan.md 3.5, 3.6 and 5.5,
 * rows ENV18 and the rollback switch). `off`, `minimal`, `standard` (the
 * default) or `full`.
 *
 * The person's own settings choose the level: the `--env-detail` flag, the
 * editor's machine setting `continuous.environment.detail`, then
 * `environment.detail` in their own config.yaml. Anything else (a workspace
 * setting, an assistant's or a project's config) may lower it, never raise
 * it, so a repository cannot make the agent send more about the machine.
 *
 * `off` is the rollback: no snapshot is gathered and the prompts carry what
 * they did before the environment disclosure, byte for byte. The environment
 * variable `CONTINUOUS_ENV_DISCLOSURE=legacy` does the same and wins over
 * every setting, so the disclosure can be turned off without a release.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import * as YAML from "yaml";

import type { Detail } from "./environmentContract";
import { DEFAULT_DETAIL, parseEnvDetail } from "./environmentSnapshot";
import { getContinueGlobalPath } from "./paths";

/** A detail level, or `off`: the prompts as they were before the disclosure. */
export type DetailSetting = Detail | "off";

/** The environment variable of the rollback switch. */
export const DISCLOSURE_ENV = "CONTINUOUS_ENV_DISCLOSURE";

const RANK: Record<DetailSetting, number> = {
  off: -1,
  minimal: 0,
  standard: 1,
  full: 2,
};

/** `off`, `minimal`, `standard` or `full`, in any case; anything else is `undefined`. */
export function parseDetailSetting(value: unknown): DetailSetting | undefined {
  if (typeof value === "string" && value.trim().toLowerCase() === "off") {
    return "off";
  }
  return parseEnvDetail(value);
}

export interface DetailSources {
  /** `--env-detail` on the command line. */
  flag?: DetailSetting;
  /** The editor's machine-scoped setting (its user value). */
  editor?: DetailSetting;
  /** `environment.detail` in the person's own config.yaml. */
  user?: DetailSetting;
  /** Sources that may only lower the level. */
  lowerOnly?: ReadonlyArray<DetailSetting | undefined>;
}

/** Where a setting came from, in words for `doctor env`. */
export interface SourceNames {
  flag?: string;
  editor?: string;
  user?: string;
  /** One name per `lowerOnly` entry. */
  lowerOnly?: readonly string[];
}

const DEFAULT_NAMES: Required<SourceNames> = {
  flag: "--env-detail",
  editor: "continuous.environment.detail",
  user: "environment.detail in your config.yaml",
  lowerOnly: [],
};

/** Which prompt texts are in force, and the setting that chose them. */
export interface DisclosureDecision {
  /** `renderer`: the environment disclosure. `legacy`: the prompts as before it. */
  mode: "renderer" | "legacy";
  /** The level, or `off` for `legacy`. */
  level: DetailSetting;
  /** The level the renderer uses (`standard` when the mode is `legacy`). */
  detail: Detail;
  /** The setting that decided it, or `default`. */
  source: string;
  /** A value of the environment variable that is not understood, and was ignored. */
  ignored?: string;
}

/** The level in force from the sources above, and where it came from. */
export function resolveDetailSetting(
  sources: DetailSources,
  names: SourceNames = {},
): { level: DetailSetting; source: string } {
  const n = { ...DEFAULT_NAMES, ...names };
  let level: DetailSetting = DEFAULT_DETAIL;
  let source = "default";
  if (sources.flag) [level, source] = [sources.flag, n.flag];
  else if (sources.editor) [level, source] = [sources.editor, n.editor];
  else if (sources.user) [level, source] = [sources.user, n.user];
  (sources.lowerOnly ?? []).forEach((other, i) => {
    if (other && RANK[other] < RANK[level]) {
      level = other;
      source = n.lowerOnly[i] ?? "a setting that may only lower it";
    }
  });
  return { level, source };
}

/** The level in force, from the sources above. */
export function resolveEnvironmentDetail(
  sources: DetailSources,
): DetailSetting {
  return resolveDetailSetting(sources).level;
}

/**
 * The decision: `CONTINUOUS_ENV_DISCLOSURE=legacy` (or `off`) first, then the
 * level from the settings, where `off` is `legacy` too.
 */
export function resolveDisclosure(
  sources: DetailSources & {
    env?: Readonly<Record<string, string | undefined>>;
  },
  names: SourceNames = {},
): DisclosureDecision {
  const raw = (sources.env ?? process.env)[DISCLOSURE_ENV]?.trim();
  const value = raw?.toLowerCase();
  if (value === "legacy" || value === "off") {
    return {
      mode: "legacy",
      level: "off",
      detail: DEFAULT_DETAIL,
      source: `${DISCLOSURE_ENV}=${raw}`,
    };
  }
  const { level, source } = resolveDetailSetting(sources, names);
  return {
    mode: level === "off" ? "legacy" : "renderer",
    level,
    detail: level === "off" ? DEFAULT_DETAIL : level,
    source,
    ...(raw ? { ignored: `${DISCLOSURE_ENV}=${raw}` } : {}),
  };
}

/** `environment.detail` from a parsed config.yaml value, if well formed. */
export function environmentDetailOf(
  config: unknown,
): DetailSetting | undefined {
  const env = (config as { environment?: unknown } | undefined)?.environment;
  return parseDetailSetting((env as { detail?: unknown } | undefined)?.detail);
}

/** The last file read, so that a polled caller does not read it every time. */
let userRead:
  | { file: string; stamp: string; detail: DetailSetting | undefined }
  | undefined;

/**
 * `environment.detail` in the person's own config.yaml. The file is read
 * again only when it has changed.
 */
export function readUserEnvironmentDetail(
  file = path.join(getContinueGlobalPath(), "config.yaml"),
): DetailSetting | undefined {
  try {
    const { mtimeMs, ctimeMs, size } = fs.statSync(file);
    const stamp = `${mtimeMs}:${ctimeMs}:${size}`;
    if (userRead?.file !== file || userRead.stamp !== stamp) {
      const text = fs.readFileSync(file, "utf8");
      userRead = { file, stamp, detail: detailOfYaml(text) };
    }
    return userRead.detail;
  } catch {
    return undefined;
  }
}

/** A file that does not parse sets nothing. */
function detailOfYaml(text: string): DetailSetting | undefined {
  try {
    return environmentDetailOf(YAML.parse(text));
  } catch {
    return undefined;
  }
}

let editorOwn: DetailSetting | undefined;
let editorWorkspace: DetailSetting | undefined;

/**
 * Set by the editor from `continuous.environment.detail`: the user value
 * chooses, a workspace value may only lower it.
 */
export function setEditorEnvironmentDetail(
  own: DetailSetting | undefined,
  workspace?: DetailSetting,
): void {
  editorOwn = own;
  editorWorkspace = workspace;
}

/** The decision for a new editor session (and for a resumed one). */
export function editorDisclosure(
  env: Readonly<Record<string, string | undefined>> = process.env,
): DisclosureDecision {
  return resolveDisclosure(
    {
      env,
      editor: editorOwn,
      user: readUserEnvironmentDetail(),
      lowerOnly: [editorWorkspace],
    },
    { lowerOnly: ["continuous.environment.detail (workspace value)"] },
  );
}

/** The level for a new editor session. */
export function editorEnvironmentDetail(): Detail {
  return editorDisclosure({}).detail;
}
