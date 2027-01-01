import { encodingForModel as gptEncodingForModel } from "js-tiktoken";
import type { ChatHistoryItem, MessagePart } from "..";
import { BuiltInToolNames } from "../tools/builtIn";
import { sendAttachmentsOnce } from "../util/contextReferences";
import {
  removedToolResultStub,
  withRemovedParts,
} from "../util/contextRemoval";
import {
  renderContextItems,
  renderContextItemsWithStatus,
} from "../util/messageContent";
import { autodetectTemplateType } from "./autodetect";
import { countBounded, memoFor } from "./boundedTokenCount";
import { CORRECTION_HEADROOM } from "./contextOverflow";
import {
  type ContextClass,
  CONTEXT_THRESHOLDS,
  contextLimits,
  countingSafetyBuffer,
  outputReserve,
} from "./contextThresholds";
import { getAdjustedTokenCountFromModel } from "./getAdjustedTokenCount";
import llamaTokenizer from "./llamaTokenizer.js";
import { chatMessageIsEmpty } from "./messages";
import type { PromptSegment } from "./promptSegments";

/**
 * What the context window holds, by category: a first slice of the J0
 * `contextBreakdown` of plans/research/area-caching-cost-visibility.md, used by
 * the IDE's context meter. Pure, with no node imports, so the GUI webview can
 * use it: it reads the request's segments (the tools and the system message as
 * split by `describeChatRequest`) and the session history the request is built
 * from, and changes nothing that is sent.
 *
 * History sizes use the model tokenizer (the same encodings as
 * core/llm/countTokens.ts), and an image counts as core's flat 1,024 tokens
 * (`countImageTokens`). Four characters per token remains as a cheap
 * pre-check (`cheap: true`) far below a threshold. Segment sizes are those
 * the request manifest already carries. When the provider has reported a
 * total, every category is scaled to it and the split is marked as estimated.
 * See plans/research/context-usage-breakdown.md.
 *
 * The tokenizer is loaded here rather than through countTokens.ts: that file
 * starts Node worker pools, and the GUI webview cannot.
 */

export type ContextCategoryKey =
  | "system"
  | "tools"
  | "rules"
  | "summary"
  | "context"
  | "user"
  | "assistant"
  | "toolCalls"
  | "toolResults"
  | "terminal"
  | "images"
  | "reasoning"
  | "other";

/** Display order: the request's own order, setup first, then the conversation. */
export const CONTEXT_CATEGORIES: ReadonlyArray<{
  key: ContextCategoryKey;
  label: string;
}> = [
  { key: "system", label: "System prompt" },
  { key: "tools", label: "Tool definitions" },
  { key: "rules", label: "Rules and instructions" },
  { key: "summary", label: "Conversation summary" },
  { key: "context", label: "Attached context" },
  { key: "user", label: "Your messages" },
  { key: "assistant", label: "Replies" },
  { key: "toolCalls", label: "Tool calls" },
  { key: "toolResults", label: "Tool results" },
  { key: "terminal", label: "Terminal output" },
  { key: "images", label: "Images" },
  { key: "reasoning", label: "Reasoning" },
  { key: "other", label: "Not itemised" },
];

/** Characters per token for the cheap pre-check (core/llm/promptSegments.ts). */
export const CHARS_PER_TOKEN = 4;
/**
 * chars/4 can undercount a hash, JSON or a blob by this factor (about one
 * token per character). A cheap total times this still under a threshold is
 * far enough below that the tokenizer is not needed.
 */
export const CHEAP_UNDERCOUNT = 4;
/** Default encoding when no model name is given (core/llm/countTokens.ts). */
export const DEFAULT_COUNT_MODEL = "llama2";
/** What core counts for one image (core/llm/countTokens.ts countImageTokens). */
export const IMAGE_TOKENS = 1024;
/**
 * A provider count more than this many times the estimate is not shared out:
 * the estimate does not describe that request (a history that changed since,
 * tools counted differently), so scaling would inflate every category. The
 * difference is shown as "Not itemised" instead.
 */
export const MAX_SCALE_FACTOR = 2;
/** Items smaller than this are not listed among the largest. */
export const LARGEST_ITEM_MIN_TOKENS = 500;
export const LARGEST_ITEM_COUNT = 3;

