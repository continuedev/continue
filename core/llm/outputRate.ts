import type { ChatMessage, TimedValue } from "../index.js";
import {
  CHARS_PER_TOKEN,
  estimatedRate,
  LIVE_WINDOW_MS,
  MIN_LIVE_MS,
  MIN_RATE_TOKENS,
  outputCharsOf,
  STALL_MS,
} from "./requestTiming.js";

/**
 * The live output rate of a reply while it streams, for the activity line of
 * the IDE and the CLI (plans/io-monitor.md sections 3 and 4.1).
 *
 * What the number is, and what it is not:
 *
 * - Unit: tokens per second of output (reasoning, text and tool-call
 *   arguments), a moving average over the last LIVE_WINDOW_MS (3 s).
 * - Source `measured`: the provider's own running count of completion
 *   tokens, when it sends one more than once while the stream is open. Shown
 *   plainly: "38 tok/s".
 * - Source `estimate`: most providers count only at the end, so the rate is
 *   the characters that arrived, at CHARS_PER_TOKEN (4) per token. Always
 *   shown with "about": "about 42 tok/s".
 * - No rate before MIN_LIVE_MS (1 s) of output, nor (for an estimate) before
 *   MIN_RATE_TOKENS.
 * - It is never the last value kept: samples leave the window as time
 *   passes, so a stream that goes quiet shows a falling rate, then none, and
 *   after STALL_MS (15 s) without data "no data for 15 s" in its place.
 *
 * The meter is plain data (it lives in the webview's redux state and in the
 * CLI's stream loop); every function takes the clock as an argument.
 */
export interface OutputMeter {
  /** The first output arrived */
  firstAt?: number;
  /** The last output arrived */
  lastAt?: number;
  /** Characters of output so far */
  chars: number;
  /** Characters by (latest) arrival time, one sample per SAMPLE_BUCKET_MS step, of the live window */
  samples: { at: number; chars: number }[];
  /** The provider's running completion-token counts of the live window */
  counts?: { at: number; tokens: number }[];
}

/** Arrivals of the same step of this length share a sample: the window stays small. */
export const SAMPLE_BUCKET_MS = 250;

export function newOutputMeter(): OutputMeter {
  return { chars: 0, samples: [] };
}

/**
 * Output arrived at `at`: `chars` characters, and the provider's running
 * count of completion tokens when the chunk carried one. Changes `meter`.
 */
export function noteOutput(
  meter: OutputMeter,
  at: number,
  chars: number,
  countedTokens?: number,
): void {
  if (chars > 0) {
    meter.firstAt ??= at;
    meter.lastAt = at;
    meter.chars += chars;
    const last = meter.samples.at(-1);
    const step = (t: number) => Math.floor(t / SAMPLE_BUCKET_MS);
    if (last && step(at) === step(last.at)) {
      // The sample keeps its latest arrival, so it leaves the window on time
      last.at = at;
      last.chars += chars;
    } else {
      meter.samples.push({ at, chars });
    }
    if (meter.samples[0] && at - meter.samples[0].at > LIVE_WINDOW_MS) {
      meter.samples = meter.samples.filter((s) => at - s.at <= LIVE_WINDOW_MS);
    }
  }
  if (countedTokens !== undefined && countedTokens > 0) {
    const counts = (meter.counts ??= []);
    const last = counts.at(-1);
    // A count that did not grow says nothing new
    if (!last || countedTokens > last.tokens) {
      counts.push({ at, tokens: countedTokens });
    }
    if (at - counts[0].at > LIVE_WINDOW_MS) {
      meter.counts = counts.filter((c) => at - c.at <= LIVE_WINDOW_MS);
    }
  }
}

/** What the chunks of one batch add to the meter. Changes `meter`. */
export function noteOutputMessages(
  meter: OutputMeter,
  at: number,
  messages: readonly ChatMessage[],
): void {
  let chars = 0;
  let counted: number | undefined;
  for (const m of messages) {
    chars += outputCharsOf(m);
    if (m.role === "assistant" && m.usage?.completionTokens) {
      counted = m.usage.completionTokens;
    }
  }
  noteOutput(meter, at, chars, counted);
}

