import type {
  ChatMessage,
  RequestTiming,
  TimedValue,
  Usage,
} from "../index.js";
import { formatOutputRate } from "./outputRate.js";
import { totalInputTokens } from "./utils/cacheStats.js";

/**
 * The I/O record: what went in and out per model since the app started
 * (plans/io-monitor.md sections 4.4 and 5). Counts, sizes, durations and
 * names only: no prompt, no reply, no argument. It is kept in memory, never
 * written to disk, never sent anywhere but to this app's own views, and it
 * is empty again after a restart.
 *
 * Shape, and room for MCP: a snapshot is a list of rows per kind of subject.
 * Today the one kind is `model` (a provider and model id). A server's
 * counters would be a second list on the same snapshot (`servers`, rows of
 * kind `mcp-server` built from the same `RateStat` and `DurationStat`), so
 * they would be recorded on the same `IoMonitor`, travel in the same
 * `ioMonitor/record` message and be read by the same views.
 */

/** A value the provider or server did not give. */
export const UNSPECIFIED = "unspecified";

export type IoOutcome = "success" | "error" | "cancelled";

/** Rates of the requests that had one, in tokens per second. */
export interface RateStat {
  /** Requests that had a rate */
  count: number;
  average: number;
  last: number;
  min: number;
  max: number;
  /** How many of them were estimates from characters, not counts */
  estimated: number;
  /** The last one's source */
  lastSource: TimedValue["source"];
}

/** Durations of the requests that had one, in milliseconds. */
export interface DurationStat {
  count: number;
  averageMs: number;
  lastMs: number;
  slowestMs: number;
}

/** One request's figures: the input side, and what came back. */
export interface ModelRequestFigures {
  /** When the request ended (this client's clock) */
  at: number;
  outcome: IoOutcome;
  /** Tokens of the whole prompt, cached part included, by the provider's count; absent when it sent none */
  promptTokens?: number;
  /** Of those, read from the provider's cache; absent when it does not say */
  cachedTokens?: number;
  /** Tokens of the reply: the provider's count, or an estimate from characters */
  outputTokens?: TimedValue;
  /** Time to the first output, by this client's clock */
  firstTokenMs?: number;
  /** How fast the server read the prompt; only a server that times it says */
  promptRate?: TimedValue;
  outputRate?: TimedValue;
  /** Times the request was tried again before this end */
  retries: number;
}

export interface ModelIoRecord {
  kind: "model";
  /** `provider/model` */
  key: string;
  provider: string;
  model: string;
  /** The configured name, when the request had one */
  title?: string;
  /** Requests that ended, however they ended */
  requests: number;
  /** Of those, ended with an error */
  failures: number;
  /** Of those, stopped by the person or the app */
  cancelled: number;
  /** Tries after a failed one (a rate limit, a dropped connection) */
  retries: number;
  /** Prompt tokens of the requests that reported them */
  promptTokens: number;
  /** Cached prompt tokens; absent while no request has reported any count */
  cachedTokens?: number;
  /** Reply tokens */
  outputTokens: number;
  /** Some of `outputTokens` is estimated from characters */
  outputTokensEstimated: boolean;
  outputRate?: RateStat;
  firstToken?: DurationStat;
  promptRate?: RateStat;
  last?: ModelRequestFigures;
}

export interface IoSnapshot {
  /** When counting began: the app's start, or the last reset */
  since: number;
  models: ModelIoRecord[];
}

/** The record of one provider and model in a snapshot, if it was used. */
export function selectModelRecord(
  snapshot: IoSnapshot | undefined,
  provider: string,
  model: string,
): ModelIoRecord | undefined {
  return snapshot?.models.find(
    (r) => r.provider === provider && r.model === model,
  );
}

/** What the end of one model request hands over. */
export interface ModelRequestEnd {
  provider: string;
  model: string;
  title?: string;
  outcome: IoOutcome;
  usage?: Usage;
  timing?: RequestTiming;
  retries?: number;
}

function addRate(stat: RateStat | undefined, v: TimedValue): RateStat {
  const estimated = v.source === "estimate" ? 1 : 0;
  if (!stat) {
    return {
      count: 1,
      average: v.value,
      last: v.value,
      min: v.value,
      max: v.value,
      estimated,
      lastSource: v.source,
    };
  }
  const count = stat.count + 1;
  return {
    count,
    average: stat.average + (v.value - stat.average) / count,
    last: v.value,
    min: Math.min(stat.min, v.value),
    max: Math.max(stat.max, v.value),
    estimated: stat.estimated + estimated,
    lastSource: v.source,
  };
}