export interface ContextCategory {
  key: ContextCategoryKey;
  label: string;
  tokens: number;
  /** Share of the window, 0..1; of the used total when the window is unknown. */
  share: number;
}

export interface ContextItemSize {
  category: ContextCategoryKey;
  /** "Read src/x.ts", "@ file README.md", "Your message". */
  label: string;
  tokens: number;
}

export interface ContextBreakdown {
  /** Categories with any tokens, in `CONTEXT_CATEGORIES` order. */
  categories: ContextCategory[];
  /** Tokens the context holds: the reported total when scaled, else the estimate. */
  usedTokens: number;
  /** The tokenizer count before any scaling (chars/4 when `cheap`). */
  estimatedTokens: number;
  /**
   * True when the categories were scaled to a provider-reported total: the
   * total is the provider's, the split between categories is estimated.
   */
  scaled: boolean;
  /** The model's window, when known. */
  window?: number;
  /** Kept back for the reply and the counting buffer, when the window is known. */
  reservedTokens?: number;
  /** Room left before the reserve, when the window is known. */
  freeTokens?: number;
  /**
   * Where the chat starts dropping the oldest messages, a block at a time
   * (the force threshold of contextThresholds.ts), when the window is known.
   * The IDE has no automatic compaction.
   */
  pruneAtTokens?: number;
  /** Used share of the window, 0..1 (may pass 1 when over). */
  fraction?: number;
  /** The biggest single items, largest first. */
  largest: ContextItemSize[];
}

export interface ContextBreakdownInput {
  /** The request's segments (`describeChatRequest`); history-region ones are ignored. */
  segments: PromptSegment[];
  /** The session history the request is built from. */
  history: ChatHistoryItem[];
  /** The model's context window. */
  contextLength?: number;
  /** The model's reply limit (`completionOptions.maxTokens`). */
  maxTokens?: number;
  /** Local server or hosted provider: which thresholds apply. Cloud if unset. */
  contextClass?: ContextClass;
  /** The provider's count for this context, when one is known. */
  reportedTokens?: number;
  /** Model id whose tokenizer counts the history. Default llama2. */
  modelName?: string;
  /**
   * Count at four characters per token. Used only as a cheap pre-check far
   * below a threshold; planning, hold, the meter and C117 count with the
   * tokenizer.
   */
  cheap?: boolean;
}

/** Four characters per token: the cheap pre-check, not a planning count. */
export function estimateTextTokens(text: string | undefined): number {
  return text ? Math.ceil(text.length / CHARS_PER_TOKEN) : 0;
}

/** True when even a worst-case tokenizer count of `cheapTokens` stays under `threshold`. */
export function farBelowThreshold(
  cheapTokens: number,
  threshold: number,
): boolean {
  return cheapTokens * CHEAP_UNDERCOUNT < threshold;
}

let gptEncoding: {
  encode: (text: string, allowed?: "all", disallowed?: []) => number[];
} | null = null;

function encodeLength(text: string, modelName: string): number {
  const modelType = autodetectTemplateType(modelName);
  if (!modelType || modelType === "none") {
    if (!gptEncoding) gptEncoding = gptEncodingForModel("gpt-4");
    return gptEncoding.encode(text, "all", []).length;
  }
  return llamaTokenizer.encode(text).length;
}

/**
 * Tokens of `text` as core prune counts them: the model's tokenizer, bounded
 * slices of a long unbroken run, and the Claude/Gemini/Mistral adjustment.
 */
export function countModelTokens(
  text: string | undefined,
  modelName = DEFAULT_COUNT_MODEL,
): number {
  if (!text) return 0;
  const memo = memoFor(modelName);
  const known = memo.get(text);
  // Memo stores the tokenizer count; the model adjustment is applied after,
  // as countTokens does, so a shared memo cannot apply it twice.
  const base =
    known ?? countBounded((piece) => encodeLength(piece, modelName), text);
  if (known === undefined) memo.set(text, base);
  return getAdjustedTokenCountFromModel(base, modelName);
}

function textTokens(
  text: string | undefined,
  input: Pick<ContextBreakdownInput, "cheap" | "modelName">,
): number {
  return input.cheap
    ? estimateTextTokens(text)
    : countModelTokens(text, input.modelName);
}

