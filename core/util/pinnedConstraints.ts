import type { ChatHistoryItem, RuleWithSource } from "../index.js";
import { renderChatMessage } from "./messageContent";

/**
 * Standing constraints that must survive a compaction even when the
 * summarizer drops them: lines the person wrote that limit scope or set a
 * process rule, and the session rules that already apply. The pin is built
 * from the saved history (compacted messages stay there) and is sent again
 * after the summary, the same way the task list is sent again. It is never
 * part of the system message (C104) and never fed to the summarizer.
 *
 * `/btw` is a side question and is left out of the pin.
 *
 * Plain TypeScript with no node imports: the GUI, core and the CLI share it.
 */

export const PINNED_CONSTRAINTS_OPEN = "<pinned_constraints>";
export const PINNED_CONSTRAINTS_CLOSE = "</pinned_constraints>";

export const PINNED_CONSTRAINTS_LEAD =
  "These standing constraints, scope exclusions and process rules were taken from the person's messages and the session rules. They still apply.";

/** Caps so a long session cannot fill the request with the pin. */
export const PINNED_CONSTRAINTS_MAX_LINES = 40;
export const PINNED_CONSTRAINTS_MAX_CHARS = 4_000;

const BTW = /^\/btw\b/i;

/**
 * A line that states a standing constraint, a scope exclusion or a process
 * rule. Matching is mechanical: the line is copied as the person wrote it.
 */
const CONSTRAINT_LINE =
  /(?:^|[.!?]\s+|;\s+)(?:please\s+)?(?:do not|don't|never|must not|mustn't|cannot|can't|only|except|always|must|avoid|keep|leave)\b|\b(?:do not|don't|never|must not|out of scope|scope exclusion|do not commit|do not create)\b/i;

export interface PinnedConstraintSource {
  history: readonly ChatHistoryItem[];
  /** Session rules already in force: always-on, and those a turn matched. */
  rules?: readonly RuleWithSource[];
}

/** True for a `/btw` side question, which is never written into the pin. */
export function isBtwText(text: string): boolean {
  return BTW.test(text.trim());
}

/** Environment, editor and other `<context>` blocks are not the person's words. */
function withoutContextBlocks(text: string): string {
  return text.replace(/<context\b[^>]*>[\s\S]*?<\/context>/gi, "").trim();
}

function userText(item: ChatHistoryItem): string {
  if (item.message.role !== "user") return "";
  if (item.conversationSummary !== undefined) return "";
  if (item.removedByUser?.turn) return "";
  return withoutContextBlocks(renderChatMessage(item.message));
}

function constraintLinesOf(text: string): string[] {
  if (!text || isBtwText(text)) return [];
  const lines: string[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || isBtwText(line) || /\/btw\b/i.test(line)) continue;
    if (CONSTRAINT_LINE.test(line)) lines.push(line);
  }
  return lines;
}

function ruleLine(rule: RuleWithSource): string | undefined {
  const text = rule.rule?.trim();
  if (!text || /\/btw\b/i.test(text)) return undefined;
  return rule.name ? `${rule.name}: ${text}` : text;
}

/** Same key as constructMessages: a reload can list the same rules in another order. */
function ruleSortKey(rule: RuleWithSource): string {
  return [
    rule.sourceFile ?? "",
    rule.slug ?? "",
    rule.name ?? "",
    rule.source ?? "",
    rule.rule,
  ].join("\u0000");
}

function rulesInFixedOrder(rules: readonly RuleWithSource[]): RuleWithSource[] {
  return [...rules].sort((a, b) => {
    const ka = ruleSortKey(a);
    const kb = ruleSortKey(b);
    return ka < kb ? -1 : ka > kb ? 1 : 0;
  });
}

/**
 * Constraint lines from user turns, then session rules, oldest first,
 * duplicates removed, `/btw` left out.
 */
export function extractPinnedConstraints(
  source: PinnedConstraintSource,
): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const add = (line: string) => {
    if (seen.has(line)) return;
    seen.add(line);
    out.push(line);
  };
  for (const item of source.history) {
    for (const line of constraintLinesOf(userText(item))) add(line);
  }
  for (const rule of rulesInFixedOrder(source.rules ?? [])) {
    const line = ruleLine(rule);
    if (line) add(line);
  }
  // Keep the newest lines: later constraints and the session rules.
  return out.length > PINNED_CONSTRAINTS_MAX_LINES
    ? out.slice(-PINNED_CONSTRAINTS_MAX_LINES)
    : out;
}

/** The pin block, or "" when there is nothing to re-send. */
export function formatPinnedConstraints(lines: readonly string[]): string {
  if (!lines.length) return "";
  const body: string[] = [];
  let used = PINNED_CONSTRAINTS_LEAD.length;
  // Fill from the newest lines: later constraints and the session rules.
  for (let i = lines.length - 1; i >= 0; i--) {
    const entry = `- ${lines[i]}`;
    if (used + entry.length + 1 > PINNED_CONSTRAINTS_MAX_CHARS) continue;
    body.unshift(entry);
    used += entry.length + 1;
  }
  if (!body.length) return "";
  return [
    PINNED_CONSTRAINTS_OPEN,
    PINNED_CONSTRAINTS_LEAD,
    ...body,
    PINNED_CONSTRAINTS_CLOSE,
  ].join("\n");
}

/** The pin for this history and these rules, or "" when there is none. */
export function pinnedConstraintBlock(source: PinnedConstraintSource): string {
  return formatPinnedConstraints(extractPinnedConstraints(source));
}

/** True for a message text that is the pin block. */
export function isPinnedConstraintText(text: string | undefined): boolean {
  return !!text && text.startsWith(PINNED_CONSTRAINTS_OPEN);
}

/**
 * Rules the pin should carry: those that always apply, and those whose
 * text already appears in `alreadySent` (span notes on the summary).
 * A scoped rule that has not matched is left out.
 */
export function rulesForPin(
  rules: readonly RuleWithSource[],
  alreadySent = "",
): RuleWithSource[] {
  return rules.filter((rule) => {
    if (rule.alwaysApply) return true;
    const text = rule.rule?.trim();
    return !!text && alreadySent.includes(text);
  });
}
