import type { ConfigYaml } from "@continuedev/config-yaml";
import * as fs from "node:fs";
import { editConfigYamlFile, getConfigYamlPath } from "./paths";
import { getWebConfig, type WebSettingSource } from "./webConfig";

/** What the settings page shows for `web.spotlight`. */
export interface WebSpotlightStatus {
  /** The value in force. */
  enabled: boolean;
  /** Where it came from; `default` when nothing sets it. */
  source: WebSettingSource;
}

export function getWebSpotlightStatus(): WebSpotlightStatus {
  const config = getWebConfig();
  return {
    enabled: config.spotlight,
    source: config.sources.spotlight ?? "default",
  };
}

/** Set `web.spotlight` in a config.yaml object. On is the default, so it removes the key. */
export function applyWebSpotlight(
  config: ConfigYaml,
  enabled: boolean,
): ConfigYaml {
  const web: Record<string, unknown> = { ...((config as any).web ?? {}) };
  if (enabled) delete web.spotlight;
  else web.spotlight = false;
  const next: Record<string, unknown> = { ...config };
  if (Object.keys(web).length) next.web = web;
  else delete next.web;
  return next as ConfigYaml;
}

/** Whether the value was written, and if not, why and what to change. */
export interface WebSpotlightSave {
  saved: boolean;
  error?: string;
}

/** Write to the person's main config.yaml, keeping comments. */
export function saveUserWebSpotlight(enabled: boolean): WebSpotlightSave {
  try {
    const file = getConfigYamlPath();
    // Absent only beside a config.json, which has no `web` section
    if (!fs.existsSync(file)) {
      return {
        saved: false,
        error: `There is only a config.json, which cannot hold this setting. Move your settings to ${file}, then change the switch.`,
      };
    }
    const result = editConfigYamlFile(file, (config) =>
      applyWebSpotlight(config, enabled),
    );
    if (result.ok) return { saved: true };
    const fix =
      result.cause === undefined
        ? "Correct the file"
        : "Make the file readable and writable, or close the program holding it";
    return {
      saved: false,
      error: `${result.error}. ${fix}, then change the switch.`,
    };
  } catch (e) {
    const reason = e instanceof Error ? e.message : String(e);
    return {
      saved: false,
      error: `Could not open config.yaml: ${reason}. Make the file readable, then change the switch.`,
    };
  }
}
