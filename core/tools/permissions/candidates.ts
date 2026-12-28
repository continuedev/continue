import { COMMAND_LIMITS } from "./commandLimits";
import { isPosixShell, type ShellKind } from "../../util/shell";
import {
  type Entry,
  type SuffixGate,
  notePassedSize,
  tooNestedToRead,
  type WordRun,
  wordRun,
  writeCandidates,
} from "./candidateStore";
import { parseCommand } from "./command";
import { detectCommandShell, familyOf } from "./detectShell";
import { canonicalCmdlet, isPowerShellAlias } from "./powershell";
import { decodeEncodedCommand } from "./shellContext";
import {
  commandName,
  dequote,
  splitRawWords,
  stripGrouping,
} from "./shellWords";
import { scanSubstitutions } from "./substitutions";

/**
 * Every string a deny or ask rule should be tried against for a command.
 * It reads the command the way the shell will: quotes and escapes removed
 * (`git 'push'`, `g\it`, `$'\x67it'`), directories and `.exe` dropped from the
 * command name, `git -C x -c y push` read as `git push`, wrappers such as
 * `sudo`, `env` and `timeout` skipped, and the commands inside `$(...)`,
 * `bash -c`, `powershell -Command`, `python -c`, `eval`, `xargs` and pipes
 * into a shell included. It only ever adds candidates, so a deny or ask rule
 * can match more, never less.
 */
const POSIX_SHELLS = new Set(["bash", "sh", "zsh", "dash", "ksh", "fish"]);
const PS_SHELLS = new Set(["powershell", "pwsh"]);
const INTERPRETER = /^(python|node|nodejs|deno|bun|perl|ruby|php|lua)[\d.]*$/;
const INLINE_FLAGS = new Set(["-c", "-e", "-p", "-r", "--eval", "--print"]);
const GIT_OPTS_WITH_ARG = new Set([
  "-C",
  "-c",
  "--git-dir",
  "--work-tree",
  "--namespace",
  "--exec-path",
  "--super-prefix",
  "--config-env",
]);
const XARGS_OPTS_WITH_ARG = new Set(["-n", "-I", "-P", "-d", "-L", "-s", "-E"]);
/** The programs `nested` opens: only these are handed the words after them. */
const OPENS_A_SCRIPT =
  /^(bash|sh|zsh|dash|ksh|fish|powershell|pwsh|cmd|start-process|saps|start|env|eval|iex|invoke-expression|awk|gawk|nawk|mawk)$/;

/**
 * PowerShell's `-EncodedCommand` under any spelling the host takes: `-e`,
 * `-ec`, `-en`, `-enc` up to the whole word, with `-`, `/` or a look-alike
 * dash, in any case. `-ex` and `-ep` are `-ExecutionPolicy`.
 */
function isEncodedCommandFlag(word: string): boolean {
  const m = /^[-/–—―]([A-Za-z]+)$/.exec(word);
  if (!m) return false;
  const n = m[1].toLowerCase();
  return n === "ec" || "encodedcommand".startsWith(n);
}

/** An alias's cmdlet in its usual capitalisation: `Remove-Item`, not `remove-item`. */
function canonicalCmdletName(alias: string): string {
  const cmdlet = canonicalCmdlet(alias) ?? alias;
  // `ise` stands for a program, not a Verb-Noun cmdlet: leave its name alone
  if (!cmdlet.includes("-")) return cmdlet;
  return cmdlet
    .split("-")
    .map((p) => p.charAt(0).toUpperCase() + p.slice(1))
    .join("-");
}

