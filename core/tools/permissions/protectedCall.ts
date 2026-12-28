import * as os from "node:os";
import type { ShellKind } from "../../util/shell";
import { commandCandidateSet } from "./candidates";
import { programGate, TOO_LARGE } from "./candidateStore";
import { fetchAndRunHit } from "./fetchAndRun";
import { ProtectedHit, ProtectedKind, protectedPathHit } from "./protected";
import {
  credentialCommandLabel,
  isNetworkPath,
  jqEnvironmentLabel,
  mayPrintSecret,
  secretWordLabel,
} from "./secretCommands";

const SECRET_GATE = programGate(mayPrintSecret);

const strip = (s: string) =>
  s.replace(/^[<>&|]+/, "").replace(/^['"]+|['"]+$/g, "");

/** Words of a command, per candidate, so a command name knows whether it has arguments. */
export function wordsOf(candidates: string[]): string[][] {
  return candidates.map((c) => c.split(/\s+/).map(strip).filter(Boolean));
}

/** The words of a command worth testing as paths: quotes, redirects and `--opt=` stripped. */
export function pathWords(candidates: string[]): string[] {
  const words = new Set<string>();
  for (const list of wordsOf(candidates)) {
    for (const w of list) {
      words.add(w);
      const eq = w.indexOf("=");
      if (eq > 0 && eq < w.length - 1) words.add(strip(w.slice(eq + 1)));
    }
  }
  return [...words];
}

// A value attached to an option or assignment (`--path=`, `/p:Dir=`, `X=`) or
// to a PowerShell parameter (`-Path:`). Not any `=`: `s/a=//;s/b//` is sed text.
const ATTACHED_VALUE = [
  /^(?:--?|\/)?[\w$.:-]+=(.+)$/,
  /^[-\u2013-\u2015][A-Za-z_][\w-]*:(.+)$/,
];

// A PowerShell subexpression, which prints part of a host: `$(hostname)`
const SUBEXPRESSION = String.raw`\$\((?:[^()]|\([^()]*\))*\)`;
const HOST_PART = String.raw`[\p{L}\p{N}_.$%@:-]|\$\{\w+\}`;

// A host, not regex text: `\\d+\.` and `\\s*` name no computer
const UNC_HOST = new RegExp(
  String.raw`^(?:(?:\\\\|//)(?:\?|(?:${HOST_PART}|${SUBEXPRESSION})+)[\\/]|/net/)`,
  "u",
);
// A subexpression holding a space ends the word before the host does
const UNC_HOST_CUT = new RegExp(
  String.raw`^(?:\\\\|//)(?:${HOST_PART})*\$\([^)]+$`,
  "u",
);

/**
 * The network path a command names, if any. The raw text is read first: a POSIX
 * reading unescapes `\\host` to `\host`. Then the candidate words, where a
 * curly-quoted path has lost its quotes, and attached option values. Those are
 * derived readings, so their host must also look like a host.
 */
function networkWord(command: string, list: string[]): string | undefined {
  const raw = command.split(/\s+/).find(isNetworkPath);
  if (raw) return strip(raw);
  for (const word of wordsOf(list).flat()) {
    const values = ATTACHED_VALUE.map((re) => re.exec(word)?.[1]);
    for (const value of [word, ...values]) {
      if (value === undefined) continue;
      const path = strip(value);
      if (isNetworkPath(path) && UNC_HOST.test(path)) return path;
      if (UNC_HOST_CUT.test(path)) return path;
    }
  }
  return undefined;
}

/**
 * Does a command mention a protected path anywhere in its words? Over-matches
 * on purpose, like deny rules: `echo .env` asks. A command can use a path in
 * ways this cannot see (a variable, a glob, `cd` then a bare name), so this
 * is a guard against accidents, not a sandbox.
 *
 * It also catches commands that print credentials without naming a file
 * (`printenv`, `echo $AWS_SECRET_ACCESS_KEY`, `dir env:`) and network paths
 * (`\\host\share`), which contact another computer.
 */
export function protectedCommandHit(
  command: string,
  home: string = os.homedir(),
  /** Kinds the person switched off (built-in rules by id) */
  skip: readonly ProtectedKind[] = [],
  /** Directory the command runs in, so a relative path can be recognised. */
  cwd?: string,
  /** The shell that runs it; unknown reads the command under every grammar */
  shell?: ShellKind,
  /** The workspace folders the session was opened on, never the command's cwd */
  roots?: readonly string[],
): ProtectedHit | undefined {
  // First, so Automatic can refuse it whatever else the command touches
  if (!skip.includes("fetch-and-run") && fetchAndRunHit(command)) {
    return { kind: "fetch-and-run", path: "a download that is then run" };
  }
  const { list, heads, truncated, tooLarge } = commandCandidateSet(
    command,
    shell,
    SECRET_GATE,
  );
  // Part of the command was not read. A protected path or a secret in it would
  // otherwise look safe, so the command asks.
  const unchecked = (["secret", "config", "network"] as ProtectedKind[]).find(
    (k) => !skip.includes(k),
  );
  if (tooLarge && unchecked) {
    return { kind: unchecked, path: TOO_LARGE, tooLarge };
  }
  if (truncated && !skip.includes("secret")) {
    return { kind: "secret", path: "code the command does not show" };
  }
  const pathKinds = (["secret", "config"] as ProtectedKind[]).filter(
    (k) => !skip.includes(k),
  );
  for (const word of pathWords([...list, ...heads])) {
    const hit = pathKinds.length
      ? protectedPathHit(word, pathKinds, home, cwd, roots, true)
      : undefined;
    if (hit) return hit;
  }
  const network = skip.includes("network")
    ? undefined
    : networkWord(command, [...list, ...heads]);
  if (network) return { kind: "network", path: network };
  for (const words of skip.includes("secret") ? [] : wordsOf(list)) {
    const jq = jqEnvironmentLabel(words) ?? credentialCommandLabel(words);
    if (jq) return { kind: "secret", path: jq };
    for (let i = 0; i < words.length; i++) {
      const label = secretWordLabel(
        words[i],
        i === 0,
        words.length > 1,
        i > 0 ? words[i - 1] : undefined,
      );
      if (label) return { kind: "secret", path: label };
    }
  }
  return undefined;
}

const READ_TOOLS = new Set([
  "read_file",
  "read_file_range",
  "read_currently_open_file",
]);
const LIST_TOOLS = new Set(["ls", "view_subdirectory"]);
const WRITE_TOOLS = new Set([
  "create_new_file",
  "edit_existing_file",
  "single_find_and_replace",
  "multi_edit",
]);

/** The path a built-in file tool names, and whether it only reads. */
export function fileToolTarget(
  toolName: string,
  parsedArgs: Record<string, unknown>,
): { path: string | undefined; reads: boolean } | undefined {
  const str = (v: unknown) => (typeof v === "string" ? v : undefined);
  if (READ_TOOLS.has(toolName)) {
    return { path: str(parsedArgs.filepath), reads: true };
  }
  if (LIST_TOOLS.has(toolName)) {
    const dir = str(parsedArgs.dirPath) ?? str(parsedArgs.directory_path);
    return { path: dir, reads: true };
  }
  if (WRITE_TOOLS.has(toolName)) {
    return { path: str(parsedArgs.filepath), reads: false };
  }
  return undefined;
}

/** Does this tool call touch a protected path? Checks the written path and the resolved one. */
export function findProtected(args: {
  toolName: string;
  parsedArgs: Record<string, unknown>;
  resolvedPath?: string;
  home?: string;
  /** Directory the call runs in. Relative paths are resolved against it. */
  cwd?: string;
  /** Kinds the person switched off (built-in rules by id) */
  skip?: readonly ProtectedKind[];
  /** The shell that runs a terminal command */
  shell?: ShellKind;
  /** The workspace folders the session was opened on (never a model-chosen cwd) */
  roots?: readonly string[];
}): ProtectedHit | undefined {
  const { toolName, parsedArgs, resolvedPath } = args;
  const home = args.home ?? os.homedir();
  const str = (v: unknown) => (typeof v === "string" ? v : undefined);

  if (toolName === "run_terminal_command") {
    const command = str(parsedArgs.command);
    return command
      ? protectedCommandHit(
          command,
          home,
          args.skip,
          args.cwd,
          args.shell,
          args.roots,
        )
      : undefined;
  }

  let kinds: ProtectedKind[];
  let written: string | undefined;
  if (READ_TOOLS.has(toolName)) {
    kinds = ["secret"];
    written = str(parsedArgs.filepath);
  } else if (LIST_TOOLS.has(toolName)) {
    kinds = ["secret"];
    written = str(parsedArgs.dirPath) ?? str(parsedArgs.directory_path);
  } else if (WRITE_TOOLS.has(toolName)) {
    kinds = ["secret", "config"];
    written = str(parsedArgs.filepath);
  } else {
    return undefined;
  }
  kinds = kinds.filter((k) => !args.skip?.includes(k));
  if (kinds.length === 0) return undefined;
  return (
    protectedPathHit(written, kinds, home, args.cwd, args.roots) ??
    protectedPathHit(resolvedPath, kinds, home, args.cwd, args.roots)
  );
}