/**
 * The rate now, or nothing when there is none to state: before a second of
 * output, or once the window holds no data.
 */
export function liveOutputRate(
  meter: OutputMeter,
  now: number,
): TimedValue | undefined {
  if (meter.firstAt === undefined) return undefined;
  const sinceFirst = now - meter.firstAt;
  if (sinceFirst < MIN_LIVE_MS) return undefined;

  // The provider's own count, when it sent one twice in the window
  const counts = (meter.counts ?? []).filter(
    (c) => now - c.at <= LIVE_WINDOW_MS,
  );
  if (counts.length >= 2) {
    const first = counts[0];
    const tokens = counts[counts.length - 1].tokens - first.tokens;
    const span = now - first.at;
    if (tokens > 0 && span >= MIN_LIVE_MS) {
      return { value: (tokens * 1000) / span, source: "measured" };
    }
  }

  if (meter.chars / CHARS_PER_TOKEN < MIN_RATE_TOKENS) return undefined;
  return estimatedRate(
    meter.samples.filter((s) => now - s.at <= LIVE_WINDOW_MS),
    sinceFirst,
  );
}

/** How long no output has arrived, once some has. */
export function silentMs(meter: OutputMeter, now: number): number | undefined {
  return meter.lastAt === undefined
    ? undefined
    : Math.max(0, now - meter.lastAt);
}

/** "38 tok/s"; an estimate says so: "about 42 tok/s". */
export function formatOutputRate(rate: TimedValue): string {
  const n = rate.value;
  const number =
    n >= 10
      ? Math.round(n).toLocaleString("en-US")
      : n.toFixed(1).replace(/\.0$/, "");
  return `${rate.source === "estimate" ? "about " : ""}${number} tok/s`;
}

/** "12 s", "2 min 5 s". */
function formatSpan(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s} s`;
  const rest = s % 60;
  return rest ? `${Math.floor(s / 60)} min ${rest} s` : `${s / 60} min`;
}

/** "no data for 12 s". */
export function formatNoData(silent: number): string {
  return `no data for ${formatSpan(silent)}`;
}

/** What the activity line adds to its phase: a rate, or a silence, never both. */
export interface OutputStatus {
  /** "about 42 tok/s" */
  rate?: string;
  /** "no data for 15 s", from STALL_MS of silence on */
  noData?: string;
}

/**
 * `lastDataAt` is the last time anything of the stream arrived when the
 * caller knows better than the meter (a chunk without output counts as data).
 */
export function outputStatus(
  meter: OutputMeter | undefined,
  now: number,
  lastDataAt?: number,
): OutputStatus {
  if (!meter) return {};
  const last = Math.max(meter.lastAt ?? -Infinity, lastDataAt ?? -Infinity);
  if (Number.isFinite(last) && now - last >= STALL_MS) {
    return { noData: formatNoData(now - last) };
  }
  const rate = liveOutputRate(meter, now);
  return rate ? { rate: formatOutputRate(rate) } : {};
}

/**
 * A meter as it stood at `at`, for a view that is handed one now and then
 * and ticks on its own clock in between (the CLI's status row).
 */
export interface OutputReading {
  meter: OutputMeter;
  at: number;
}

/** A reading older than this is no longer the stream's present. */
export const READING_FRESH_MS = 1_500;

/**
 * The status from a reading. While readings keep coming the rate is the one
 * at the reading's own time (the meter holds nothing later). When none has
 * come for READING_FRESH_MS the stream is quiet, and the clock is `now`: the
 * rate falls, goes, and the silence is said.
 */
export function readingStatus(
  reading: OutputReading | undefined,
  now: number,
): OutputStatus {
  if (!reading) return {};
  const fresh = now - reading.at <= READING_FRESH_MS;
  // Something of the stream arrived at `at`, output or not
  return outputStatus(reading.meter, fresh ? reading.at : now, reading.at);
}
