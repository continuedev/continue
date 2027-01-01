import type { LoopItemState, LoopState } from "../index.js";

import { REUSED_TEXT_RULES } from "./secretScan/scan";
import { scrubForDisk } from "./secretScan/scrubForDisk";

/**
 * The loop's progress file (ROADMAP Y1): an append-only record the harness
 * writes, one block per item run that ended. It is for the person and for the
 * next agent to read; the loop never reads it back into a decision. Pure: the
 * caller writes the text.
 */

/** The file keeps this many characters; the oldest blocks go first. */
export const LOOP_PROGRESS_MAX_CHARS = 60_000;

/** Lines of the check's output kept in a block. */
export const LOOP_PROGRESS_CHECK_LINES = 20;

/** Changed files listed in a block. */
export const LOOP_PROGRESS_MAX_FILES = 20;

const BLOCK_START = "## ";

/** The statuses an item run ends in. */
function ended(item: LoopItemState): boolean {
  return item.status === "done" || item.status === "failed";
}

/** Stable name of a loop: its start time, digits only. */
export function loopProgressId(loop: Pick<LoopState, "startedAt">): string {
  return loop.startedAt.replace(/\D/g, "").slice(0, 14) || "loop";
}

/** `.continuous/plans/<slug>.<loop id>.progress.md`, relative to the project. */
export function loopProgressPath(
  planFile: string,
  loop: Pick<LoopState, "startedAt">,
): string {
  const base = planFile.split(/[\\/]/).pop() ?? "plan";
  const slug =
    base
      .replace(/\.md$/i, "")
      .replace(/[^A-Za-z0-9._-]+/g, "-")
      .replace(/^-+|-+$/g, "") || "plan";
  return `.continuous/plans/${slug}.${loopProgressId(loop)}.progress.md`;
}

/** What identifies one ended run, so a block is written once. */
export function progressKey(item: LoopItemState): string {
  return `${item.id}#${item.attempts}#${item.status}`;
}

/** The items whose latest run ended and whose block is not written yet. */
export function itemsToRecord(
  loop: LoopState,
  written: ReadonlySet<string>,
): LoopItemState[] {
  return loop.items.filter((i) => ended(i) && !written.has(progressKey(i)));
}

function tail(text: string | undefined, lines: number): string {
  if (!text) return "";
  return text
    .split(/\r?\n/)
    .filter((l) => l.trim())
    .slice(-lines)
    .join("\n");
}

export interface ProgressBlockInput {
  item: LoopItemState;
  /** The item's title in the plan */
  title?: string;
  /** Paths git reports as changed; listed up to the cap */
  changedFiles?: string[];
  /** The item that runs next, if any */
  next?: string;
  now: Date;
}

/** One block, scrubbed of anything the secret rules recognise. */
export function formatProgressBlock(input: ProgressBlockInput): string {
  const { item } = input;
  const lines = [
    `${BLOCK_START}${item.id}${input.title ? ` ${input.title}` : ""} (${input.now.toISOString()})`,
    "",
    `- status: ${item.status}`,
    `- attempts: ${item.attempts}`,
  ];
  if (item.check) {
    const code =
      typeof item.check.exitCode === "number"
        ? `, exit ${item.check.exitCode}`
        : "";
    lines.push(
      `- check: \`${item.check.command}\` ${item.check.status}${code}`,
    );
    const out = tail(item.check.output, LOOP_PROGRESS_CHECK_LINES);
    if (out) lines.push("", "```text", out, "```");
  }
  const files = (input.changedFiles ?? []).slice(0, LOOP_PROGRESS_MAX_FILES);
  if (files.length) {
    const more = (input.changedFiles?.length ?? 0) - files.length;
    lines.push(
      "",
      `- changed files: ${files.join(", ")}${more > 0 ? ` (+${more} more)` : ""}`,
    );
  }
  if (item.summary) lines.push("", `- report: ${item.summary}`);
  if (item.blocker) lines.push(`- blocker: ${JSON.stringify(item.blocker)}`);
  if (input.next) lines.push(`- next: ${input.next}`);
  const rules = REUSED_TEXT_RULES;
  return scrubForDisk(lines.join("\n"), "at-rest", { rules }) + "\n\n";
}

/**
 * Appends `block` to the file's text and keeps the file under the cap by
 * dropping whole blocks from the top.
 */
export function appendProgress(
  existing: string,
  block: string,
  maxChars = LOOP_PROGRESS_MAX_CHARS,
): string {
  let text = existing + block;
  while (text.length > maxChars) {
    const at = text.indexOf(`\n${BLOCK_START}`, 1);
    if (at < 0) return block.slice(-maxChars);
    text = text.slice(at + 1);
  }
  return text;
}
