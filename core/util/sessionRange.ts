/**
 * Range reads and compaction checkpoints over a v1 session log.
 *
 * Replaying a log already keeps every item as stored. This module reads
 * only the summaries a save must not strip, decodes a slice of items for
 * `history/loadRange`, and treats each `conversationSummary` as a
 * checkpoint: the turns before it stay in the log, and a later load can
 * ask for a range instead of the whole history.
 *
 * Node only.
 */
import type { ChatHistoryItem } from "../index.js";

import {
  decodeItem,
  type BlobSource,
  type DecodeStats,
} from "./sessionBlobs.js";
import type { ReplayResult } from "./sessionLog.js";
import { slimHistory, slimItem } from "./slimHistory.js";

/** A conversation summary on one history item: a compaction checkpoint. */
export interface CompactionCheckpoint {
  /** History index of the item that holds the summary. */
  index: number;
  /**
   * History length when the summary was written, when the item recorded
   * it (`conversationSummaryHistoryLength`).
   */
  historyLength?: number;
}

/** The summary fields a stale save must not strip. */
export interface ItemSummary {
  conversationSummary: string;
  conversationSummaryHistoryLength?: number;
}

/** `history/loadRange`: items `[from, to)` of a session. */
export interface SessionHistoryRange {
  sessionId: string;
  from: number;
  to: number;
  /** Total items in the session. */
  length: number;
  items: ChatHistoryItem[];
  /** Compaction checkpoints in the session, oldest first. */
  checkpoints: CompactionCheckpoint[];
}

/** An encoded object, unwrapped if it was escaped (`sessionBlobs.ts`). */
function unwrap(encoded: unknown): any {
  return encoded && typeof encoded === "object" && "$esc" in (encoded as object)
    ? (encoded as any).$esc
    : encoded;
}

/** The summary on a decoded history item, if it has one. */
export function summaryOfDecodedItem(item: unknown): ItemSummary | undefined {
  const summary = (item as ChatHistoryItem | undefined)?.conversationSummary;
  if (typeof summary !== "string" || summary === "") return undefined;
  const length = (item as ChatHistoryItem).conversationSummaryHistoryLength;
  return {
    conversationSummary: summary,
    ...(typeof length === "number"
      ? { conversationSummaryHistoryLength: length }
      : {}),
  };
}

/**
 * The summary on an item as the log stores it. Only that field is decoded:
 * tool-output blobs of the same item are not read.
 */
export function summaryOfEncodedItem(
  item: unknown,
  readBlob: BlobSource,
  stats: DecodeStats = { missing: new Set() },
): ItemSummary | undefined {
  const obj = unwrap(item);
  if (!obj || typeof obj !== "object") return undefined;
  if (obj.conversationSummary === undefined) return undefined;
  const summary = decodeItem<unknown>(obj.conversationSummary, readBlob, stats);
  if (typeof summary !== "string" || summary === "") return undefined;
  const length = obj.conversationSummaryHistoryLength;
  return {
    conversationSummary: summary,
    ...(typeof length === "number"
      ? { conversationSummaryHistoryLength: length }
      : {}),
  };
}

/** Summaries of every item, from items as the log stores them. */
export function summariesOfEncodedItems(
  items: readonly unknown[],
  readBlob: BlobSource,
): (ItemSummary | undefined)[] {
  return items.map((item) => summaryOfEncodedItem(item, readBlob));
}

/** Summaries of decoded history items. */
export function summariesOfDecodedItems(
  items: readonly unknown[],
): (ItemSummary | undefined)[] {
  return items.map((item) => summaryOfDecodedItem(item));
}

/** True when the encoded item holds a conversation summary. */
export function encodedItemHasSummary(item: unknown): boolean {
  const obj = unwrap(item);
  return (
    !!obj &&
    typeof obj === "object" &&
    obj.conversationSummary !== undefined &&
    obj.conversationSummary !== ""
  );
}

/** Compaction checkpoints of a replay, oldest first. */
export function checkpointsOfReplay(
  replay: ReplayResult,
): CompactionCheckpoint[] {
  if (replay.checkpoints?.length) return replay.checkpoints;
  const out: CompactionCheckpoint[] = [];
  for (let i = 0; i < replay.items.length; i++) {
    const item = replay.items[i];
    if (!encodedItemHasSummary(item)) continue;
    const obj = unwrap(item);
    const length = obj?.conversationSummaryHistoryLength;
    out.push({
      index: i,
      ...(typeof length === "number" ? { historyLength: length } : {}),
    });
  }
  return out;
}