function addDuration(stat: DurationStat | undefined, ms: number): DurationStat {
  if (!stat) return { count: 1, averageMs: ms, lastMs: ms, slowestMs: ms };
  const count = stat.count + 1;
  return {
    count,
    averageMs: stat.averageMs + (ms - stat.averageMs) / count,
    lastMs: ms,
    slowestMs: Math.max(stat.slowestMs, ms),
  };
}

/** The figures of one request, from its usage and its timing record. */
export function requestFigures(
  end: ModelRequestEnd,
  at: number,
): ModelRequestFigures {
  const { usage, timing } = end;
  // All of the prompt as the provider counted it: on the providers whose
  // `promptTokens` leave the cached part out, that part is added back
  const promptTokens =
    (usage ? totalInputTokens(end.provider, end.model, usage) : 0) ||
    timing?.promptTokens;
  const cached =
    usage?.promptTokensDetails?.cachedTokens ??
    (timing?.prefill ? timing.prefill.cached : undefined);
  const promptPerSecond = timing?.prefill?.rate ?? usage?.promptTokensPerSecond;
  return {
    at,
    outcome: end.outcome,
    ...(promptTokens ? { promptTokens } : {}),
    ...(cached !== undefined ? { cachedTokens: cached } : {}),
    ...(timing?.outputTokens ? { outputTokens: timing.outputTokens } : {}),
    ...(timing?.firstTokenMs
      ? { firstTokenMs: timing.firstTokenMs.value }
      : {}),
    ...(promptPerSecond
      ? { promptRate: { value: promptPerSecond, source: "server" as const } }
      : {}),
    ...(timing?.outputRate ? { outputRate: timing.outputRate } : {}),
    retries: end.retries ?? 0,
  };
}

/** The counters. One per process (`ioMonitor`); tests make their own. */
export class IoMonitor {
  private since: number;
  private models = new Map<string, ModelIoRecord>();

  constructor(private readonly now: () => number = Date.now) {
    this.since = now();
  }

  /** A model request ended. */
  recordModelRequest(end: ModelRequestEnd): void {
    const key = `${end.provider}/${end.model}`;
    const figures = requestFigures(end, this.now());
    const r: ModelIoRecord = this.models.get(key) ?? {
      kind: "model",
      key,
      provider: end.provider,
      model: end.model,
      requests: 0,
      failures: 0,
      cancelled: 0,
      retries: 0,
      promptTokens: 0,
      outputTokens: 0,
      outputTokensEstimated: false,
    };
    if (end.title) r.title = end.title;
    r.requests++;
    if (end.outcome === "error") r.failures++;
    if (end.outcome === "cancelled") r.cancelled++;
    r.retries += figures.retries;
    r.promptTokens += figures.promptTokens ?? 0;
    if (figures.cachedTokens !== undefined) {
      r.cachedTokens = (r.cachedTokens ?? 0) + figures.cachedTokens;
    }
    if (figures.outputTokens) {
      r.outputTokens += figures.outputTokens.value;
      if (figures.outputTokens.source === "estimate") {
        r.outputTokensEstimated = true;
      }
    }
    if (figures.outputRate) {
      r.outputRate = addRate(r.outputRate, figures.outputRate);
    }
    if (figures.firstTokenMs !== undefined) {
      r.firstToken = addDuration(r.firstToken, figures.firstTokenMs);
    }
    if (figures.promptRate) {
      r.promptRate = addRate(r.promptRate, figures.promptRate);
    }
    r.last = figures;
    this.models.set(key, r);
  }

  /** A copy of the record, the model used last first. */
  snapshot(): IoSnapshot {
    const models = [...this.models.values()]
      .map((r) => structuredClone(r))
      .sort((a, b) => (b.last?.at ?? 0) - (a.last?.at ?? 0));
    return { since: this.since, models };
  }

  /** Start over, as a restart does. */
  reset(): void {
    this.models.clear();
    this.since = this.now();
  }
}

/** This process's record. Memory only. */
export const ioMonitor = new IoMonitor();

/**
 * One request on its way to the record: counts its retries as their notices
 * pass, and writes the request when it ends.
 */
export class RequestIoTally {
  private retries = 0;

  constructor(
    private readonly provider: string,
    private readonly model: string,
    private readonly title: string | undefined,
    private readonly monitor: IoMonitor = ioMonitor,
  ) {}

  /** A retry notice passed (core/llm/retryNotice.ts); its end is not a try. */
  retryNotice(chunk: ChatMessage): void {
    if (chunk.role === "assistant" && chunk.retryNotice !== "end") {
      this.retries++;
    }
  }

