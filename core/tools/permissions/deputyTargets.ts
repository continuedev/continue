import { COMMAND_LIMITS } from "./commandLimits";
import { schemaReader } from "./mcpPathSchema";
import { fileToolTarget } from "./protectedCall";

/**
 * The paths a tool call names, for the confused-deputy rule (deputyCall.ts).
 *
 * - The built-in read, list and write tools: the path argument.
 * - `grep_search` with a `path` (the CLI's Search tool), and `file_glob_search`,
 *   whose pattern can begin with a path (`/etc/**`, `../../**`): the literal
 *   part before the first wildcard.
 * - An MCP tool: every string argument whose name says it is a path (`path`,
 *   `file_path`, `directory`, `uri`, `destination`...) and the strings in an
 *   array under such a name (at any nesting), and any string the tool's own JSON schema
 *   calls a path (`format: uri`, a path in its description), wherever the
 *   schema says so (mcpPathSchema.ts `schemaReader`). The tool's own
 *   `readonly` hint does not matter: a read is as much a leak as a write is
 *   a change. An argument with another name and no such schema evidence is
 *   not read.
 */

const GLOB_CHARS = /[*?[\]{}!()]/;

/** `/etc/**` is `/etc/`; `**` and `*.ts` have no literal part; `src/**` is `src/`. */
export function literalPrefix(pattern: string): string | undefined {
  const norm = pattern.trim().replace(/\\/g, "/");
  const segs = norm.split("/");
  const keep: string[] = [];
  for (const [i, seg] of segs.entries()) {
    if (i === segs.length - 1 || GLOB_CHARS.test(seg)) break;
    keep.push(seg);
  }
  const prefix = keep.join("/");
  if (prefix === "" && !norm.startsWith("/")) return undefined;
  return prefix === "" ? "/" : prefix;
}

const PATH_KEY =
  /(^|_|-)(path|paths|file|files|filepath|filepaths|filename|dir|dirs|dirpath|directory|folder|uri|src|source|dest|destination|target|cwd|root)$/i;

/** A segment of dots and spaces that is neither `.` nor `..` (`...`, `. .`, `.. `) */
const isOddDots = (seg: string) =>
  seg !== "." && seg !== ".." && /^[. ]*\.[. ]*$/.test(seg);

const urlShapeSegments = (value: string) => value.split(/[\\/]+/);

/**
 * Text shaped like a URL (`ab://`, `http://`), read as the relative path it
 * also is: the first folder is `ab:`, and each `..` cancels the folder before
 * it. When the `..` cancel that first folder the text names a file as any
 * relative path does, and this is that path with the cancelled parts taken
 * out (`ab://../../x` is `../x`). Undefined while it stays under its first
 * folder, as a real URL does. `odd` says what a segment of other dots and
 * spaces (`...`, `. .`) is read as.
 */
function relativePathInUrlShape(
  value: string,
  odd: "name" | "nothing" | "climb",
): string | undefined {
  const kept: string[] = [];
  let climbed = 0;
  let leftFirst = false;
  for (const seg of urlShapeSegments(value)) {
    if (seg === "" || seg === ".") continue;
    const isOdd = isOddDots(seg);
    if (isOdd && odd === "nothing") continue;
    if (seg !== ".." && !(isOdd && odd === "climb")) kept.push(seg);
    else if (kept.length > 0) {
      kept.pop();
      if (kept.length === 0) leftFirst = true;
    } else climbed++;
  }
  if (!leftFirst && climbed === 0) return undefined;
  return [...Array<string>(climbed).fill(".."), ...kept].join("/") || ".";
}

/**
 * The paths a string argument names: none, or one, or the readings of a
 * value whose meaning depends on where it is opened. A URL that is not a file
 * URI is not a path, unless it is only shaped like one
 * (`relativePathInUrlShape`).
 *
 * Only a segment that is exactly `..` climbs for POSIX and for
 * `path.resolve`, where `...` and `. .` are ordinary names: that reading
 * comes first. Windows drops a trailing dot or space from a name, so there
 * such a segment may be nothing or a `..`, and those readings are judged too.
 * A value judged by one reading alone was placed in the wrong folder by the
 * other.
 */
function pathsOf(value: string): string[] {
  if (!value.trim()) return [];
  if (!/^[a-z][a-z0-9+.-]+:\/\//i.test(value) || /^file:/i.test(value)) {
    return [value];
  }
  const readings = urlShapeSegments(value).some(isOddDots)
    ? (["name", "nothing", "climb"] as const)
    : (["name"] as const);
  const paths = new Set<string>();
  for (const odd of readings) {
    const path = relativePathInUrlShape(value, odd);
    if (path !== undefined) paths.add(path);
  }
  return [...paths];
}

