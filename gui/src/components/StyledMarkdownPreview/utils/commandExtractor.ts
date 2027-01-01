/**
 * A shell prompt at the start of a line: `$ `, `> `, or PowerShell's
 * `PS C:\path> `. A `$` must be followed by whitespace, or `$env:TEMP` (a
 * PowerShell variable) would be read as a prompt.
 */
const PROMPT = /^\s*(?:PS [^>\n]*>|\$|>)\s+/;

/** A line that goes on onto the next: `\` (POSIX shells) or a backtick (PowerShell). */
const EXPLICIT_CONTINUATION = /\s*(?:\\|`)$/;

/** A line whose command needs the next line: it ends in `&&`, `||` or `|`. */
const OPERATOR_CONTINUATION = /(?:&&|\|\||\|)$/;

/**
 * PowerShell `#Requires` (and the same word in any case) is a parser
 * directive, not a comment. Dropping it left a block that is only
 * `#Requires -Version 5.1` with nothing to run.
 */
const POWERSHELL_DIRECTIVE = /^\s*#Requires\b/i;

/** A shebang names the interpreter and must stay on the command. */
const SHEBANG = /^\s*#!/;

/** Interpreters whose eval flag is `-e`, not `-c` (`node -c` only checks syntax). */
const EVAL_WITH_E = /(?:^|[\\/])(?:node|nodejs|deno|bun)(?:\.exe)?$/i;

/** A `#` or `//` line that is an ordinary comment, not a directive. */
function isOrdinaryCommentLine(line: string): boolean {
  if (POWERSHELL_DIRECTIVE.test(line) || SHEBANG.test(line)) {
    return false;
  }
  return /^\s*(?:#|\/\/)/.test(line);
}

/**
 * Separates commands that were on lines of their own. Sending a newline runs
 * a line at once, so a block of several commands is joined into one line.
 * `;` separates commands in PowerShell, bash, zsh and fish.
 */
export const COMMAND_SEPARATOR = "; ";

/**
 * Collapses runs of spaces and tabs to one space, except inside single or
 * double quotes, where spacing is part of the argument.
 */
export function collapseSpacesOutsideQuotes(text: string): string {
  let out = "";
  let quote: string | undefined;
  let lastWasSpace = false;
  for (const ch of text) {
    if (quote) {
      out += ch;
      if (ch === quote) quote = undefined;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      out += ch;
      lastWasSpace = false;
      continue;
    }
    if (ch === " " || ch === "\t") {
      if (!lastWasSpace) out += " ";
      lastWasSpace = true;
      continue;
    }
    out += ch;
    lastWasSpace = false;
  }
  return out;
}

/**
 * The command a code block runs when its Run button is pressed, as one line.
 * Removes ordinary comment lines, block comments and shell prompts, joins
 * continued lines, and joins separate commands with `; `. PowerShell
 * `#Requires` directives are kept. A shebang block runs its body through the
 * named interpreter (`bash -c '...'`), because joining the shebang to the
 * next command with `; ` would comment the rest of the line out. The text of
 * each command is kept as written (spaces inside quotes included).
 *
 * @param cmd The code block's text
 * @returns The command to type into the terminal, or "" when there is none
 */
export function extractCommand(cmd: string): string {
  if (!cmd || cmd.trim() === "") {
    return "";
  }

  // Remove multi-line comments (/* ... */) and replace with a single space
  const withoutBlockComments = cmd.replace(/\/\*[\s\S]*?\*\//g, " ");

  const lines = withoutBlockComments
    .split(/\r?\n/)
    .map((line) => line.replace(PROMPT, ""))
    .filter((line) => !isOrdinaryCommentLine(line))
    .map((line) => line.trim())
    .filter((line) => line);

  const commands: string[] = [];
  let current = "";
  for (const line of lines) {
    current = current ? `${current} ${line}` : line;
    if (EXPLICIT_CONTINUATION.test(current)) {
      current = current.replace(EXPLICIT_CONTINUATION, "");
      continue;
    }
    if (OPERATOR_CONTINUATION.test(current)) {
      continue;
    }
    commands.push(current.replace(/[ \t]+$/, ""));
    current = "";
  }
  if (current) {
    commands.push(current.replace(/[ \t]+$/, ""));
  }

  const extracted = commands
    .map((c) =>
      collapseSpacesOutsideQuotes(
        c.replace(/(?:\s*(?:&&|\|\||\|))+$/, ""),
      ).trim(),
    )
    .filter((c) => c);

  if (extracted.length > 0 && SHEBANG.test(extracted[0])) {
    return scriptFromShebang(extracted[0], extracted.slice(1));
  }

  return extracted.join(COMMAND_SEPARATOR);
}

/**
 * A shebang is a comment once it shares a line with anything else (`#` hides
 * the rest), so it cannot be joined to the body with `; `. Run the body
 * through the interpreter the shebang names, as one line the editor can type.
 */
function scriptFromShebang(shebang: string, body: string[]): string {
  const invocation = interpreterFromShebang(shebang);
  if (!invocation) return "";
  // A shebang with no body is only a comment in an existing terminal.
  if (body.length === 0) return "";
  const script = body.join(COMMAND_SEPARATOR);
  const program = invocation.split(/\s+/)[0] ?? "";
  const flag = EVAL_WITH_E.test(program) ? "-e" : "-c";
  return `${invocation} ${flag} ${quoteForTypedShell(script)}`;
}

/**
 * The program a shebang names, without a Unix path. Run types into the
 * terminal the person already has, and `/usr/bin/env bash` is not a command
 * on Windows.
 */
function interpreterFromShebang(shebang: string): string {
  const parts = shebang
    .replace(/^\s*#!\s*/, "")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length === 0) return "";
  let i = 0;
  const first = parts[0].replace(/\\/g, "/");
  if (/(?:^|\/)env(?:\.exe)?$/i.test(first)) {
    i = 1;
  }
  const program = parts[i];
  if (!program) return "";
  const base = program.split(/[\\/]/).pop() ?? program;
  return [base, ...parts.slice(i + 1)].join(" ");
}

/** Single quotes, safe to type into POSIX shells and PowerShell. */
function quoteForTypedShell(text: string): string {
  return `'${text.replace(/'/g, `'\\''`)}'`;
}
