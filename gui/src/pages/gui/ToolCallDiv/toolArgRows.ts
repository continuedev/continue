import { maskNamedForDisplay } from "core/tools/permissions/displayMask";

export interface ToolArgRow {
  key: string;
  value: string;
}

/** Long leftover values stay readable instead of filling the card. */
const MAX_VALUE_CHARS = 240;

/**
 * Arguments a function-specific card already draws in full, so the leftover
 * list does not repeat a file body, an edit, or a command.
 */
const CARD_BODY_KEYS: Record<string, readonly string[]> = {
  create_new_file: ["contents"],
  edit_existing_file: ["changes"],
  single_find_and_replace: ["old_string", "new_string"],
  multi_edit: ["edits"],
  run_terminal_command: ["command"],
  read_command_output: ["id"],
  stop_command: ["id"],
  present_plan: ["plan", "todos"],
};

export function cardBodyKeys(
  functionName: string | undefined,
): readonly string[] {
  if (!functionName) return [];
  return CARD_BODY_KEYS[functionName] ?? [];
}

function formatArgValue(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  try {
    return JSON.stringify(value) ?? "";
  } catch {
    return String(value);
  }
}

function clip(text: string): string {
  if (text.length <= MAX_VALUE_CHARS) return text;
  return `${text.slice(0, MAX_VALUE_CHARS - 1)}…`;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** True when the title already wrote this value, including a short number. */
export function titleHasArgValue(title: string, value: string): boolean {
  if (!title || !value) return false;
  if (value.length >= 4) return title.includes(value);
  const token = new RegExp(
    `(^|[^A-Za-z0-9_])${escapeRegExp(value)}([^A-Za-z0-9_]|$)`,
  );
  return token.test(title);
}

/**
 * Arguments a tool card can show under its title. Values already written in
 * the title are left out, so a path or query is not repeated. Strings are
 * shown as themselves, not as JSON.
 */
export function toolArgRows(
  args: unknown,
  alreadyShown = "",
  skipKeys: readonly string[] = [],
): ToolArgRow[] {
  if (!args || typeof args !== "object" || Array.isArray(args)) return [];
  const masked = maskNamedForDisplay(args) as Record<string, unknown>;
  const skip = new Set(skipKeys);
  const rows: ToolArgRow[] = [];
  for (const [key, value] of Object.entries(masked)) {
    if (skip.has(key)) continue;
    if (value === undefined || value === null || value === "") continue;
    const text = formatArgValue(value);
    if (!text) continue;
    if (titleHasArgValue(alreadyShown, text)) continue;
    rows.push({ key, value: clip(text) });
  }
  return rows;
}
