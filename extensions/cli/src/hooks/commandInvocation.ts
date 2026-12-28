import type { CommandHookHandler } from "./types.js";

/** What to start for a command hook, and how its arguments reach the program. */
export interface CommandInvocation {
  file: string;
  args: string[];
  /** Windows only: pass the arguments to the program exactly as written. */
  verbatim: boolean;
}

/**
 * A command hook with an `args` list starts the program in `command` directly,
 * with no shell: nothing in an argument is split, expanded or quoted again. A
 * command hook without `args` goes through the shell, as it always has.
 */
export function isExecForm(handler: CommandHookHandler): boolean {
  return Array.isArray(handler.args);
}

/** The handler as it runs on this platform: `command_windows` on Windows. */
export function effectiveHandler(
  handler: CommandHookHandler,
  isWindows: boolean = process.platform === "win32",
): CommandHookHandler {
  const { command_windows: windows, ...rest } = handler;
  return isWindows && typeof windows === "string" && windows.trim()
    ? { ...rest, command: windows }
    : rest;
}

/** `${CLAUDE_PROJECT_DIR}` and our two spellings of it, braces required. */
const PROJECT_DIR_PLACEHOLDER =
  /\$\{(?:CLAUDE|CONTINUOUS|CONTINUE)_PROJECT_DIR\}/g;

