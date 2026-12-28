import * as fs from "node:fs";
import * as os from "node:os";
import * as nodePath from "node:path";
import { pathToFileURL } from "node:url";
import { COMMAND_LIMITS } from "./commandLimits";
import { deputyTargets } from "./deputyTargets";
import { newLinkWalk, type LinkWalk } from "./linkWalk";

/**
 * Where a path a tool names really lands, for a caller that has no IDE to
 * resolve it (the CLI). Symlinks and junctions are followed; a file that does
 * not exist yet is judged by its nearest existing parent, so a new file under
 * a link that leaves the workspace is caught. Host file system, host path
 * rules: this is the one place the deputy rule touches the disk.
 */
export interface RealPath {
  uri: string;
  displayPath: string;
  isAbsolute: boolean;
  isWithinWorkspace: boolean;
}

/** Counts one look at the disk, or marks the walk `spent` when none is left. */
function canRead(walk: LinkWalk): boolean {
  if (walk.reads >= COMMAND_LIMITS.mcpArgDiskReads) walk.spent = true;
  else walk.reads++;
  return !walk.spent;
}

/** Links followed one after another before a chain is given up as too long */
const LINK_HOPS = 16;

/** What following one path met, beside the walk its tool call shares */
interface Trail {
  /** Set when a chain of links was longer than `LINK_HOPS`: it has no answer */
  cut?: boolean;
}

/**
 * A path with its links followed. A link whose target does not exist (a
 * dangling link) is followed to where the target would be, so a write through
 * it is judged where it would create the file; a missing file is judged by
 * its nearest existing parent. `hops` bounds a loop of links: a chain longer
 * than `LINK_HOPS` sets `trail.cut`, and the answer is then not a real path.
 *
 * `walk` remembers every path followed for one tool call, so a folder many
 * paths share is read once, and counts the looks at the disk. Past
 * `COMMAND_LIMITS.mcpArgDiskReads` it is `spent`: the answer is then not a
 * real path either. Nothing is remembered from a walk that is spent or a
 * trail that is cut, so an answer that was not reached is never given to a
 * later path, and the caller must not use one.
 */
function real(p: string, walk: LinkWalk, trail: Trail, hops = 0): string {
  /** The paths that did not resolve, from `p` up to the first that did */
  const missing: string[] = [];
  const remember = (from: string, to: string) => {
    if (!walk.spent && !trail.cut) walk.seen.set(from, to);
  };
  let at = p;
  for (;;) {
    const known = walk.seen.get(at);
    if (known !== undefined) {
      at = known;
      break;
    }
    const asked = at;
    if (!canRead(walk)) break;
    try {
      at = fs.realpathSync.native(asked);
      walk.seen.set(asked, at);
      break;
    } catch {
      // Missing, or a link to nothing: look at what it is, then at its parent.
    }
    if (!canRead(walk)) break;
    let isLink = false;
    try {
      isLink = !!fs
        .lstatSync(asked, { throwIfNoEntry: false })
        ?.isSymbolicLink();
    } catch {
      // Not readable: fall back to the parent.
    }
    if (isLink && hops >= LINK_HOPS) {
      trail.cut = true;
      break;
    }
    if (isLink) {
      try {
        const target = nodePath.resolve(
          real(nodePath.dirname(asked), walk, trail, hops + 1),
          fs.readlinkSync(asked),
        );
        at = real(target, walk, trail, hops + 1);
        remember(asked, at);
        break;
      } catch {
        // A link that cannot be read: fall back to the parent.
      }
    }
    const parent = nodePath.dirname(asked);
    if (parent === asked) break;
    missing.push(asked);
    at = parent;
  }
  for (let i = missing.length - 1; i >= 0; i--) {
    at = nodePath.join(at, nodePath.basename(missing[i]));
    remember(missing[i], at);
  }
  return at;
}

function inside(child: string, root: string): boolean {
  const rel = nodePath.relative(root, child);
  return rel === "" || (!rel.startsWith("..") && !nodePath.isAbsolute(rel));
}

/** `\\localhost\C$\x`, the admin share of this computer, is `C:\x`. */
const LOCAL_ADMIN_SHARE =
  /^[\\/]{2}(?:localhost|127\.0\.0\.1)[\\/]([a-zA-Z])\$(?:[\\/]|$)/i;

/**
 * A workspace folder written as a drive alone (`D:`) is the drive. Node reads
 * it as the folder the process is in on that drive.
 */
const wholeDrive = (dir: string) =>
  process.platform === "win32" && /^[a-zA-Z]:$/.test(dir.trim())
    ? `${dir.trim()}\\`
    : dir;