  /** The request ended; a request still in progress is not written. */
  end(
    outcome: IoOutcome | "in_progress",
    timing: RequestTiming | undefined,
    usage: Usage | undefined,
  ): void {
    if (outcome === "in_progress") return;
    this.monitor.recordModelRequest({
      provider: this.provider,
      model: this.model,
      title: this.title,
      outcome,
      usage,
      timing,
      retries: this.retries,
    });
  }
}

// ---------------------------------------------------------------- wording

/** "41,200": a count in full, as the record shows it. */
export function formatTokenCount(n: number): string {
  return Math.round(n).toLocaleString("en-US");
}

/** "1.8 s", "86 s", "2 min 5 s": a duration from this client's clock. */
export function formatDuration(ms: number): string {
  const s = ms / 1000;
  if (s < 10) return `${s.toFixed(1)} s`;
  if (s < 60) return `${Math.round(s)} s`;
  const whole = Math.round(s);
  const rest = whole % 60;
  const min = Math.floor(whole / 60);
  return rest ? `${min} min ${rest} s` : `${min} min`;
}

/** "41,200 (38,900 cached)"; the cached part is "unspecified" when not reported. */
export function formatTokensIn(
  promptTokens: number | undefined,
  cachedTokens: number | undefined,
): string {
  if (!promptTokens) return UNSPECIFIED;
  const cached =
    cachedTokens === undefined
      ? `cached ${UNSPECIFIED}`
      : `${formatTokenCount(cachedTokens)} cached`;
  return `${formatTokenCount(promptTokens)} (${cached})`;
}

/** "1,240", or "about 1,240" for a count estimated from characters. */
export function formatTokensOut(
  tokens: number | undefined,
  estimated: boolean,
): string {
  if (!tokens) return UNSPECIFIED;
  return `${estimated ? "about " : ""}${formatTokenCount(tokens)}`;
}

/** One rate with its source's wording, or "unspecified". */
export function formatRate(rate: TimedValue | undefined): string {
  return rate ? formatOutputRate(rate) : UNSPECIFIED;
}

/** "about 38 tok/s": the average says "about" when any part of it was estimated. */
export function formatAverageRate(stat: RateStat | undefined): string {
  if (!stat) return UNSPECIFIED;
  return formatOutputRate({
    value: stat.average,
    source: stat.estimated > 0 ? "estimate" : "measured",
  });
}

/** The last request's rate of a stat. */
export function formatLastRate(stat: RateStat | undefined): string {
  if (!stat) return UNSPECIFIED;
  return formatOutputRate({ value: stat.last, source: stat.lastSource });
}

/** The cells of one model's row, as text. A value that is not known says so. */
export interface ModelIoRow {
  key: string;
  /** "Claude Haiku 4.5 (bedrock)", or "provider/model" without a name */
  name: string;
  requests: string;
  failures: string;
  retries: string;
  tokensIn: string;
  tokensOut: string;
  outputRateAverage: string;
  outputRateLast: string;
  firstTokenAverage: string;
  firstTokenLast: string;
  /** How fast the server read the prompt; hosted providers do not report it */
  promptRate: string;
}

export function describeModelRecord(r: ModelIoRecord): ModelIoRow {
  return {
    key: r.key,
    name: r.title ? `${r.title} (${r.provider})` : r.key,
    requests: formatTokenCount(r.requests),
    failures: formatTokenCount(r.failures),
    retries: formatTokenCount(r.retries),
    tokensIn: formatTokensIn(r.promptTokens, r.cachedTokens),
    tokensOut: formatTokensOut(r.outputTokens, r.outputTokensEstimated),
    outputRateAverage: formatAverageRate(r.outputRate),
    outputRateLast: formatLastRate(r.outputRate),
    firstTokenAverage: r.firstToken
      ? formatDuration(r.firstToken.averageMs)
      : UNSPECIFIED,
    firstTokenLast: r.firstToken
      ? formatDuration(r.firstToken.lastMs)
      : UNSPECIFIED,
    promptRate: formatAverageRate(r.promptRate),
  };
}

/** The input side of one request, as text: each value or "unspecified". */
export interface RequestInputRow {
  promptTokens: string;
  cachedTokens: string;
  firstToken: string;
  promptRate: string;
}

export function describeRequestInput(
  f: Pick<
    ModelRequestFigures,
    "promptTokens" | "cachedTokens" | "firstTokenMs" | "promptRate"
  >,
): RequestInputRow {
  return {
    promptTokens: f.promptTokens
      ? formatTokenCount(f.promptTokens)
      : UNSPECIFIED,
    cachedTokens:
      f.cachedTokens === undefined
        ? UNSPECIFIED
        : formatTokenCount(f.cachedTokens),
    firstToken:
      f.firstTokenMs === undefined
        ? UNSPECIFIED
        : formatDuration(f.firstTokenMs),
    promptRate: formatRate(f.promptRate),
  };
}