/**
 * The reserve core keeps out of the input budget (compileChatMessages): the
 * counting safety buffer and the room for the reply (contextThresholds.ts).
 */
export function reservedTokensFor(window: number, maxTokens?: number): number {
  return Math.round(
    countingSafetyBuffer(window) + outputReserve(window, maxTokens),
  );
}

function segmentCategory(segment: PromptSegment): ContextCategoryKey | null {
  if (segment.region === "history") return null;
  if (segment.region === "tools" || segment.source === "format") return "tools";
  switch (segment.source) {
    case "rules":
    case "memory":
    case "tail":
    case "task-list":
      return "rules";
    case "summary":
      return "summary";
    default:
      return "system";
  }
}

/** The history the request carries: what follows the newest summary. */
export function historyAfterSummary(
  history: ChatHistoryItem[],
): ChatHistoryItem[] {
  for (let i = history.length - 1; i >= 0; i--) {
    if (history[i].conversationSummary) return history.slice(i + 1);
  }
  return history;
}

function partsOf(content: unknown): MessagePart[] {
  if (Array.isArray(content)) return content as MessagePart[];
  return typeof content === "string" ? [{ type: "text", text: content }] : [];
}

function partTokens(
  parts: MessagePart[],
  input: Pick<ContextBreakdownInput, "cheap" | "modelName">,
): { text: number; images: number } {
  let text = 0;
  let images = 0;
  for (const part of parts) {
    if (part.type === "imageUrl") images += IMAGE_TOKENS;
    else if (part.type === "text") text += textTokens(part.text, input);
  }
  return { text, images };
}

function shorten(s: string, max = 48): string {
  const one = s.replace(/\s+/g, " ").trim();
  return one.length > max ? `${one.slice(0, max - 1)}…` : one;
}

/** "Read src/x.ts", "run_terminal_command npm test": the tool and its main argument. */
export function describeToolCall(name: string, args: unknown): string {
  let parsed: Record<string, unknown> | undefined;
  if (typeof args === "string") {
    try {
      parsed = JSON.parse(args);
    } catch {
      parsed = undefined;
    }
  } else if (args && typeof args === "object") {
    parsed = args as Record<string, unknown>;
  }
  const main = parsed
    ? [
        "filepath",
        "path",
        "file",
        "command",
        "query",
        "url",
        "pattern",
        "dirPath",
      ]
        .map((k) => parsed?.[k])
        .find((v): v is string => typeof v === "string" && v.length > 0)
    : undefined;
  const verb = name === BuiltInToolNames.ReadFile ? "Read" : name;
  return shorten(main ? `${verb} ${main}` : verb);
}

/**
 * The estimate for each category of the context, scaled to the reported total
 * when one is given.
 */
