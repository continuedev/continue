import { maskArgsForDisplay } from "core/tools/permissions/displayMask.js";
import { revealHidden } from "core/util/hiddenCharacters.js";

/** A value longer than this is described, not printed: an edit's whole new file is in the diff above. */
export const MAX_VALUE_CHARS = 4000;

export interface ToolArgRow {
  label: string;
  value: string;
}

const TERMINAL_TOOLS = new Set([
  "Bash",
  "run_terminal_command",
  "runTerminalCommand",
]);
const READ_OUTPUT_TOOLS = new Set([
  "read_command_output",
  "CheckBackgroundJob",
]);
const STOP_TOOLS = new Set(["stop_command"]);

/** Labels that stay in sight even when the title already names the same value. */
const ALWAYS_SHOW = new Set([
  "cwd",
  "background",
  "id",
  "job_id",
  "grep",
  "lines",
  "waitSeconds",
  "wait_seconds",
]);

const str = (v: unknown): string | undefined =>
  typeof v === "string" && v.length > 0 ? v : undefined;

export function isTerminalTool(toolName: string | undefined): boolean {
  return !!toolName && TERMINAL_TOOLS.has(toolName);
}

export function isReadOutputTool(toolName: string | undefined): boolean {
  return !!toolName && READ_OUTPUT_TOOLS.has(toolName);
}

export function isStopCommandTool(toolName: string | undefined): boolean {
  return !!toolName && STOP_TOOLS.has(toolName);
}

/** A preview line that only repeats a command the display now shows in full. */
export function isWillRunPreview(content: string): boolean {
  return content.startsWith("Will run:");
}

/**
 * A display value: strings as themselves, not as JSON. A very long value is
 * described rather than printed.
 */
export function formatArgValue(value: unknown): string {
  const text =
    typeof value === "string"
      ? value
      : typeof value === "number" || typeof value === "boolean"
        ? String(value)
        : (JSON.stringify(value, null, 2) ?? "");
  const shown =
    text.length > MAX_VALUE_CHARS
      ? `(${text.length} characters, too long to list here; see the preview above)`
      : text;
  return revealHidden(shown).text;
}

function asArgs(raw: unknown): Record<string, unknown> | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  return maskArgsForDisplay(raw) as Record<string, unknown>;
}

function push(
  rows: ToolArgRow[],
  label: string,
  value: unknown,
  { keepEmpty = false }: { keepEmpty?: boolean } = {},
): void {
  if (value === undefined || value === null) return;
  if (!keepEmpty && value === "") return;
  const text = formatArgValue(value);
  if (!text && !keepEmpty) return;
  rows.push({ label: revealHidden(label).text, value: text });
}

function leftover(
  args: Record<string, unknown>,
  used: Set<string>,
  rows: ToolArgRow[],
): void {
  for (const [key, value] of Object.entries(args)) {
    if (used.has(key)) continue;
    push(rows, key, value);
  }
}

function terminalRows(args: Record<string, unknown>): ToolArgRow[] {
  const rows: ToolArgRow[] = [];
  const used = new Set<string>();
  if (args.command !== undefined) {
    push(rows, "command", args.command, { keepEmpty: true });
    used.add("command");
  }
  const cwd = str(args.cwd) ?? str(args.workdir) ?? str(args.directory);
  if (cwd) {
    rows.push({ label: "cwd", value: revealHidden(cwd).text });
    used.add("cwd");
    used.add("workdir");
    used.add("directory");
  }
  if (args.waitForCompletion === false) {
    rows.push({ label: "background", value: "yes" });
    used.add("waitForCompletion");
  } else if (args.waitForCompletion !== undefined) {
    used.add("waitForCompletion");
  }
  const id = str(args.id) ?? str(args.job_id);
  if (id) {
    rows.push({ label: "id", value: revealHidden(id).text });
    used.add("id");
    used.add("job_id");
  }
  leftover(args, used, rows);
  return rows;
}

function readOutputRows(args: Record<string, unknown>): ToolArgRow[] {
  const rows: ToolArgRow[] = [];
  const used = new Set<string>();
  const id = str(args.id) ?? str(args.job_id);
  if (id) {
    rows.push({
      label: args.id === undefined ? "job_id" : "id",
      value: revealHidden(id).text,
    });
    used.add("id");
    used.add("job_id");
  }
  if (args.grep !== undefined) {
    push(rows, "grep", args.grep, { keepEmpty: true });
    used.add("grep");
  }
  if (args.lines !== undefined) {
    push(rows, "lines", args.lines);
    used.add("lines");
  }
  if (args.waitSeconds !== undefined) {
    push(rows, "waitSeconds", args.waitSeconds);
    used.add("waitSeconds");
  }
  if (args.wait_seconds !== undefined) {
    push(rows, "wait_seconds", args.wait_seconds);
    used.add("wait_seconds");
  }
  leftover(args, used, rows);
  return rows;
}

function stopRows(args: Record<string, unknown>): ToolArgRow[] {
  const rows: ToolArgRow[] = [];
  const used = new Set<string>();
  const id = str(args.id);
  if (id) {
    rows.push({ label: "id", value: revealHidden(id).text });
    used.add("id");
  }
  leftover(args, used, rows);
  return rows;
}

function genericRows(args: Record<string, unknown>): ToolArgRow[] {
  const rows: ToolArgRow[] = [];
  for (const [key, value] of Object.entries(args)) {
    push(rows, key, value);
  }
  return rows;
}

/**
 * Labeled arguments for a tool call, masked for display. Strings are
 * unquoted. Display only: the call itself gets the real arguments.
 */
export function toolCallDisplayRows(
  toolName: string | undefined,
  rawArgs: unknown,
): ToolArgRow[] {
  const args = asArgs(rawArgs);
  if (!args) return [];
  if (isTerminalTool(toolName)) return terminalRows(args);
  if (isReadOutputTool(toolName)) return readOutputRows(args);
  if (isStopCommandTool(toolName)) return stopRows(args);
  return genericRows(args);
}

/**
 * Rows the title does not already name. cwd, background, a command id and
 * poll arguments stay even when a short value also appears in the title.
 */
export function leftoverDisplayRows(
  toolName: string | undefined,
  rawArgs: unknown,
  alreadyShown = "",
): ToolArgRow[] {
  return toolCallDisplayRows(toolName, rawArgs).filter((row) => {
    if (ALWAYS_SHOW.has(row.label)) return true;
    if (row.value.length >= 4 && alreadyShown.includes(row.value)) return false;
    return true;
  });
}

/** The first argument as the title prints it, after masking. */
export function titleArgText(rawArgs: unknown): string {
  const args = asArgs(rawArgs);
  if (!args) return "";
  const first = Object.values(args)[0];
  if (first === undefined || first === null) return "";
  return formatArgValue(first);
}

/** A job or command id named in a Bash result, when the run was backgrounded. */
export function commandIdFromResult(content: string): string | undefined {
  const job = content.match(/\bJob ID:\s*(\S+)/);
  if (job) return job[1];
  const cmd = content.match(/\bid\s+(cmd-\d+)\b/i);
  return cmd?.[1];
}