/** What cmd.exe could read as more than part of a path. */
const CMD_SPECIAL = /[&|<>^%"]/;

/**
 * The text with the project folder filled in where a placeholder stands. A
 * function, so a `$` in the folder name is not read as a replacement pattern.
 */
function fillProjectDir(text: string, projectDir: string | undefined): string {
  if (projectDir === undefined) return text;
  return text.replace(PROJECT_DIR_PLACEHOLDER, () => projectDir);
}

/** `sh` or `bash` as a program on the line, with or without its folder. */
const POSIX_SHELL = /(?<![\w.-])(?:ba|da|z)?sh(?:\.exe)?"?(?=\s)/i;

/** What ends a word that cmd.exe reads outside quotes. */
const CMD_WORD_END = /[\s&|<>()]/;

/** A bash option that takes the word after it. */
const OPTION_WITH_WORD = /^--?(?:rcfile|init-file)$/;

/**
 * A bash option with a name. bash reads these with one dash too, so `-norc`
 * is `--norc` and not a group of options with a `c` in it.
 */
const NAMED_OPTION =
  /^--?(?:debug|debugger|dump-po-strings|dump-strings|help|login|noediting|noprofile|norc|posix|pretty-print|protected|restricted|verbose|version|wordexp)$/;

/**
 * Where the script that starts at `from` ends: the one argument after `-c`.
 * It runs to the first space or cmd.exe operator outside quotes. A backslash
 * keeps the quote or backslash after it, as it does for the program started.
 * A quote that never closes takes the rest of the line.
 */
function scriptEnd(line: string, from: number): number {
  let at = from;
  while (at < line.length && /\s/.test(line[at])) at++;
  let quote: string | undefined;
  for (; at < line.length; at++) {
    const char = line[at];
    const next = line[at + 1];
    if (char === "\\" && quote !== "'" && (next === '"' || next === "\\")) {
      at++;
    } else if (quote) {
      if (char === quote) quote = undefined;
    } else if (char === '"' || char === "'") {
      quote = char;
    } else if (CMD_WORD_END.test(char)) {
      break;
    }
  }
  return at;
}

/** Where the word that starts at `from` ends, quotes not considered. */
function wordEnd(line: string, from: number): number {
  let at = from;
  while (at < line.length && !CMD_WORD_END.test(line[at])) at++;
  return at;
}

/**
 * Where the script for the shell whose options start at `from` starts, or
 * undefined when the options have no `-c`. The script is the first word that
 * is not an option: options can follow `-c` too, as in `bash -c -e "..."`.
 * The `c` can stand anywhere in a group of options, as in `-ec` or `-ce`. An
 * `o` in a group takes the word after it, as in `-o pipefail`, and so does
 * `--rcfile`. An option with a name is not a group. `--` ends the options.
 */
function scriptStart(line: string, from: number): number | undefined {
  let at = from;
  let script = false;
  for (;;) {
    while (at < line.length && /\s/.test(line[at])) at++;
    const end = wordEnd(line, at);
    const word = line.slice(at, end);
    if (word === "--" || word === "-") return script ? end : undefined;
    if (!/^[-+]/.test(word)) return script ? at : undefined;
    at = end;
    if (OPTION_WITH_WORD.test(word)) {
      at = scriptEnd(line, at);
    } else if (!NAMED_OPTION.test(word) && /^[-+][A-Za-z]+$/.test(word)) {
      if (word.startsWith("-") && word.includes("c")) script = true;
      if (/o/i.test(word)) at = scriptEnd(line, at);
    }
  }
}

/**
 * A cmd.exe line with the project folder filled in, except in a script that
 * it hands to a POSIX shell. That shell reads a backslash as an escape and
 * would lose the ones in the path; it expands the environment variable itself.
 * After the script cmd.exe reads the line again, so filling goes on there.
 */
function fillCmdLine(command: string, projectDir: string): string {
  let filled = "";
  let rest = command;
  for (;;) {
    const shell = POSIX_SHELL.exec(rest);
    if (!shell) return filled + fillProjectDir(rest, projectDir);
    const options = shell.index + shell[0].length;
    const script = scriptStart(rest, options);
    // No script: go on after the shell's name, where another shell may stand.
    const end = script === undefined ? options : scriptEnd(rest, script);
    filled +=
      fillProjectDir(rest.slice(0, script ?? options), projectDir) +
      rest.slice(script ?? options, end);
    rest = rest.slice(end);
  }
}

/**
 * The file and arguments to spawn for a command hook.
 *
 * Shell form on Windows: the command line must reach cmd.exe verbatim. With an
 * argv array Node escapes every inner double quote as \", so a quoted script
 * path arrives mangled and the hook never runs. This is the same construction
 * `shell: true` uses: `cmd.exe /d /s /c "<command>"`, where /s strips exactly
 * the outer pair of quotes and keeps the rest as typed, and /d skips AutoRun
 * commands.
 *
 * The `${...PROJECT_DIR}` placeholders are filled in here in exec form, where
 * there is no shell to expand them, and on Windows, where cmd.exe does not
 * understand that spelling, except in a script for `sh -c` or `bash -c`. A
 * folder whose name cmd.exe could read as a command is not filled into a shell
 * line; the hook then fails, which is the safe way round. `sh` expands the
 * environment variables itself.
 */
export function commandInvocation(
  handler: CommandHookHandler,
  isWindows: boolean,
  comSpec: string | undefined,
  projectDir?: string,
): CommandInvocation {
  const { command, args } = effectiveHandler(handler, isWindows);
  if (args && isExecForm(handler)) {
    return {
      file: fillProjectDir(command, projectDir),
      args: args.map((arg) => fillProjectDir(String(arg), projectDir)),
      verbatim: false,
    };
  }
  if (isWindows) {
    const line =
      projectDir !== undefined && !CMD_SPECIAL.test(projectDir)
        ? fillCmdLine(command, projectDir)
        : command;
    return {
      file: comSpec ?? "cmd.exe",
      args: ["/d", "/s", "/c", `"${line}"`],
      verbatim: true,
    };
  }
  return { file: "/bin/sh", args: ["-c", command], verbatim: false };
}

function quoteWord(word: string): string {
  return /^[\w@%+=:,./\\-]+$/.test(word) ? word : JSON.stringify(word);
}

/**
 * One line that stands for the hook, for showing it and for finding the
 * workspace scripts it runs: the command alone, or the program and its
 * arguments with the ones that need it in double quotes.
 */
export function commandLine(handler: CommandHookHandler): string {
  if (!isExecForm(handler)) return handler.command;
  return [handler.command, ...(handler.args ?? [])].map(quoteWord).join(" ");
}
