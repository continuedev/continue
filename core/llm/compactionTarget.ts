/**
 * The compaction target: one number, in tokens, that says how large a
 * conversation may grow before it is compacted. It is the setting behind the
 * context pressure slider and is stored as `contextManagement.autoCompactTokens`,
 * which the CLI already reads.
 *
 * It is never above what the window can hold (the window less the counting
 * safety buffer and the room for the reply), and never raises the IDE's own
 * marks (contextThresholds.ts): a target higher than they are changes nothing.
 *
 * Why it matters: a prompt cache read is billed for the whole prompt on every
 * request, so a conversation twice as large costs about twice as much per
 * request. On a 1M window the default threshold sits near 985k tokens.
 */
import { BASE_NOTCHES } from "./contextNotches";
import {
  countingSafetyBuffer,
  outputReserve,
  verbatimTailRoom,
  type ContextThresholdShares,
} from "./contextThresholds";

/** The lowest target the slider offers (a smaller one compacts every turn). */
export const MIN_COMPACTION_TARGET = 8_192;

/**
 * The most a target can be: the window less the counting safety buffer and the
 * room kept for the reply. Zero for a window too small to hold either.
 */
export function maxCompactionTarget(
  window: number,
  maxTokens?: number,
): number {
  if (!Number.isFinite(window) || window <= 0) return 0;
  const room =
    window - countingSafetyBuffer(window) - outputReserve(window, maxTokens);
  return Math.max(0, Math.floor(room));
}

/**
 * `tokens` held between the lowest target and the highest the window allows.
 * On a window smaller than the lowest target, the highest wins.
 */
export function clampCompactionTarget(
  tokens: number,
  window: number,
  maxTokens?: number,
): number {
  const max = maxCompactionTarget(window, maxTokens);
  const min = Math.min(MIN_COMPACTION_TARGET, max);
  return Math.min(max, Math.max(min, Math.round(tokens)));
}

/**
 * The stops of the slider, ascending: the usual sizes that fit, the value now
 * (clamped) and, last, the most the window allows. Empty for no usable window.
 */
export function compactionNotches(input: {
  window: number;
  maxTokens?: number;
  current?: number;
}): number[] {
  const max = maxCompactionTarget(input.window, input.maxTokens);
  if (max <= 0) return [];
  const min = Math.min(MIN_COMPACTION_TARGET, max);
  const stops = BASE_NOTCHES.filter((n) => n >= min && n < max);
  const own =
    input.current !== undefined && Number.isFinite(input.current)
      ? [clampCompactionTarget(input.current, input.window, input.maxTokens)]
      : [];
  return [...new Set([...stops, ...own, max])].sort((a, b) => a - b);
}

/**
 * The share of the window a target is, for the label next to the slider:
 * 0 for no window, and never above 1.
 */
export function targetShare(target: number, window: number): number {
  if (!Number.isFinite(window) || window <= 0 || target <= 0) return 0;
  return Math.min(1, target / window);
}

/**
 * The IDE's shares for one class of server, scaled so the force mark (where a
 * compaction is held or run at a tool round) falls at `target` tokens. The
 * prepare mark, the block drop and the verbatim tail scale with it, so the
 * background summary still starts earlier than the force mark, and the tail
 * still fits below it. With no target, or one at or above the force mark, the
 * shares are returned as they are: a target never raises a mark.
 */
export function thresholdsForTarget(
  shares: Readonly<ContextThresholdShares>,
  window: number,
  target?: number,
): Readonly<ContextThresholdShares> {
  if (target === undefined || !Number.isFinite(target) || target <= 0) {
    return shares;
  }
  if (!Number.isFinite(window) || window <= 0) return shares;
  const forceAt = window * shares.force;
  if (target >= forceAt) return shares;
  const scale = target / forceAt;
  return {
    prepare: shares.prepare * scale,
    force: target / window,
    dropTo: shares.dropTo * scale,
    tailShare: shares.tailShare * scale,
    tailMaxTokens: Math.min(shares.tailMaxTokens, verbatimTailRoom(window)),
  };
}
