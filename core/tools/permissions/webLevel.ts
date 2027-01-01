/**
 * The Web level in force, apart from webPolicy.ts so that the webview can ask
 * too: this module reads no file (removals.ts is its other reader).
 */
import { parseWebLevel, type PolicyLevels, type WebLevel } from "./policy";

/** Where the Web level in force came from. */
export type WebLevelSource =
  /** `web.enabled: false` in some config.yaml: Off, locked */
  | "web.enabled"
  /** `levels.web` was set */
  | "levels.web"
  /** `web.policy`, WB27's placeholder, read as `levels.web` */
  | "web.policy"
  /** Unset: Web follows Tool use */
  | "tools";

export interface EffectiveWebLevel {
  level: WebLevel;
  source: WebLevelSource;
}

export interface WebLevelOptions {
  /** `web.enabled` as resolved (core/util/webConfig.ts); absent is on. */
  enabled?: boolean;
  /** `web.policy` from the person's own config.yaml, if it holds a level. */
  policyAlias?: unknown;
}

/**
 * The Web level in force. `web.enabled: false` from any config is Off;
 * otherwise `levels.web`; otherwise `web.policy` if it names a level;
 * otherwise Tool use's level (the five shared levels map one to one), so no
 * setting saved before Web existed changes meaning. No levels at all is
 * Cautious, as for every area.
 */
export function effectiveWebLevel(
  levels: Partial<PolicyLevels> | undefined,
  options: WebLevelOptions = {},
): EffectiveWebLevel {
  if (options.enabled === false) return { level: "off", source: "web.enabled" };
  if (levels?.web) return { level: levels.web, source: "levels.web" };
  const alias = webPolicyAlias(options.policyAlias);
  if (alias.level) return { level: alias.level, source: "web.policy" };
  // Tool use is never `delegate` (a Questions level), so it is a Web level too
  const tools = levels?.tools;
  return {
    level: tools && tools !== "delegate" ? tools : "cautious",
    source: "tools",
  };
}

/**
 * WB27's placeholder `web.policy`, read as `levels.web` when it holds a level
 * (`idgaf` is one, and so is its old alias), with the notice that names
 * the new home. Anything else is ignored.
 */
export function webPolicyAlias(raw: unknown): {
  level?: WebLevel;
  notice?: string;
} {
  if (raw === undefined || raw === null) return {};
  const level = parseWebLevel(raw);
  if (!level) {
    return {
      notice:
        "web.policy in your config.yaml is not a Web level and was ignored. Set levels.web in permissions.yaml instead.",
    };
  }
  return {
    level,
    notice:
      "web.policy is deprecated: set levels.web in permissions.yaml instead. The old key still works for now.",
  };
}

/** The two `web:` settings that bear on the level, as resolved. */
export function webLevelOptions(config: {
  enabled?: boolean;
  policy?: unknown;
}): WebLevelOptions {
  return {
    ...(config.enabled === false ? { enabled: false } : {}),
    ...(config.policy === undefined ? {} : { policyAlias: config.policy }),
  };
}

/**
 * The levels with Web's filled in where `web.enabled` or the deprecated
 * `web.policy` sets it, so whoever reads `levels.web` sees the level the
 * evaluator uses. Unset, Web follows Tool use and stays unset.
 */
export function levelsInForce(
  levels: PolicyLevels,
  web: WebLevelOptions | undefined,
): PolicyLevels {
  const found = effectiveWebLevel(levels, web);
  return found.source === "tools" ? levels : { ...levels, web: found.level };
}