export function computeContextBreakdown(
  input: ContextBreakdownInput,
): ContextBreakdown {
  const totals = new Map<ContextCategoryKey, number>();
  const items: ContextItemSize[] = [];
  const add = (key: ContextCategoryKey, tokens: number, label?: string) => {
    if (tokens <= 0) return;
    totals.set(key, (totals.get(key) ?? 0) + tokens);
    if (label) items.push({ category: key, label, tokens });
  };

  for (const segment of input.segments) {
    const key = segmentCategory(segment);
    if (key) add(key, segment.tokens);
  }

  // The same walk as constructMessages: the newest summary cuts the history,
  // tool messages are rebuilt from the assistant's tool call states, and empty
  // messages are left out.
  // What the person removed ("Choose what to keep") counts as its stub, and a
  // removed old turn not at all (core/util/contextRemoval.ts). A repeated
  // attachment counts as its stub, as sent (core/util/contextReferences.ts).
  const sentHistory = sendAttachmentsOnce(
    historyAfterSummary(input.history)
      .filter((original) => !original.removedByUser?.turn)
      .map(withRemovedParts),
  );
  for (const item of sentHistory) {
    const removedResults = item.removedByUser?.toolResults ?? [];
    const removedCtx = item.removedByUser?.contextItems ?? [];
    const message = item.message;
    if (
      message.role === "system" ||
      message.role === "tool" ||
      chatMessageIsEmpty(message)
    ) {
      continue;
    }
    if (message.role === "user") {
      (item.contextItems ?? []).forEach((ctx, i) => {
        if (!ctx.content?.trim()) return;
        add(
          "context",
          textTokens(`${ctx.content}\n`, input),
          removedCtx.includes(i)
            ? undefined
            : shorten(ctx.description || ctx.name || "Attached context"),
        );
      });
      const { text, images } = partTokens(partsOf(message.content), input);
      add("user", text, "Your message");
      add("images", images, "Image");
      continue;
    }
    if (message.role === "thinking") {
      const { text } = partTokens(partsOf(message.content), input);
      add(
        "reasoning",
        text +
          textTokens(message.redactedThinking, input) +
          textTokens(message.signature, input),
        "Reasoning",
      );
      continue;
    }
    if (message.role === "assistant") {
      const { text, images } = partTokens(partsOf(message.content), input);
      add("assistant", text, "Reply");
      add("images", images);
      for (const call of message.toolCalls ?? []) {
        add(
          "toolCalls",
          textTokens(JSON.stringify(call), input),
          `Call ${describeToolCall(call.function?.name ?? "tool", call.function?.arguments)}`,
        );
      }
      for (const state of item.toolCallStates ?? []) {
        const name = state.toolCall?.function?.name ?? "tool";
        const terminal = name === BuiltInToolNames.RunTerminalCommand;
        const full = state.output
          ? terminal
            ? renderContextItemsWithStatus(state.output)
            : renderContextItems(state.output)
          : "";
        const label = describeToolCall(
          name,
          state.parsedArgs ?? state.toolCall?.function?.arguments,
        );
        const removed = !!full && removedResults.includes(state.toolCallId);
        add(
          terminal ? "terminal" : "toolResults",
          textTokens(
            removed ? removedToolResultStub(label, full.length) : full,
            input,
          ),
          removed ? undefined : label,
        );
      }
    }
  }

  const estimatedTokens = [...totals.values()].reduce((a, b) => a + b, 0);
  const reported = input.reportedTokens;
  // With a provider count, the total is that count, so it matches the meter
  // (which shows the provider's count) and the shares add up to it. Up to
  // MAX_SCALE_FACTOR times the estimate it is shared out by size; past that
  // the categories stay as estimated and the rest is "Not itemised".
  const scaled = reported !== undefined && reported > 0 && estimatedTokens > 0;
  const unexplained =
    scaled && reported > estimatedTokens * MAX_SCALE_FACTOR
      ? reported - estimatedTokens
      : 0;
  const factor = scaled && !unexplained ? reported / estimatedTokens : 1;
  if (unexplained) totals.set("other", unexplained);
  const usedTokens = scaled ? reported : estimatedTokens;

  const window =
    input.contextLength && input.contextLength > 0
      ? input.contextLength
      : undefined;
  const denominator = window ?? (usedTokens || 1);

  const categories: ContextCategory[] = [];
  for (const { key, label } of CONTEXT_CATEGORIES) {
    const raw = totals.get(key);
    if (!raw) continue;
    const tokens = Math.round(raw * factor);
    categories.push({ key, label, tokens, share: tokens / denominator });
  }

  const largest = items
    .map((i) => ({ ...i, tokens: Math.round(i.tokens * factor) }))
    .filter((i) => i.tokens >= LARGEST_ITEM_MIN_TOKENS)
    .sort((a, b) => b.tokens - a.tokens)
    .slice(0, LARGEST_ITEM_COUNT);

  const result: ContextBreakdown = {
    categories,
    usedTokens,
    estimatedTokens,
    scaled,
    largest,
  };
  if (window) {
    const reservedTokens = reservedTokensFor(window, input.maxTokens);
    result.window = window;
    result.reservedTokens = reservedTokens;
    const cls = input.contextClass ?? "cloud";
    const limits = contextLimits(window, input.maxTokens, cls);
    // Local force matches GUI forceAtTokens: 85% of the window, less the
    // 5% headroom core keeps for usage calibration.
    result.pruneAtTokens =
      cls === "local"
        ? Math.floor(
            (window * CONTEXT_THRESHOLDS.local.force) / CORRECTION_HEADROOM,
          )
        : limits.forceAt;
    result.freeTokens = Math.max(0, window - reservedTokens - usedTokens);
    result.fraction = usedTokens / window;
  }
  return result;
}
