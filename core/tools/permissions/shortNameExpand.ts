import * as fs from "node:fs";
import { hasWindowsShortName, isWindowsShortName } from "./protectedPaths";

/**
 * The long form of a Windows path that holds 8.3 short names
 * (`C:/Users/RUNNER~1/AppData` is `C:/Users/runneradmin/AppData`), so a path
 * is judged under one spelling whichever one it was written in.
 *
 * Only a segment that looks like a short name is looked up, and only its own
 * name is replaced: links are not followed here (realPath.ts does that, for
 * the callers that want it). `unresolved` is true when a segment that looks
 * like a short name could not be looked up, so the caller keeps treating the
 * path as another spelling of a file it cannot name:
 * - the segment, or a folder before it, does not exist or cannot be read
 * - the segment is a link, whose own long name the file system does not give
 * - the path is not a drive path (`C:/...`), or this is not Windows, or there
 *   is no file system at all (the chat webview)
 *
 * A folder really called `BACKUP~1` is its own long name and is resolved.
 */
export interface ExpandedPath {
  /** Forward slashes; the input when nothing was replaced. */
  path: string;
  unresolved: boolean;
}

export interface ShortNameFs {
  platform: string;
  lstatSync: (p: string) => { isSymbolicLink(): boolean };
  realpathNative: (p: string) => string;
}

/**
 * The host's file system, or undefined where there is none. The chat webview
 * is a browser build in which `fs` is an empty module and `process` may not
 * exist: nothing is called there, and every short name stays unresolved.
 */
export function shortNameFsOf(
  fsModule: Partial<Pick<typeof fs, "lstatSync" | "realpathSync">>,
  proc: { platform?: string } | undefined,
): ShortNameFs | undefined {
  const native = fsModule.realpathSync?.native;
  const lstatSync = fsModule.lstatSync;
  if (typeof native !== "function" || typeof lstatSync !== "function") {
    return undefined;
  }
  if (!proc?.platform) return undefined;
  return { platform: proc.platform, lstatSync, realpathNative: native };
}

function hostFs(): ShortNameFs | undefined {
  return shortNameFsOf(
    fs,
    typeof process === "undefined" ? undefined : process,
  );
}

/** The last segment of a path with either slash. */
function lastSegment(p: string): string {
  const parts = p.split(/[\\/]/).filter((s) => s !== "");
  return parts[parts.length - 1] ?? "";
}

export function expandWindowsShortNames(
  raw: string,
  host: ShortNameFs | undefined = hostFs(),
): ExpandedPath {
  const path = raw.replace(/\\/g, "/");
  if (!hasWindowsShortName(path)) return { path, unresolved: false };
  if (host?.platform !== "win32" || !/^[a-zA-Z]:\//.test(path)) {
    return { path, unresolved: true };
  }
  const segs = path.split("/");
  const out = [segs[0]];
  let unresolved = false;
  let gone = false;
  for (const seg of segs.slice(1)) {
    if (!isWindowsShortName(seg)) {
      out.push(seg);
      continue;
    }
    if (gone) {
      unresolved = true;
      out.push(seg);
      continue;
    }
    const prefix = [...out, seg].join("/");
    try {
      if (host.lstatSync(prefix).isSymbolicLink()) {
        unresolved = true;
        out.push(seg);
        continue;
      }
      const long = lastSegment(host.realpathNative(prefix));
      out.push(long || seg);
      if (!long) unresolved = true;
    } catch {
      // Missing or unreadable: nothing after it can be looked up either.
      unresolved = true;
      gone = true;
      out.push(seg);
    }
  }
  return { path: out.join("/"), unresolved };
}
