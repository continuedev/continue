// Modified in the "Continue非公式日本語版" fork (© Schwarzemona) - see FORK_CHANGES.md
/**
 * Shared flag processing utilities to eliminate duplication between TUI and headless modes
 */

import { PermissionMode } from "../permissions/types.js";
import { setAutoCompactionEnabled } from "../util/autoCompactionFlag.js";

export interface PermissionOverrides {
  allow?: string[];
  ask?: string[];
  exclude?: string[];
  mode?: PermissionMode;
}

export interface ProcessedFlags {
  mode?: PermissionMode;
  permissionOverrides: PermissionOverrides;
  /** 自動圧縮の on/off (既定 on、--no-auto-compact で off) */
  autoCompactEnabled: boolean;
}

/**
 * Converts legacy readonly/auto flags to the new mode system
 * This logic was previously duplicated in chat.ts lines 168-173 and 259-264
 */
export function convertLegacyModeFlags(
  readonly?: boolean,
  auto?: boolean,
): PermissionMode | undefined {
  if (readonly && auto) {
    throw new Error("Cannot use both --readonly and --auto flags together");
  }

  if (readonly) {
    return "plan";
  }

  if (auto) {
    return "auto";
  }

  return undefined;
}

/**
 * Structures permission overrides for service initialization
 * This logic was previously duplicated between TUI and headless paths
 */
export function buildPermissionOverrides(
  allow?: string[],
  ask?: string[],
  exclude?: string[],
  mode?: PermissionMode,
): PermissionOverrides {
  return {
    allow,
    ask,
    exclude,
    mode,
  };
}

/**
 * Processes all command line flags into a consistent structure
 * Eliminates duplication and provides single source of truth for flag processing
 */
export function processCommandFlags(options: {
  readonly?: boolean;
  auto?: boolean;
  allow?: string[];
  ask?: string[];
  exclude?: string[];
  autoCompact?: boolean;
}): ProcessedFlags {
  // Convert legacy flags to mode
  const mode = convertLegacyModeFlags(options.readonly, options.auto);

  // Build permission overrides
  const permissionOverrides = buildPermissionOverrides(
    options.allow,
    options.ask,
    options.exclude,
    mode,
  );

  // 自動圧縮の on/off を解決し、streamChatResponse 系のチェックポイントが参照できるよう設定する
  const autoCompactEnabled = options.autoCompact !== false;
  setAutoCompactionEnabled(autoCompactEnabled);

  return {
    mode,
    permissionOverrides,
    autoCompactEnabled,
  };
}
