import { levelOfCall } from "core/tools/permissions/approval.js";
import {
  removalLines,
  removalNote,
  removedProtections,
} from "core/tools/permissions/removals.js";
import {
  levelsInForce,
  webLevelOptions,
} from "core/tools/permissions/webLevel.js";
import { isWebToolName } from "core/tools/permissions/webPolicy.js";
import { executionShell } from "core/util/shell.js";
import { getWebConfig } from "core/util/webConfig.js";

import { toCoreCall } from "./coreRules.js";
import { approvalExtras, effectiveLevels } from "./policyLevels.js";
import type { PermissionMode } from "./types.js";

/**
 * What the levels and switches in force remove for this call, for its prompt
 * (ROADMAP B88): one line, and the whole list behind the detail key.
 * Undefined when nothing is removed.
 */
export function removalsOfCliCall(
  call: {
    name: string;
    arguments: Record<string, unknown>;
    readonly?: boolean;
    /** An MCP tool that is not named `mcp__server__tool` */
    mcp?: boolean;
  },
  mode: PermissionMode | undefined,
): { note: string; lines: string[] } | undefined {
  const levels = levelsInForce(
    effectiveLevels(mode ?? "normal"),
    webLevelOptions(getWebConfig()),
  );
  const core = toCoreCall(call.name, call.arguments);
  const area = levelOfCall(
    { levels },
    core?.toolName ?? call.name,
    { readonly: !!call.readonly },
    {
      parsedArgs: core?.parsedArgs ?? call.arguments,
      cwd: process.cwd(),
      shell: executionShell().kind,
    },
  )?.area;
  const removals = removedProtections(
    levels,
    approvalExtras(mode).builtin,
    area ? [area] : [],
    call.mcp || !!core?.mcp,
    isWebToolName(core?.toolName ?? call.name),
  );
  const note = removalNote(removals);
  return note ? { note, lines: removalLines(removals) } : undefined;
}