/** Compaction checkpoints of decoded history, oldest first. */
export function checkpointsOfHistory(
  history: readonly ChatHistoryItem[],
): CompactionCheckpoint[] {
  const out: CompactionCheckpoint[] = [];
  for (let i = 0; i < history.length; i++) {
    if (!history[i]?.conversationSummary) continue;
    const length = history[i].conversationSummaryHistoryLength;
    out.push({
      index: i,
      ...(typeof length === "number" ? { historyLength: length } : {}),
    });
  }
  return out;
}

/** Rebuilds `replay.checkpoints` from the items the replay holds. */
export function refreshReplayCheckpoints(replay: ReplayResult): void {
  const out: CompactionCheckpoint[] = [];
  for (let i = 0; i < replay.items.length; i++) {
    const item = replay.items[i];
    if (!encodedItemHasSummary(item)) continue;
    const obj = unwrap(item);
    const length = obj?.conversationSummaryHistoryLength;
    out.push({
      index: i,
      ...(typeof length === "number" ? { historyLength: length } : {}),
    });
  }
  replay.checkpoints = out;
}

/** `[from, to)` clamped to `[0, length]`. */
export function clampRange(
  from: unknown,
  to: unknown,
  length: number,
): { from: number; to: number } {
  const start = Number.isInteger(from) ? (from as number) : 0;
  const end = Number.isInteger(to) ? (to as number) : length;
  const lo = Math.max(0, Math.min(start, length));
  const hi = Math.max(lo, Math.min(end, length));
  return { from: lo, to: hi };
}

/**
 * Decodes items `[from, to)` of a replay. Items outside the range are not
 * decoded, so their blobs are not read.
 */
export function decodeReplayRange(
  replay: ReplayResult,
  readBlob: BlobSource,
  from: number,
  to: number,
  stats: DecodeStats = { missing: new Set() },
): ChatHistoryItem[] {
  const items: ChatHistoryItem[] = [];
  for (let i = from; i < to; i++) {
    items.push(
      slimItem(decodeItem<ChatHistoryItem>(replay.items[i], readBlob, stats)),
    );
  }
  return items;
}

/** The same range from a history already in memory (a legacy `.json`). */
export function sliceHistoryRange(
  sessionId: string,
  history: ChatHistoryItem[],
  from: unknown,
  to: unknown,
): SessionHistoryRange {
  const slim = slimHistory(history);
  const range = clampRange(from, to, slim.length);
  return {
    sessionId,
    from: range.from,
    to: range.to,
    length: slim.length,
    items: slim.slice(range.from, range.to),
    checkpoints: checkpointsOfHistory(slim),
  };
}

/** Prefix length at which opening from the newest checkpoint is worth it. */
export const OPEN_FROM_CHECKPOINT_MIN = 80;

/** A stand-in for a turn still on disk. Never saved. */
export function historyStub(role: string): ChatHistoryItem {
  const message: ChatHistoryItem["message"] =
    role === "tool"
      ? { role: "tool", content: "", toolCallId: "" }
      : role === "user"
        ? { role: "user", content: "" }
        : role === "thinking"
          ? { role: "thinking", content: "" }
          : role === "system"
            ? { role: "system", content: "" }
            : { role: "assistant", content: "" };
  return {
    message,
    contextItems: [],
    historyUnloaded: true,
  };
}

/**
 * History for opening a session: from the newest compaction checkpoint to
 * the end, plus the person's earlier messages so standing constraints can
 * still be read. Other earlier turns stay stubs until a range is loaded.
 * A short prefix, or no checkpoint, is returned whole.
 */
export function partialHistoryForOpen(history: ChatHistoryItem[]): {
  history: ChatHistoryItem[];
  from: number;
} {
  const last = checkpointsOfHistory(history).at(-1);
  if (!last || last.index < OPEN_FROM_CHECKPOINT_MIN) {
    return { history, from: 0 };
  }
  return {
    from: last.index,
    history: history.map((item, i) => {
      if (i >= last.index || item.message.role === "user") return item;
      return historyStub(item.message.role);
    }),
  };
}

/** True when any item is still a stub. */
export function historyHasUnloaded(
  history: readonly ChatHistoryItem[],
): boolean {
  return history.some((item) => item.historyUnloaded);
}

/** Role of an item as stored, without decoding blobs. */
export function encodedItemRole(item: unknown): string {
  const obj = unwrap(item);
  const role = obj?.message?.role;
  return typeof role === "string" ? role : "";
}
