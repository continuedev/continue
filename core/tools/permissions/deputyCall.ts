import * as os from "node:os";
import { builtinRuleOn, type BuiltinRuleId } from "./policy";
import type { ProtectedHit } from "./protected";
import { COMMAND_LIMITS } from "./commandLimits";
import { deputyTargets } from "./deputyTargets";
import {
  deputyPathHit,
  hostFlavor,
  type DeputyHit,
  type PathFlavor,
} from "./deputyPaths";
import { newLinkWalk, type LinkWalk } from "./linkWalk";
import { globalDirsFor } from "./selfProtect";

export interface DeputyCallInput {
  toolName: string;
  parsedArgs: Record<string, unknown>;
  /** What the tool resolved: the real path and whether it is in a workspace folder. */
  resolved?: { path?: string; withinWorkspace?: boolean };
  cwd?: string;
  approval?: { builtin?: Partial<Record<BuiltinRuleId, boolean>> };
  flavor?: PathFlavor;
  home?: string;
  /** An MCP tool: its path-named arguments are judged */
  mcp?: boolean;
  /** The MCP tool's JSON schema (`inputSchema`): a string it calls a path is judged too */
  schema?: Record<string, unknown>;
  /** Every workspace folder as a path; a path in any of them is inside */
  workspaceDirs?: readonly string[];
  /**
   * Follows links for an MCP path argument and says whether the real path is
   * inside a workspace folder. Supplied only where the host is local
   * (realPath.ts); without it MCP paths are judged as written. `walk` is one
   * record for all the paths of this call: the resolver marks it `spent` when
   * it stops following, and the call then asks.
   */
  resolvePath?: (
    raw: string,
    walk?: LinkWalk,
  ) => { path: string; withinWorkspace: boolean } | undefined;
}

/**
 * The confused-deputy check for one tool call (deputyPaths.ts): the built-in
 * file, list and search tools and the path arguments of MCP tools. Every kind
 * of hit has a switch, and the person's own `builtin` settings are the only
 * thing that reaches past it:
 * - `ask-outside-paths`: a path outside the workspace, or in another account's home
 * - `protect-network-paths`: a UNC path or a file URI on another host
 * - `ask-odd-paths`: a device name, an alternate data stream, a trailing dot
 *   or space, an 8.3 short name
 * - `protect-policy-files`: the global configuration folder
 */
export function deputyCallHit(
  input: DeputyCallInput,
): ProtectedHit | undefined {
  const targets = deputyTargets(
    input.toolName,
    input.parsedArgs,
    input.mcp === true,
    input.schema,
  );
  if (!targets) return undefined;
  // read_currently_open_file names no path: judge the one it resolved.
  const paths = targets.fromResolved
    ? input.resolved?.path
      ? [input.resolved.path]
      : []
    : targets.paths;
  const home = input.home ?? os.homedir();
  const on = (id: BuiltinRuleId) => builtinRuleOn(input.approval as never, id);
  const base = {
    flavor: input.flavor ?? hostFlavor(),
    home,
    cwd: input.cwd,
    // An MCP server resolves a relative name against its own directory.
    mayMove: input.mcp,
    roots: input.workspaceDirs,
    globalDirs: globalDirsFor(home),
    // With the network check off a UNC path is still somewhere: it asks when that is outside the workspace.
    off: on("protect-network-paths") ? [] : (["network"] as const),
  };
  const walk = newLinkWalk();
  for (const raw of paths) {
    const followed =
      input.mcp && !targets.single && !walk.spent
        ? input.resolvePath?.(raw, walk)
        : undefined;
    const hit: DeputyHit | undefined =
      // The real path first, then the path as written: a link can only add a
      // reason to ask, never remove the one the text gives.
      (followed
        ? deputyPathHit({
            ...base,
            raw,
            resolved: followed.path,
            withinWorkspace: followed.withinWorkspace,
          })
        : undefined) ??
      deputyPathHit({
        ...base,
        raw,
        resolved: targets.single ? input.resolved?.path : undefined,
        withinWorkspace: targets.single
          ? input.resolved?.withinWorkspace
          : undefined,
      });
    if (!hit) continue;
    if ((hit.why === "device" || hit.why === "alias") && !on("ask-odd-paths")) {
      continue;
    }
    if (hit.why === "own-config" && !on("protect-policy-files")) continue;
    if (
      (hit.why === "outside-workspace" || hit.why === "other-account") &&
      !on("ask-outside-paths")
    ) {
      continue;
    }
    return { kind: hit.kind, path: hit.path };
  }
  // What was not examined may name any of these places, so it is a hit while
  // any of their checks is on. It comes after the paths that were read: a
  // path that can be named is the better thing to tell the person.
  // A path whose links were not followed was judged as written only, and a
  // link can leave the workspace from a path that is written inside it.
  const unexamined =
    targets.unexamined ??
    (walk.spent
      ? `paths that take more than ${COMMAND_LIMITS.mcpArgDiskReads} looks at the disk to follow`
      : undefined);
  if (unexamined && DEPUTY_RULES.some(on)) {
    return { kind: "file-deputy", path: unexaminedText(unexamined) };
  }
  return undefined;
}

const DEPUTY_RULES: BuiltinRuleId[] = [
  "ask-outside-paths",
  "protect-network-paths",
  "ask-odd-paths",
  "protect-policy-files",
];

/** The hit's text for arguments past what is read; `what` names the bound passed. */
export function unexaminedText(what: string): string {
  return `arguments that were not all examined (the call holds ${what}), which may name a path outside the workspace`;
}
