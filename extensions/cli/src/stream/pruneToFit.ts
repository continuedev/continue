import type { ChatHistoryItem } from "core/index.js";

import { recallOldestPostSummaryToolResults } from "../compactionCliPlan.js";

/**
 * Fitting a request into the model's window when compaction has not made
 * room. Oldest tool results after the newest summary are replaced with a
 * Recall stub until the request fits. The newest turn stays: dropping it
 * would remove the current step.
 *
 * Two rules the loop keeps:
 *  - The person's latest message is never removed.
 *  - Whatever is left out is said, once per request.
 */

/** One history item, as far as fitting needs to see it. */
interface FitItem {
  message: { role: string };
  conversationSummary?: string;
  toolCallStates?: ChatHistoryItem["toolCallStates"];
}

/** What a validation says, as far as fitting needs to see it. */
interface FitCheck {
  isValid: boolean;
  error?: string;
}

export interface PruneToFitResult<T, V> {
  /** The history to send. */
  history: T[];
  /** The check of that history. */
  validation: V;
  /** How many tool results were recalled to make room. */
  removed: number;
  /** Fitting stopped with the person's latest message still in the request. */
  stoppedAtPersonMessage: boolean;
}

export function pruneToFit<T extends FitItem, V extends FitCheck>(
  history: T[],
  validate: (history: T[]) => V,
  _prune?: (history: T[]) => T[],
  idHistory?: readonly ChatHistoryItem[],
): PruneToFitResult<T, V> {
  const validation = validate(history);
  if (validation.isValid) {
    return {
      history,
      validation,
      removed: 0,
      stoppedAtPersonMessage: false,
    };
  }

  const fitted = recallOldestPostSummaryToolResults(
    history as unknown as ChatHistoryItem[],
    (next) => validate(next as unknown as T[]).isValid,
    idHistory,
  );
  const next = fitted.history as unknown as T[];
  const after = validate(next);
  const lastUser = history.map((item) => item.message.role).lastIndexOf("user");
  return {
    history: next,
    validation: after,
    removed: fitted.recalled,
    stoppedAtPersonMessage: !after.isValid && lastUser >= 0,
  };
}

/** What the person is told when items were left out and the request went on. */
export function prunedNotice(removed: number): string {
  const items = removed === 1 ? "result" : "results";
  return `The conversation no longer fits the model's context window, so the oldest ${removed} tool ${items} after the summary were left out of this request. Recall returns each one by id. Your latest message is kept. Run /compact to make room, or lower maxTokens if it reserves most of the window.`;
}

/** The error when the request cannot be made to fit. */
export function cannotFitMessage(
  result: Pick<
    PruneToFitResult<unknown, FitCheck>,
    "removed" | "stoppedAtPersonMessage" | "validation"
  >,
): string {
  const detail = result.validation.error ?? "the request is too large";
  if (!result.stoppedAtPersonMessage) {
    return `Context length validation failed: ${detail}`;
  }
  const tried =
    result.removed > 0
      ? ` even with the oldest ${result.removed} tool ${result.removed === 1 ? "result" : "results"} left out`
      : "";
  return `Context length validation failed: ${detail}. The request does not fit${tried}, and your latest message is never left out to make room. Run /compact, or lower maxTokens if it reserves most of the window.`;
}
