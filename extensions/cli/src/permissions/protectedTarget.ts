import { dirsWithAddedFolders } from "core/tools/permissions/additionalFolders.js";
import { protectionsWithCheckOff } from "core/tools/permissions/checkOfProtection.js";
import { uriToPath } from "core/tools/permissions/names.js";
import {
  builtinIsOn,
  type BuiltinRuleId,
} from "core/tools/permissions/policy.js";
import { findProtected } from "core/tools/permissions/protectedCall.js";
import { processedPathArgs } from "core/tools/permissions/realPath.js";
import { policyFileHit } from "core/tools/permissions/selfProtect.js";
import { deputyWorkspace } from "core/tools/permissions/workspaceRoots.js";
import { resolveShell } from "core/util/shell.js";

import type { Tool } from "../tools/types.js";

import { toCoreCall } from "./coreRules.js";
import { policyCwd } from "./policyCwd.js";

export interface ProtectedTargetFacts {
  /** The CLI's name for the tool (`Bash`, `Write`, ...) */
  toolName: string;
  args: Record<string, unknown>;
  tool?: Pick<Tool, "readonly" | "mcpServer">;
  /** The safety check switches in force; a check that is off protects nothing */
  builtin?: Partial<Record<BuiltinRuleId, boolean>>;
}

/**
 * The protected path a call touches, if any: your permission and policy files,
 * or a secrets, config or network path, each only while its check is on. The
 * checks are core's own, so this asks what the engine asks.
 */
function protectedTarget(facts: ProtectedTargetFacts): string | undefined {
  const call = toCoreCall(facts.toolName, facts.args);
  const toolName = call?.toolName ?? facts.toolName;
  const parsedArgs = call?.parsedArgs ?? facts.args;
  const cwd = policyCwd({ cliToolName: facts.toolName }, parsedArgs);
  const isMcp = !!(facts.tool?.mcpServer ?? call?.mcp);
  const resolved = isMcp
    ? undefined
    : processedPathArgs(toolName, parsedArgs, cwd)?.resolvedPath;
  const target = {
    toolName,
    parsedArgs,
    resolvedPath: uriToPath((resolved as { uri?: string } | undefined)?.uri),
    cwd,
    shell: resolveShell().kind,
    roots: deputyWorkspace(dirsWithAddedFolders(undefined)).workspaceDirs,
  };
  if (builtinIsOn(facts.builtin, "protect-policy-files")) {
    const hit = policyFileHit({
      ...target,
      ...(isMcp ? { mcp: { readonly: !!facts.tool?.readonly } } : {}),
    });
    if (hit) return hit.path;
  }
  return findProtected({
    ...target,
    skip: protectionsWithCheckOff({ builtin: facts.builtin }),
  })?.path;
}

/**
 * Why "always allow" is not offered for this call: it touches a protected
 * path, which asks every time whatever the allow list says.
 */
export function protectedNoAlways(
  facts: ProtectedTargetFacts,
): string | undefined {
  let path: string | undefined;
  try {
    path = protectedTarget(facts);
  } catch {
    return "Whether this touches a protected path could not be checked. Press Continue to allow this one call.";
  }
  return path === undefined
    ? undefined
    : `${path} is protected, so it asks every time and no allow rule stops that. Press Continue to allow this one call.`;
}
