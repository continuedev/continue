import type { ShellKind } from "../../util/shell";
import { canonicalCmdlet } from "./powershell";
import { dequote } from "./shellWords";

/**
 * What a copy, move or link writes: its destination, never a source it only
 * reads (a move also removes its sources). A destination may be a folder
 * whatever its name looks like, so each source's name in it counts too.
 */
export interface WrittenPath {
  path: string;
  /** Set when `path` is written only if this destination is a folder */
  ifFolder?: string;
}

type Kind = "copy" | "move" | "link" | "install" | "xcopy" | "robocopy";

const KINDS: Record<string, Kind> = {
  cp: "copy",
  cpi: "copy",
  copy: "copy",
  "copy-item": "copy",
  mv: "move",
  mi: "move",
  move: "move",
  "move-item": "move",
  ln: "link",
  install: "install",
  xcopy: "xcopy",
  robocopy: "robocopy",
};

/** The programs whose options are POSIX ones outside PowerShell and cmd. */
const POSIX_PROGRAMS = new Set(["cp", "mv", "ln", "install"]);

/** Does `-word` name a parameter of `list`, by a prefix of at least its length? */
export function matchesParameter(
  word: string,
  list: readonly [string, number][],
): boolean {
  const name = word.replace(/^-/, "").replace(/:.*$/s, "").toLowerCase();
  return list.some(
    ([full, min]) => name.length >= min && full.startsWith(name),
  );
}

interface Operands {
  sources: string[];
  /** The destination named by an option */
  named?: string;
  /** The named destination can only be a folder (`-t dir`) */
  folder?: boolean;
  /** Every operand is created (`install -d`) */
  all?: boolean;
}

/** `cp`, `mv`, `ln` and `install` options, with `-t dir` in every spelling. */
function posixOperands(kind: Kind, args: string[]): Operands {
  const withValue = kind === "install" ? "Smog" : "S";
  const out: Operands = { sources: [] };
  for (let i = 0; i < args.length; i++) {
    const w = args[i];
    if (w === "--") {
      out.sources.push(...args.slice(i + 1).map(dequote));
      break;
    }
    if (w.startsWith("--")) {
      const [flag, attached] = w.split(/=(.*)/s);
      if (flag === "--target-directory") {
        const value = attached ?? args[++i];
        if (value) Object.assign(out, { named: dequote(value), folder: true });
      } else if (attached === undefined) {
        if (/^--(?:suffix|mode|owner|group)$/.test(flag)) i++;
      }
    } else if (w.startsWith("-") && w.length > 1) {
      for (let j = 1; j < w.length; j++) {
        const rest = w.slice(j + 1);
        if (w[j] === "t") {
          const value = rest || args[++i];
          if (value) {
            Object.assign(out, { named: dequote(value), folder: true });
          }
          break;
        }
        if (kind === "install" && w[j] === "d") out.all = true;
        if (withValue.includes(w[j])) {
          if (!rest) i++;
          break;
        }
      }
    } else {
      out.sources.push(dequote(w));
    }
  }
  return out;
}

/** `Copy-Item` and `Move-Item`: named or positional paths, lists joined by `,`. */
function cmdletOperands(args: string[]): Operands {
  const words: string[] = [];
  for (const w of args) {
    const last = words[words.length - 1];
    if (last !== undefined && (last.endsWith(",") || w.startsWith(","))) {
      words[words.length - 1] = last + w;
    } else words.push(w);
  }
  const list = (w: string) => w.split(",").map(dequote).filter(Boolean);
  const out: Operands = { sources: [] };
  const positional: string[] = [];
  let namedSource = false;
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (!/^-[A-Za-z]/.test(w)) {
      positional.push(w);
      continue;
    }
    const attached = w.indexOf(":") > 0 ? w.slice(w.indexOf(":") + 1) : "";
    if (matchesParameter(w, [["destination", 2]])) {
      const value = attached || words[++i];
      if (value) out.named = dequote(value);
    } else if (
      matchesParameter(w, [
        ["path", 2],
        ["literalpath", 2],
        ["lp", 2],
        ["pspath", 2],
      ])
    ) {
      const value = attached || words[++i];
      if (value) out.sources.push(...list(value));
      namedSource = true;
    } else if (
      !attached &&
      matchesParameter(w, [
        ["filter", 2],
        ["include", 2],
        ["exclude", 2],
        ["tosession", 3],
        ["fromsession", 3],
        ["credential", 2],
      ])
    ) {
      i++;
    }
  }
  if (out.named === undefined && positional.length > (namedSource ? 0 : 1)) {
    out.named = dequote(positional.pop() as string);
  }
  out.sources.push(...positional.flatMap(list));
  return out;
}

