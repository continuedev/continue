import type { ChatMessage } from "core";
import { renderChatMessage } from "core/util/messageContent";
import {
  normalizeStopReason,
  stopAllowsEmptyRetry,
  stopWasFiltered,
  stopWasOutputLimit,
} from "core/util/turnEnd";

/** One history item, as far as an empty stop needs to see it. */
export interface TurnItem {
  message: { role: string; content?: unknown };
  toolCallStates?: readonly unknown[];
  reasoning?: { text?: string };
}

function messageText(message: TurnItem["message"]): string {
  if (message.content == null) return "";
  return renderChatMessage(message as ChatMessage).trim();
}

/**
 * Sizes of the latest model turn, back to the last user message or tool
 * result. Thinking is not an answer. A history that still ends on the user
 * or a tool result has not had a model turn yet, so lacksReply is false.
 */
export function measureModelTurn(history: readonly TurnItem[]): {
  thinkingChars: number;
  answerChars: number;
  toolCalls: number;
  lacksReply: boolean;
} {
  let thinkingChars = 0;
  let answerChars = 0;
  let toolCalls = 0;
  let sawModelItem = false;
  for (let i = history.length - 1; i >= 0; i--) {
    const item = history[i];
    const role = item.message.role;
    if (role === "user" || role === "tool") break;
    if (role !== "assistant" && role !== "thinking") continue;
    sawModelItem = true;
    if (role === "thinking") {
      thinkingChars += messageText(item.message).length;
      continue;
    }
    answerChars += messageText(item.message).length;
    toolCalls += item.toolCallStates?.length ?? 0;
    const reasoning = item.reasoning?.text?.trim();
    if (reasoning) thinkingChars += reasoning.length;
  }
  return {
    thinkingChars,
    answerChars,
    toolCalls,
    lacksReply: sawModelItem && answerChars === 0 && toolCalls === 0,
  };
}

export function modelTurnLacksReply(history: readonly TurnItem[]): boolean {
  return measureModelTurn(history).lacksReply;
}

/**
 * Whether the model turn at the end of the history answers a tool result.
 * A message the person steered with, sent right after the results, does not
 * change that: the request still ends with them (Nova Lite answered such a
 * request with nothing in 4 of 10, 2026-12-20). A user message after a
 * finished turn does: the item before it is not a tool result.
 */
export function turnFollowsToolResult(history: readonly TurnItem[]): boolean {
  for (let i = history.length - 1; i >= 0; i--) {
    const role = history[i].message.role;
    if (role === "assistant" || role === "thinking") continue;
    if (role === "user") return history[i - 1]?.message.role === "tool";
    return role === "tool";
  }
  return false;
}

/**
 * An agent turn that came back empty right after a tool result is asked
 * once more instead of ending: the person's own fix was to type "resume"
 * (Daybreak Blue, 2026-12-01). Not after a limit or a filter, which a repeat
 * would hit again, not for a first message of the conversation, and never
 * twice in a row.
 */
export function shouldRetryEmptyTurn(input: {
  history: readonly TurnItem[];
  stopReason?: string;
  alreadyRetried?: boolean;
}): boolean {
  if (input.alreadyRetried) return false;
  if (!stopAllowsEmptyRetry(input.stopReason)) return false;
  return (
    modelTurnLacksReply(input.history) && turnFollowsToolResult(input.history)
  );
}

function turnHasReasoning(history: readonly TurnItem[]): boolean {
  for (let i = history.length - 1; i >= 0; i--) {
    const item = history[i];
    const role = item.message.role;
    if (role === "user" || role === "tool") break;
    if (role === "thinking" && messageText(item.message)) return true;
    if (item.reasoning?.text?.trim()) return true;
  }
  return false;
}

/**
 * What to show when the model finished with no answer and no tool call.
 * Undefined when the turn has either. An output-limit stop keeps the
 * sentence that names the cap; a filter, guardrail or refusal stop says the
 * reply was filtered. Any other stop says the turn produced no reply. Stop
 * reasons are matched in any case (providers write them differently).
 */
export function emptyStopDetail(input: {
  history: readonly TurnItem[];
  stopReason?: string;
  /** The provider's own account of the stop; shown even after a partial reply. */
  stopDetail?: string;
  /** Cap that was sent. */
  maxTokens?: number;
  /** Configured cap, when it was higher than what was sent. */
  askedMaxTokens?: number;
  contextLength?: number;
}): string | undefined {
  if (input.stopDetail) return input.stopDetail;
  if (!modelTurnLacksReply(input.history)) return undefined;
  if (
    normalizeStopReason(input.stopReason) === "model_context_window_exceeded"
  ) {
    const window = input.contextLength ?? "unknown";
    const maxOut = input.maxTokens ?? "unknown";
    return (
      `The model stopped because the reply hit the context window (${window} tokens). ` +
      `The output cap sent with the request was ${maxOut} tokens.`
    );
  }
  if (stopWasOutputLimit(input.stopReason)) {
    const maxOut = input.maxTokens;
    const window = input.contextLength ?? "unknown";
    const asked =
      input.askedMaxTokens !== undefined && input.askedMaxTokens !== maxOut
        ? `, config asked for ${input.askedMaxTokens}`
        : "";
    return (
      `The model stopped without a reply because the output limit was reached` +
      `${maxOut !== undefined ? ` (${maxOut} tokens${asked})` : ""}. ` +
      `The context window in use is ${window} tokens. ` +
      `Change either under Models → Configure → Context & cost.`
    );
  }
  if (stopWasFiltered(input.stopReason)) {
    return (
      `The model stopped without a reply because the reply was filtered: ` +
      `a content filter, a guardrail or the model's own refusal held it back. ` +
      `Sending the same request again will most likely be filtered again. ` +
      `Stop reason: ${input.stopReason}.`
    );
  }
  const reasoning = turnHasReasoning(input.history)
    ? " Reasoning from this turn is not a reply."
    : "";
  const stop = input.stopReason ? ` Stop reason: ${input.stopReason}.` : "";
  return `The model stopped without a reply and without a tool call.${reasoning}${stop}`;
}