/** Text inside matching quotes, for scripts passed to `python -c`, `sh <<<` and similar. */
function quotedLiterals(text: string): string[] {
  const out: string[] = [];
  const re = /(["'])((?:\\.|(?!\1)[^\\])*)\1/g;
  for (let m = re.exec(text); m; m = re.exec(text)) out.push(m[2]);
  return out;
}

/** Where git's subcommand is, past the global options that start at `from`. */
function skipGitOptions(words: string[], from: number): number {
  let i = from;
  while (i < words.length && words[i].startsWith("-")) {
    i += GIT_OPTS_WITH_ARG.has(words[i]) ? 2 : 1;
  }
  return Math.min(i, words.length);
}

function unquoteWord(word: string): string {
  return dequote(stripGrouping(word));
}

/** Start-Process options that take a value; the rest are switches. */
const START_PROCESS_VALUE_FLAGS = [
  "filepath",
  "argumentlist",
  "workingdirectory",
  "verb",
  "windowstyle",
  "credential",
  "redirectstandardinput",
  "redirectstandardoutput",
  "redirectstandarderror",
];

function startProcessFlag(word: string): string | undefined {
  const m = /^-([A-Za-z]+)$/.exec(word);
  if (!m) return undefined;
  const n = m[1].toLowerCase();
  if (n === "args") return "argumentlist";
  return START_PROCESS_VALUE_FLAGS.find((f) => f.startsWith(n)) ?? "switch";
}

/**
 * `Start-Process git -ArgumentList 'push --force'`: the argument string is the
 * command line of the program started, so a rule on `git push*` must see it.
 * Returns the program and its arguments as one command, or undefined.
 */
function startProcessCommand(tail: string[]): string | undefined {
  let file: string | undefined;
  let args: string | undefined;
  const positional: string[] = [];
  for (let i = 0; i < tail.length; i++) {
    const flag = startProcessFlag(tail[i]);
    if (flag === undefined) {
      positional.push(tail[i]);
    } else if (flag === "filepath") {
      file = tail[++i];
    } else if (flag === "argumentlist") {
      args = tail[++i];
    } else if (flag !== "switch") {
      i++;
    }
  }
  file ??= positional[0];
  args ??= file === positional[0] ? positional[1] : positional[0];
  if (!file) return undefined;
  const list = (args ?? "").replace(/["']?\s*,\s*["']?/g, " ");
  return `${file} ${list}`.trim();
}

/**
 * cmd's `start [title] [/switches] program args`: the program and its
 * arguments, with the optional window title kept or dropped (both are tried).
 */
function cmdStartCommands(tail: string[]): string[] {
  const rest = tail.filter((w) => !/^\/[A-Za-z]+$/.test(w));
  const out = [rest.join(" ").trim()];
  if (rest.length > 1) out.push(rest.slice(1).join(" ").trim());
  return out.filter(Boolean);
}

/** Scripts a command word can run, so a rule sees the command inside them. */
function nested(
  name: string,
  tail: string[],
  depth: number,
  cap: Reading,
  shell: ShellKind | undefined,
): void {
  // A script handed to a named shell is that shell's; one handed to an
  // interpreter, awk or eval is read as the current shell reads it
  const run = (
    script: string | undefined,
    as: ShellKind | undefined = shell,
  ) => {
    if (!script) return;
    // A script past the depth that is followed is not read: rules fail closed,
    // so that wrapping a command once more never gets it past a deny rule
    if (depth >= COMMAND_LIMITS.candidateDepth) cap.truncated = true;
    else addCommand(script, depth + 1, cap, as);
  };
  if (POSIX_SHELLS.has(name)) {
    const k = tail.findIndex((w) => /^-[a-z]*c[a-z]*$/.test(w));
    const kind: ShellKind | undefined =
      name === "zsh"
        ? "zsh"
        : name === "bash"
          ? "bash"
          : name === "sh" || name === "dash"
            ? "sh"
            : undefined;
    if (k >= 0) run(tail[k + 1], kind);
  } else if (PS_SHELLS.has(name)) {
    const k = tail.findIndex((w) => /^-(c|command)$/i.test(w));
    if (k >= 0) run(tail.slice(k + 1).join(" "), "powershell");
    // -EncodedCommand hides the script from every rule: read it decoded. One
    // that cannot be decoded is code the text does not show, so fail closed.
    const e = tail.findIndex(isEncodedCommandFlag);
    if (e >= 0) {
      const decoded = decodeEncodedCommand(tail[e + 1] ?? "");
      if (decoded === undefined) cap.truncated = true;
      else run(decoded, "powershell");
    }
  } else if (name === "cmd") {
    const k = tail.findIndex((w) => /^\/[ck]$/i.test(w));
    if (k >= 0) run(tail.slice(k + 1).join(" "), "cmd");
  } else if (name === "start-process" || name === "saps") {
    run(startProcessCommand(tail));
  } else if (name === "start") {
    // PowerShell's `start` is Start-Process; cmd's `start` takes /switches
    // and an optional title. Read it both ways: candidates only ever add.
    run(startProcessCommand(tail));
    for (const c of cmdStartCommands(tail)) run(c);
  } else if (name === "env") {
    // `env -S 'FOO=1 git push'` splits a string into a command
    const k = tail.findIndex((w) => /^(-S|--split-string)/.test(w));
    if (k >= 0) {
      const w = tail[k];
      const attached = w.startsWith("--split-string=")
        ? w.slice(15)
        : w.length > 2 && !w.startsWith("--")
          ? w.slice(2)
          : undefined;
      run(attached ?? tail[k + 1]);
    }
  } else if (name === "eval") {
    run(tail.join(" "));
  } else if (name === "iex" || name === "invoke-expression") {
    run(tail.join(" "), "powershell");
  } else if (INTERPRETER.test(name)) {
    const k = tail.findIndex((w) => INLINE_FLAGS.has(w.toLowerCase()));
    if (k >= 0 && tail[k + 1]) {
      // os.system and the like hand the string to whichever shell is there
      for (const lit of quotedLiterals(tail[k + 1])) run(lit, undefined);
    }
  } else if (
    name === "awk" ||
    name === "gawk" ||
    name === "nawk" ||
    name === "mawk"
  ) {
    const systemCall = /system\s*\(\s*(["'])([\s\S]*?)\1\s*\)/g;
    for (const w of tail) {
      for (const s of [w, ...quotedLiterals(w)]) {
        systemCall.lastIndex = 0;
        let m: RegExpExecArray | null;
        while ((m = systemCall.exec(s))) run(m[2], undefined);
      }
    }
  }
}

const ASSIGN_KEYWORD = /^(?:export|declare|typeset|local|readonly)\b\s+/;

/** `NAME=value`, including `export`/`declare` and their flags. The whole part must be the assignment. */
function assignmentOf(part: string): [string, string] | undefined {
  let body = part.trim();
  if (ASSIGN_KEYWORD.test(body)) {
    body = body.replace(ASSIGN_KEYWORD, "");
    body = body.replace(/^(?:-[A-Za-z]+\s+)+/, "");
  }
  const m = /^([A-Za-z_]\w*)=((?:\S)*)$/.exec(body);
  if (!m) return undefined;
  return [m[1], dequote(m[2])];
}

/** `printf -v NAME value` assigns NAME, the same as `NAME=value`. */
function printfAssignment(part: string): [string, string] | undefined {
  const words = splitRawWords(part).map(unquoteWord);
  if (words[0] !== "printf") return undefined;
  const v = words.findIndex((w, i) => i > 0 && w === "-v");
  if (v < 0 || words[v + 1] === undefined || words[v + 2] === undefined) {
    return undefined;
  }
  return [words[v + 1], words[v + 2]];
}

/** Replace known variables and `$IFS`, repeatedly, so `H=$G` then `$H` resolves. */
function expandKnown(text: string, vars: Record<string, string>): string {
  let cur = text;
  for (let n = 0; n < 8; n++) {
    const next = cur
      .replace(/\$\{IFS\}|\$IFS/g, " ")
      .replace(
        /\$\{([A-Za-z_]\w*)\}|\$([A-Za-z_]\w*)/g,
        (s, braced: string | undefined, plain: string | undefined) => {
          const name = braced || plain || "";
          return Object.prototype.hasOwnProperty.call(vars, name)
            ? vars[name]
            : s;
        },
      );
    if (next === cur) return cur;
    cur = next;
  }
  return cur;
}

/** `{git,push}` is the words `git` and `push`. Quoted braces are left alone. */
/** More groups than this in one word cannot be expanded: each one recurses. */

function hasTooManyBraceGroups(part: string): boolean {
  return splitRawWords(part).some(
    (w) =>
      (w.match(/\{[^{}]*,[^{}]*\}/g)?.length ?? 0) > COMMAND_LIMITS.braceGroups,
  );
}

function expandBraceWord(word: string): string[] {
  if (word.startsWith("'") || word.startsWith('"')) return [word];
  const m = /^((?:[^{}\\]|\\.)*)\{([^{}]*)\}(.*)$/.exec(word);
  if (!m || !m[2].includes(",")) return [word];
  const alts = m[2].split(",");
  if (alts.length > 16) return [word];
  const out: string[] = [];
  for (const alt of alts) {
    for (const next of expandBraceWord(m[1] + alt + m[3])) {
      out.push(next);
      if (out.length > 32) return [word];
    }
  }
  return out;
}

function expandBraces(part: string): string | undefined {
  const words = splitRawWords(part);
  if (words.length === 0) return undefined;
  let changed = false;
  const expanded: string[] = [];
  for (const w of words) {
    const pieces = expandBraceWord(w);
    if (pieces.length !== 1 || pieces[0] !== w) changed = true;
    expanded.push(...pieces);
  }
  return changed ? expanded.map(unquoteWord).join(" ") : undefined;
}

type Reading = {
  /** Every candidate in order: whole strings, and suffixes not yet written out */
  entries: Entry[];
  seen: Set<string>;
  /** Set when some code could not be read. Callers must fail closed. */
  truncated: boolean;
  /** The command is past `COMMAND_LIMITS`: nothing more is read */
  tooLarge: boolean;
  chars: number;
  /** The shallowest depth each command or part was read at, per shell */
  read: Map<string, number>;
  /** Commands seen past the depth that is followed, keyed as in `read` */
  deeper: Set<string>;
  /** Each script read, as its parts in order with known variables replaced */
  scripts: string[][];
};

/** Charge text read against the limits; false once they are passed. */
function fits(cap: Reading, chars: number): boolean {
  cap.chars += chars;
  if (
    cap.chars > COMMAND_LIMITS.readChars ||
    cap.entries.length > COMMAND_LIMITS.readCount
  ) {
    cap.tooLarge = cap.truncated = true;
  }
  return !cap.tooLarge;
}

function addText(text: string, cap: Reading): void {
  if (cap.seen.has(text)) return;
  cap.seen.add(text);
  cap.entries.push(text);
}

/** Read before no deeper: the same text comes back many times and adds nothing. */
function alreadyRead(key: string, depth: number, cap: Reading): boolean {
  if ((cap.read.get(key) ?? Infinity) <= depth) return true;
  cap.read.set(key, depth);
  return false;
}

/** The suffixes that start at word `i`, one for each way its name is read. */
function addSuffixes(
  run: WordRun,
  words: string[],
  i: number,
  name: string,
  cap: Reading,
): void {
  const add = (head: string, from = i + 1) =>
    cap.entries.push({
      run,
      head,
      from,
      word: words[i],
      rewritten: from !== i + 1,
      first: i === 0,
    });
  add(name);
  // PowerShell's `rm` is Remove-Item: a rule on either sees both
  if (isPowerShellAlias(name)) add(canonicalCmdletName(name));
  if (name === "git") {
    const sub = skipGitOptions(words, i + 1);
    // `git -C git -C git ...` walks the rest of the command from every word
    fits(cap, sub - i);
    add("git", sub);
  }
  // zsh's `=git` is the path of git: the command is git
  if (/^=[a-z]/.test(name)) add(name.slice(1));
}

function addPart(
  part: string,
  depth: number,
  cap: Reading,
  shell?: ShellKind,
): void {
  if (cap.tooLarge || alreadyRead(`part\0${shell}\0${part}`, depth, cap))
    return;
  if (!fits(cap, part.length)) return;
  addText(part, cap);
  // PowerShell's escape character: g`it is git. `$ and `( stay literal.
  if (
    shell !== "bash" &&
    shell !== "zsh" &&
    shell !== "sh" &&
    shell !== "cmd"
  ) {
    const plain = part.replace(/`([A-Za-z0-9_./-])/g, "$1");
    if (plain !== part) addPart(plain, depth, cap, shell);
  }
  const rawWords = splitRawWords(part).map(stripGrouping).filter(Boolean);
  const words = rawWords.map(dequote).filter(Boolean);
  if (words.length === 0) return;
  addText(words.join(" "), cap);

  const unquoted = rawWords.map(unquoteWord);
  const run = wordRun(unquoted);
  for (let i = 0; i < rawWords.length; i++) {
    if (cap.tooLarge) return;
    // A Windows path keeps its backslashes in the raw word; `g\it` loses them.
    // Try both readings of the command word.
    const names = new Set([commandName(unquoted[i]), commandName(rawWords[i])]);
    for (const name of names) {
      if (!name) continue;
      addSuffixes(run, unquoted, i, name, cap);
      if (OPENS_A_SCRIPT.test(name) || INTERPRETER.test(name)) {
        // Each such word reads every word after it
        const after = run.text.length - run.starts[i];
        if (!fits(cap, after)) return;
        nested(name, unquoted.slice(i + 1), depth, cap, shell);
      }
    }
  }
}

/** Each part of a command, plus what is inside substitutions, scripts and simple variables. */
function addCommand(
  command: string,
  depth: number,
  cap: Reading,
  shell?: ShellKind,
): void {
  // Every nested substitution is also listed by the command around it
  if (cap.tooLarge || alreadyRead(`${shell}\0${command}`, depth, cap)) return;
  if (!fits(cap, command.length)) return;
  const parts = parseCommand(command).parts;
  const vars: Record<string, string> = {};
  const script: string[] = [];
  cap.scripts.push(script);

  for (const p of parts) {
    script.push(p.includes("$") ? expandKnown(p, vars) : p);
    addPart(p, depth, cap, shell);
    const assign = assignmentOf(p) ?? printfAssignment(p);
    if (assign) vars[assign[0]] = expandKnown(assign[1], vars);
    if (/[$\{]/.test(p)) {
      const expanded = expandKnown(p, vars);
      const text = expanded;
      if (text !== p) addPart(text, depth, cap, shell);
      if (hasTooManyBraceGroups(text)) {
        cap.tooLarge = cap.truncated = true;
        return;
      }
      const braced = expandBraces(text);
      if (braced && braced !== text) addPart(braced, depth, cap, shell);
    }
  }
  const found = scanSubstitutions(command, shell);
  if (depth >= COMMAND_LIMITS.candidateDepth) {
    // What the command around it also lists is read from there; the rest is
    // counted when the reading is done
    for (const sub of found.subs) cap.deeper.add(`${shell}\0${sub}`);
    if (found.dynamic.length) cap.truncated = true;
    return;
  }
  // Code the text does not show (zsh `${(e)x}`): any rule must fail closed
  if (found.dynamic.length) cap.truncated = true;
  for (const sub of found.subs) {
    addCommand(sub, depth + 1, cap, shell);
  }

  const names = parts.map((p) =>
    commandName(unquoteWord(splitRawWords(p)[0] ?? "")),
  );
  // `echo '...' | sh`, `sh <<< '...'`: text fed to a shell is a script.
  const feedsShell =
    /<<</.test(command) ||
    names.some(
      (n, i) => POSIX_SHELLS.has(n) && !/\s-[a-z]*c\b/.test(" " + parts[i]),
    );
  if (feedsShell) {
    for (const p of parts) {
      for (const lit of quotedLiterals(p)) {
        addCommand(lit, depth + 1, cap, "bash");
      }
    }
  }
  // `echo push | xargs git` runs `git push`.
  let printed: string[] | undefined;
  for (let i = 0; i < parts.length && !cap.tooLarge; i++) {
    if (names[i] !== "xargs") continue;
    printed ??= printedWords(parts);
    for (const joined of xargsCommands(parts[i], printed)) {
      if (!fits(cap, joined.length)) break;
      addPart(joined, depth + 1, cap, shell);
    }
  }
}

/** What each `echo` and `printf` of a script prints, which a pipe may hand to `xargs`. */
export function printedWords(parts: string[]): string[] {
  return parts.flatMap((part) => {
    const words = splitRawWords(part);
    const name = commandName(unquoteWord(words[0] ?? ""));
    return name === "echo" || name === "printf"
      ? [words.slice(1).map(unquoteWord).join(" ")]
      : [];
  });
}

/** The commands an `xargs` part runs, one for each thing printed. None for any other part. */
export function xargsCommands(part: string, printed: string[]): string[] {
  const words = splitRawWords(part).map(unquoteWord);
  if (commandName(words[0] ?? "") !== "xargs") return [];
  let k = 1;
  while (k < words.length && words[k].startsWith("-")) {
    k += XARGS_OPTS_WITH_ARG.has(words[k]) ? 2 : 1;
  }
  const tail = words.slice(k).join(" ");
  return tail ? printed.map((args) => `${tail} ${args}`.trim()) : [];
}

export interface CommandCandidateSet {
  list: string[];
  /** The first words of the suffixes `list` does not write out */
  heads: string[];
  /**
   * The command and every script found in it, each as its own parts in the
   * order they run, quotes kept. For a reader that needs what was typed (a
   * redirect, a `cd` before a write), which `list` rewrites or splits up.
   * Not all of them when `tooLarge` is set.
   */
  scripts: string[][];
  /**
   * True when the command could not be expanded in full. A later part may be
   * missing, so a deny, ask, effect or protected-path check must fail closed
   * instead of treating the gap as "no match".
   */
  truncated: boolean;
  /** The reason for that is the command's size */
  tooLarge: boolean;
}

/**
 * The shells to read `command` as. With no shell, or one that is not parsed,
 * `undefined`: every grammar at once, which is the conservative reading. With
 * a shell, its own grammar plus any other the text plausibly belongs to
 * (bash text sent to PowerShell is read both ways), so a command cannot look
 * safe in one grammar while the real shell reads it as dangerous. Text that
 * only suggests the shell's own family adds nothing.
 */
export function grammarsToRead(
  command: string,
  shell?: ShellKind,
): (ShellKind | undefined)[] {
  if (!shell || shell === "unknown") return [undefined];
  const family = familyOf(shell);
  const { likely } = detectCommandShell(command);
  const extra: ShellKind[] = [];
  const seen = new Set([family]);
  for (const l of likely) {
    const f = familyOf(l);
    if (f && !seen.has(f)) {
      seen.add(f);
      extra.push(l);
    }
  }
  return [shell, ...extra];
}

/**
 * PowerShell reads curly quotes as quotes, an en dash, em dash or horizontal
 * bar as a parameter's dash and any Unicode space as a space, so `git`
 * followed by `push` in curly quotes is `git push` there. The same text with
 * the ASCII characters, for a deny rule, an ask rule or a protected path to
 * meet. A POSIX shell keeps them as ordinary characters.
 */
function asciiLookalikes(command: string): string {
  return command
    .replace(/[\u2018-\u201b]/g, "'")
    .replace(/[\u201c-\u201f]/g, '"')
    .replace(/[\u2013-\u2015]/g, "-")
    .replace(
      /[\u00a0\u0085\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]/g,
      " ",
    );
}

/** One command is asked about by every check in turn: it is read once. */
let lastRead: { key: string; reading: Reading } | undefined;

function readCandidates(command: string, shell?: ShellKind): Reading {
  const key = `${shell}\0${JSON.stringify(COMMAND_LIMITS)}\0${command}`;
  if (lastRead?.key === key) return lastRead.reading;
  const cap: Reading = {
    entries: [command],
    seen: new Set([command]),
    truncated: false,
    tooLarge: false,
    chars: 0,
    read: new Map(),
    deeper: new Set(),
    scripts: [],
  };
  if (tooNestedToRead(command)) {
    cap.tooLarge = cap.truncated = true;
    return cap;
  }
  for (const g of grammarsToRead(command, shell)) {
    addCommand(command, 0, cap, g);
  }
  // PowerShell's own spelling of the same command, when it is not POSIX's
  const ascii = isPosixShell(shell) ? command : asciiLookalikes(command);
  if (ascii !== command) {
    for (const g of grammarsToRead(ascii, shell)) {
      addCommand(ascii, 0, cap, g);
    }
  }
  for (const sub of cap.deeper) {
    if (!cap.read.has(sub)) cap.truncated = true;
  }
  lastRead = { key, reading: cap };
  return cap;
}

/**
 * Every string a deny or ask rule should be tried against, and whether the
 * expansion stopped short. `gate` says which suffixes the caller reads once a
 * command is too large for all of them (candidateStore.ts); with none, every
 * suffix is wanted.
 */
export function commandCandidateSet(
  command: string,
  shell?: ShellKind,
  gate?: SuffixGate,
): CommandCandidateSet {
  const read = readCandidates(command, shell);
  const written = writeCandidates(read.entries, gate);
  const tooLarge = read.tooLarge || written.tooLarge;
  if (tooLarge) notePassedSize();
  return {
    list: written.list,
    heads: written.heads,
    scripts: read.scripts,
    truncated: read.truncated || tooLarge,
    tooLarge,
  };
}

/** Every string a deny or ask rule should be tried against for a whole command. */
export function commandCandidates(
  command: string,
  shell?: ShellKind,
): string[] {
  return commandCandidateSet(command, shell).list;
}

/** The candidates for one part of a command. */
export function ruleCandidates(part: string, shell?: ShellKind): string[] {
  return commandCandidates(part, shell);
}