const baseName = (path: string) => {
  const name =
    path.replace(/\\/g, "/").replace(/\/+$/, "").split("/").pop() ?? "";
  return name === "." || name === ".." ? "" : name;
};

const extension = (path: string) =>
  /[^.](\.[^.]+)$/.exec(baseName(path))?.[1].toLowerCase();

const inside = (folder: string, name: string) =>
  `${folder.replace(/[\\/]+$/, "")}/${name}`;

/**
 * The source's name in the destination. Only a destination named like its one
 * source (`AGENTS.md` to `backup.md`) is taken to be a file.
 */
function intoDestination(
  destination: string,
  sources: string[],
  folder: boolean,
): WrittenPath[] {
  const sure =
    folder || sources.length > 1 || /(?:[\\/]|^\.\.?)$/.test(destination);
  const fileName =
    !sure &&
    !/[*?[]/.test(sources[0] ?? "") &&
    extension(destination) !== undefined &&
    extension(destination) === extension(sources[0] ?? "");
  if (fileName) return [];
  return sources.map((s) => ({
    path: inside(destination, baseName(s)),
    ...(sure ? {} : { ifFolder: destination }),
  }));
}

/** `xcopy source [destination]` and `robocopy source destination [files]`. */
function windowsTreeCopy(kind: Kind, args: string[]): WrittenPath[] {
  const isSwitch = (w: string) => /^\/-?[A-Za-z]+(?::.*)?$/.test(w);
  if (kind === "xcopy") {
    const [source, destination] = args.filter((w) => !isSwitch(w)).map(dequote);
    if (source === undefined) return [];
    if (destination === undefined) return [{ path: baseName(source) }];
    return [
      { path: destination },
      ...intoDestination(destination, [source], false),
    ];
  }
  const operands: string[] = [];
  for (const w of args) {
    // what follows the switches are their values (`/XF name`)
    if (isSwitch(w)) {
      if (operands.length >= 2) break;
    } else operands.push(dequote(w));
  }
  const [source, destination, ...files] = operands;
  if (destination === undefined) return [];
  const names = files.length ? files : ["*"];
  const moved = args.some((w) => /^\/move?$/i.test(w));
  return [
    { path: destination },
    ...names.map((f) => ({ path: inside(destination, f) })),
    ...(moved ? names.map((f) => ({ path: inside(source, f) })) : []),
  ];
}

/**
 * The files a copy, move or link writes, or undefined when `name` is not one.
 * `args` are the words after the program, as typed, without redirects.
 */
export function copyWrites(
  name: string,
  args: string[],
  shell: ShellKind | undefined,
): WrittenPath[] | undefined {
  const posix = shell === "bash" || shell === "zsh" || shell === "sh";
  const cmdlet = posix ? undefined : canonicalCmdlet(name);
  const kind = KINDS[name] ?? KINDS[cmdlet ?? ""];
  if (!kind) return undefined;
  // a comment is not the last operand
  const comment = args.findIndex((w) => w.startsWith("#"));
  let words = comment < 0 ? args : args.slice(0, comment);
  if (kind === "xcopy" || kind === "robocopy") {
    return windowsTreeCopy(kind, words);
  }
  // cmd's switches (`/Y`); elsewhere only the one-letter ones, `/tmp` is a
  // path (also on the `Copy-Item` an alias is read as)
  const windowsName = !["cp", "mv", "ln", "install"].includes(name);
  if (!posix && windowsName && (kind === "copy" || kind === "move")) {
    const cmdSwitch =
      shell === "cmd" ? /^\/[-A-Za-z]+(?::[^/]*)?$/ : /^\/-?[A-Za-z]$/;
    words = words.filter((w) => !cmdSwitch.test(w));
  }
  const usesCmdlet =
    !posix &&
    (shell === "powershell" ||
      shell === "cmd" ||
      !POSIX_PROGRAMS.has(name) ||
      words.some((w) => /^-dest/i.test(w)));
  const operands = usesCmdlet
    ? cmdletOperands(words)
    : posixOperands(kind, words);
  const { named, folder, all } = operands;
  let { sources } = operands;
  if (shell === "cmd") sources = sources.flatMap((s) => s.split("+"));
  if (all) return sources.map((path) => ({ path }));

  let destination = named;
  if (destination === undefined && sources.length > 1) {
    destination = sources.pop();
  }
  if (destination === undefined) {
    // one operand: a link, `Copy-Item` and `copy` write its name here
    const here = kind === "link" || usesCmdlet;
    return sources.flatMap((s) => [
      ...(here && kind !== "move" ? [] : [{ path: s }]),
      ...(here ? [{ path: baseName(s) }] : []),
    ]);
  }
  return [
    ...(kind === "move" ? sources.map((path) => ({ path })) : []),
    { path: destination },
    ...intoDestination(destination, sources, folder === true),
  ];
}
