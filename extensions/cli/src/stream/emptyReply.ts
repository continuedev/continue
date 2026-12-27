import { stopAllowsEmptyRetry } from "core/util/turnEnd.js";

import { logger } from "../util/logger.js";

/** One history item, as far as an empty reply needs to see it. */
interface TurnItem {
  message: { role: string };
  toolCallStates?: readonly unknown[];
}

/** Whether the retry of the reply before this one was already spent. */
export interface EmptyReplyState {
  retried: boolean;
}

/**
 * Whether the request that just came back answered a tool result. Tool
 * results live on the assistant item that made the calls, and an empty reply
 * adds nothing to the history, so that item is still the last one. A message
 * the person steered with, delivered right after those results, sits after
 * that item and does not change what is being answered: the request still
 * ends with the results (Nova Lite answered such a request with nothing in 4
 * of 10, 2026-12-20).
 */
export function repliedToToolResult(history: readonly TurnItem[]): boolean {
  // A `system` item is a notice for the person (a failed hook, say) that can
  // be added mid-turn. The model is not sent it, so it changes nothing here.
  const sent = history.filter((item) => item.message.role !== "system");
  const last = sent[sent.length - 1];
  const calls = (item: TurnItem | undefined) =>
    item?.message.role === "assistant" &&
    (item.toolCallStates?.length ?? 0) > 0;
  if (last?.message.role === "user") return calls(sent[sent.length - 2]);
  return calls(last);
}

/**
 * A reply with no text and no tool call, right after a tool result, is asked
 * for once more instead of ending the turn; the person's own fix was to type
 * "resume" (the editors do the same, gui/src/util/emptyStop.ts). Not after a
 * limit or a filter, which a repeat would hit again, not for the answer to
 * the person's own message, and never twice in a row.
 */
export function shouldRetryEmptyReply(input: {
  content: string;
  toolCalls: number;
  finishReason?: string;
  history: readonly TurnItem[];
  alreadyRetried: boolean;
}): boolean {
  if (input.alreadyRetried || input.toolCalls > 0 || input.content.trim()) {
    return false;
  }
  return (
    stopAllowsEmptyRetry(input.finishReason) &&
    repliedToToolResult(input.history)
  );
}

/** Stops that mean the reply hit a limit; the truncation notice covers them. */
const OUTPUT_LIMIT_STOPS = new Set([
  "length",
  "max_tokens",
  "model_context_window_exceeded",
]);

function isOutputLimitStop(finishReason: string | undefined): boolean {
  return (
    finishReason !== undefined &&
    OUTPUT_LIMIT_STOPS.has(finishReason.trim().toLowerCase())
  );
}

/** What the person is told when a turn ends on a reply with nothing in it. */
export function emptyReplyMessage(finishReason: string | undefined): string {
  return `The model ended the turn without a reply (finish_reason: ${finishReason ?? "not given"}). Send "continue" to ask it again.`;
}

/**
 * The end-of-request step for an empty reply. Returns true when the same
 * request should go out again; otherwise says that the turn ended on nothing,
 * unless the output limit already said so. A reply with text or a tool call
 * clears the state.
 */
export function retryEmptyReply(
  state: EmptyReplyState,
  input: {
    content: string;
    toolCalls: number;
    finishReason?: string;
    /** Already shown to the person, and says more than finish_reason does */
    stopDetail?: string;
    history: readonly TurnItem[];
    /** A compaction request or a Loop run: the Loop driver has its own nudge. */
    skip: boolean;
    onStatusMessage?: (message: string) => void;
  },
): boolean {
  const empty = input.toolCalls === 0 && !input.content.trim();
  if (!empty || input.skip) {
    state.retried = false;
    return false;
  }
  const retry = shouldRetryEmptyReply({
    ...input,
    alreadyRetried: state.retried,
  });
  state.retried = retry;
  if (retry) {
    logger.debug("Empty reply after a tool result; asking again once", {
      finishReason: input.finishReason,
    });
    return true;
  }
  // An output-limit stop has its own notice (noteTruncation), and a stop
  // with a detail has been said; say nothing more
  if (!input.stopDetail && !isOutputLimitStop(input.finishReason)) {
    input.onStatusMessage?.(emptyReplyMessage(input.finishReason));
  }
  return false;
}