/** What `followedPath` found: the answer for a tool, and the path itself. */
interface Followed {
  real: RealPath;
  /** The path followed, never read back from `real.uri`: a UNC path to `localhost` has no way back */
  path: string;
}

/**
 * `raw` followed, whether or not it could be followed to its end. A path that
 * was not (the walk is `spent`, or a chain of links was cut short) has no real
 * path to compare, so it is not within the workspace: the same answer as for
 * a path that leaves it.
 */
function followedPath(
  raw: string,
  folder: string,
  home: string,
  otherRoots: readonly string[],
  walk: LinkWalk,
): Followed | undefined {
  const cwd = wholeDrive(folder);
  const text = raw.trim();
  if (!text) return undefined;
  let candidate = text;
  if (/^file:\/\//i.test(text)) {
    try {
      candidate = new URL(text).pathname;
      if (process.platform === "win32") candidate = candidate.slice(1);
      candidate = decodeURIComponent(candidate);
    } catch {
      return undefined;
    }
  } else if (text === "~" || /^~[\\/]/.test(text)) {
    candidate = nodePath.join(home, text.slice(1));
  }
  if (process.platform === "win32") {
    candidate = candidate.replace(LOCAL_ADMIN_SHARE, "$1:\\");
  }
  const abs = nodePath.resolve(cwd, candidate);
  const trail: Trail = {};
  const target = real(abs, walk, trail);
  // Each folder has its own trail: one cut short is not remembered, the rest are.
  const roots = [cwd, ...otherRoots].map((r) => {
    const rootTrail: Trail = {};
    const root = real(nodePath.resolve(wholeDrive(r)), walk, rootTrail);
    return rootTrail.cut ? undefined : root;
  });
  const toTheEnd = !walk.spent && !trail.cut;
  const fold = (s: string) =>
    process.platform === "win32" ? s.toLowerCase() : s;
  const path = toTheEnd ? target : abs;
  return {
    path,
    real: {
      uri: pathToFileURL(path).href,
      displayPath: raw,
      isAbsolute: nodePath.isAbsolute(candidate),
      isWithinWorkspace:
        toTheEnd &&
        roots.some((r) => r !== undefined && inside(fold(target), fold(r))),
    },
  };
}

/**
 * The real path of `raw`. Undefined once `walk` is `spent`: the caller that
 * shares one walk between the paths of a call reads `walk.spent` for that
 * (deputyCall.ts). A chain of links too long to follow is not within the
 * workspace.
 */
export function resolveRealPath(
  raw: string,
  cwd: string,
  home: string = os.homedir(),
  otherRoots: readonly string[] = [],
  walk: LinkWalk = newLinkWalk(),
): RealPath | undefined {
  const followed = followedPath(raw, cwd, home, otherRoots, walk);
  // Not followed to the end: there is no real path to give.
  return walk.spent ? undefined : followed?.real;
}

/**
 * `processedArgs` for a built-in file, list or search call: what the IDE's
 * `preprocessArgs` would put there. Undefined for a call that names no path.
 * A path whose links could not all be followed is reported as not within the
 * workspace, never left to the text of the path.
 */
export function processedPathArgs(
  toolName: string,
  parsedArgs: Record<string, unknown>,
  cwd: string,
): { resolvedPath: RealPath } | undefined {
  const targets = deputyTargets(toolName, parsedArgs, false);
  if (!targets?.single || targets.paths.length !== 1) return undefined;
  // One path and no walk to share: a path not followed to its end is given
  // as not within the workspace, so the call asks as for a path outside it.
  const resolved = followedPath(
    targets.paths[0],
    cwd,
    os.homedir(),
    [],
    newLinkWalk(),
  );
  return resolved ? { resolvedPath: resolved.real } : undefined;
}

/**
 * The link-following resolver for MCP path arguments (deputyCall `resolvePath`),
 * for a host whose workspace folders are local paths. Undefined when there are
 * none, so a remote workspace is judged as written. `walk` is the caller's
 * record for one tool call: what it has read is not read again, and once it
 * has read `COMMAND_LIMITS.mcpArgDiskReads` times it is `spent` and no further
 * path is followed, which the caller must treat as a path it did not examine.
 */
export function localLinkResolver(
  workspaceDirs: readonly string[],
  home: string = os.homedir(),
):
  | ((
      raw: string,
      walk?: LinkWalk,
    ) => { path: string; withinWorkspace: boolean } | undefined)
  | undefined {
  const [first, ...rest] = workspaceDirs;
  if (!first) return undefined;
  return (raw, walk = newLinkWalk()) => {
    const r = followedPath(raw, first, home, rest, walk);
    // Not followed to the end: there is no real path to give.
    return r && !walk.spent
      ? { path: r.path, withinWorkspace: r.real.isWithinWorkspace }
      : undefined;
  };
}