/** What `mcpPaths` read, and what it had to leave unread. */
interface McpPaths {
  paths: string[];
  /** Set when part of the arguments was not examined: what, in words */
  unexamined?: string;
}

/**
 * The path arguments of an MCP call: a string under a path-like name or one
 * the tool's schema calls a path (mcpPathSchema.ts), and the strings of an
 * array under such a name, however deeply the arrays and objects are nested.
 *
 * Every value is visited. The only bounds are on total work
 * (`COMMAND_LIMITS.mcpArgNodes` values, `mcpArgPaths` different paths,
 * `mcpSchemaAlternatives` schemas for one argument), and a call past any of
 * them is reported as `unexamined`, which deputyCall.ts treats as it treats a
 * path outside the workspace. Nothing is skipped without saying so.
 */
function mcpPaths(
  args: Record<string, unknown>,
  schema?: Record<string, unknown>,
): McpPaths {
  const paths = new Set<string>();
  let visited = 0;
  let unexamined: string | undefined;
  const reader = schemaReader(schema);
  // [an object or array, its schema, whether its own strings are under a path name]
  const stack: [object, unknown, boolean][] = [[args, schema, false]];
  const visit = (v: unknown, node: unknown, named: boolean): boolean => {
    if (++visited > COMMAND_LIMITS.mcpArgNodes) {
      unexamined = `more than ${COMMAND_LIMITS.mcpArgNodes} values`;
      return false;
    }
    if (typeof v === "string") {
      for (const path of named ? pathsOf(v) : []) {
        if (paths.has(path)) continue;
        if (paths.size >= COMMAND_LIMITS.mcpArgPaths) {
          unexamined = `more than ${COMMAND_LIMITS.mcpArgPaths} different paths`;
          return false;
        }
        paths.add(path);
      }
    } else if (v && typeof v === "object") {
      stack.push([v, node, named]);
    }
    return true;
  };
  // Once the call is known to ask, nothing read after it changes the answer.
  const decided = () => unexamined !== undefined || !!reader.unfollowed;
  while (stack.length > 0 && !decided()) {
    const [value, node, named] = stack.pop()!;
    if (Array.isArray(value)) {
      // The strings of an array under a path name are paths, at any nesting,
      // and so are those of an array whose schema calls its items paths.
      for (let i = 0; i < value.length; i++) {
        const item = reader.item(node, i);
        const isPath = named || reader.saysPath(item);
        if (reader.unfollowed || !visit(value[i], item, isPath)) break;
      }
      continue;
    }
    for (const key in value) {
      if (!Object.prototype.hasOwnProperty.call(value, key)) continue;
      const property = reader.property(node, key);
      const v = (value as Record<string, unknown>)[key];
      const isPath =
        PATH_KEY.test(key) ||
        reader.saysPath(property) ||
        // A string where the schema describes an array of paths
        (typeof v === "string" && reader.saysPath(reader.item(property, 0)));
      if (reader.unfollowed || !visit(v, property, isPath)) break;
    }
  }
  return { paths: [...paths], unexamined: unexamined ?? reader.unfollowed };
}

export interface DeputyTargets {
  paths: string[];
  /** One built-in file tool path: the tool's own resolution applies to it. */
  single: boolean;
  /** The tool names no path itself (read_currently_open_file). */
  fromResolved?: boolean;
  /**
   * Part of an MCP call's arguments was not examined, and this says what. It
   * may name any path, so the call is judged as one that leaves the workspace.
   */
  unexamined?: string;
}

export function deputyTargets(
  toolName: string,
  parsedArgs: Record<string, unknown>,
  isMcp: boolean,
  schema?: Record<string, unknown>,
): DeputyTargets | undefined {
  if (isMcp) return { ...mcpPaths(parsedArgs, schema), single: false };
  const target = fileToolTarget(toolName, parsedArgs);
  if (target) {
    return target.path
      ? { paths: [target.path], single: true }
      : { paths: [], single: true, fromResolved: true };
  }
  const str = (v: unknown) => (typeof v === "string" ? v : undefined);
  if (toolName === "grep_search") {
    const p = str(parsedArgs.path) ?? str(parsedArgs.dirPath);
    return p ? { paths: [p], single: true } : undefined;
  }
  if (toolName === "file_glob_search") {
    const prefix = str(parsedArgs.pattern)
      ? literalPrefix(str(parsedArgs.pattern)!)
      : undefined;
    return prefix ? { paths: [prefix], single: true } : undefined;
  }
  return undefined;
}
