import type { MCPServerHealth } from "../..";

/** The most of an error's text that is shown */
export const MCP_HEALTH_ERROR_MAX = 600;

/**
 * The most that is kept. Far above what is shown: a text is scrubbed first and
 * cut to MCP_HEALTH_ERROR_MAX after (mcpStatusForWebview.ts), so a secret the
 * shown cut runs through is found whole.
 */
const ERROR_KEPT_MAX = 16_000;

/** The durations the median is taken of: the latest sent calls */
const RECENT_CALLS = 50;

/** A median or a slowest of fewer calls than this says nothing */
export const MCP_RESPONSE_TIME_MIN_CALLS = 5;

/** The most tool names counted, and how many of them are shown */
const TOOLS_COUNTED = 500;
const TOP_TOOLS = 3;

/** How a call to a server's tool ended */
export type McpCallOutcome = "ok" | "failed" | "timed-out";

/**
 * What one MCP server did since the editor (or `cn`) started: how often it
 * connected and went away, and how its calls went. Numbers, times, the names
 * of the tools called and the text of the last connection error, and nothing
 * else: no method here takes a tool's arguments or its result, so neither
 * can be kept. Held in memory
 * only; nothing writes it to disk, and it starts again with the process.
 *
 * The editor's connection (MCPConnection) and the CLI's MCP service both
 * count with this class, so the two report the same things.
 */
export class McpHealthRecorder {
  private since: number | undefined;
  private attemptStartedAt: number | undefined;
  private lastError: string | undefined;
  private lastErrorAt: number | undefined;
  private lastConnectedAt: number | undefined;
  private lastDisconnectedAt: number | undefined;
  private lastConnectMs: number | undefined;
  private lastCallMs: number | undefined;
  private lastToolListChangeAt: number | undefined;
  private recentMs: number[] = [];
  private slowestMs = 0;
  private longestWaitMs: number | undefined;
  private byTool = new Map<string, number>();
  private n = {
    connects: 0,
    disconnects: 0,
    drops: 0,
    calls: 0,
    callsFailed: 0,
    callsTimedOut: 0,
    callsWaited: 0,
    callsNotSent: 0,
    totalCallMs: 0,
    toolListChanges: 0,
    toolListReloads: 0,
  };

  /**
   * When the current state began: the one clock every surface reads (the
   * settings card, the servers-down indicator, the sentence under the name,
   * the history).
   */
  stateSince(): number | undefined {
    return this.since;
  }

  /** A connection attempt starts now (a state that stays "reconnecting" starts one too). */
  attemptStarted(now: number = Date.now()): void {
    this.attemptStartedAt = now;
  }

  /** How long the attempt now running, or the last one, has taken. */
  attemptElapsed(now: number = Date.now()): number | undefined {
    return this.attemptStartedAt === undefined
      ? undefined
      : Math.max(0, now - this.attemptStartedAt);
  }

  /** The connection's state changed from `was` to `next`. */
  state(was: string, next: string, now: number = Date.now()): void {
    if (was === next) return;
    this.since = now;
    if (next === "connecting" || next === "reconnecting") {
      // A wait for the next try is part of "reconnecting" and not of an attempt
      if (was !== "reconnecting") this.attemptStartedAt = now;
    } else if (next !== "connected") {
      this.attemptStartedAt = undefined;
    }
    if (next === "connected") {
      this.n.connects++;
      this.lastConnectedAt = now;
      if (this.attemptStartedAt !== undefined) {
        this.lastConnectMs = Math.max(0, now - this.attemptStartedAt);
      }
      this.attemptStartedAt = undefined;
    }
    if (was === "connected") {
      this.n.disconnects++;
      this.lastDisconnectedAt = now;
    }
  }

  /** A connected server went away by itself (not a Refresh, not turned off). */
  dropped(): void {
    this.n.drops++;
  }

  /** A connection error: a failed connect, or a server that stopped. */
  error(text: string, now: number = Date.now()): void {
    this.lastError = text.slice(0, ERROR_KEPT_MAX);
    this.lastErrorAt = now;
  }

  /** A call waited `ms` for the server to finish connecting. */
  callWaited(ms: number): void {
    this.n.callsWaited++;
    this.longestWaitMs = Math.max(this.longestWaitMs ?? 0, Math.round(ms));
  }

  /** A call was answered without reaching the server: it was not connected. */
  callNotSent(): void {
    this.n.callsNotSent++;
  }

  /** A call was sent to the server and ended after `ms`. */
  call(outcome: McpCallOutcome, ms: number, tool?: string): void {
    const took = Math.max(0, Math.round(ms));
    this.n.calls++;
    if (outcome !== "ok") this.n.callsFailed++;
    if (outcome === "timed-out") this.n.callsTimedOut++;
    this.n.totalCallMs += took;
    this.lastCallMs = took;
    this.slowestMs = Math.max(this.slowestMs, took);
    this.recentMs.push(took);
    if (this.recentMs.length > RECENT_CALLS) this.recentMs.shift();
    if (
      tool !== undefined &&
      (this.byTool.has(tool) || this.byTool.size < TOOLS_COUNTED)
    ) {
      this.byTool.set(tool, (this.byTool.get(tool) ?? 0) + 1);
    }
  }

  /** The server said its tool list changed; `reloaded`: the config was reloaded for it. */
  toolListChanged(reloaded: boolean, now: number = Date.now()): void {
    this.n.toolListChanges++;
    if (reloaded) this.n.toolListReloads++;
    this.lastToolListChangeAt = now;
  }

  /**
   * What is shown. A value that does not exist yet is left out, never zero:
   * a server that was never called has no `lastCallMs`.
   */
  snapshot(
    toolsHeldUntil?: number,
    reconnect?: MCPServerHealth["reconnect"],
  ): MCPServerHealth {
    const timed = this.n.calls >= MCP_RESPONSE_TIME_MIN_CALLS;
    return {
      ...this.n,
      ...defined({
        since: this.since,
        toolsHeldUntil,
        reconnect,
        lastError: this.lastError,
        lastErrorAt: this.lastErrorAt,
        lastConnectedAt: this.lastConnectedAt,
        lastDisconnectedAt: this.lastDisconnectedAt,
        lastConnectMs: this.lastConnectMs,
        lastCallMs: this.lastCallMs,
        lastToolListChangeAt: this.lastToolListChangeAt,
        longestWaitMs: this.longestWaitMs,
        medianCallMs: timed ? median(this.recentMs) : undefined,
        slowestCallMs: timed ? this.slowestMs : undefined,
        topTools: this.byTool.size ? this.topTools() : undefined,
      }),
    };
  }

  private topTools() {
    return [...this.byTool]
      .sort((a, b) => b[1] - a[1])
      .slice(0, TOP_TOOLS)
      .map(([name, calls]) => ({ name, calls }));
  }
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2
    ? sorted[mid]
    : Math.round((sorted[mid - 1] + sorted[mid]) / 2);
}

function defined<T extends Record<string, unknown>>(values: T): Partial<T> {
  return Object.fromEntries(
    Object.entries(values).filter(([, v]) => v !== undefined),
  ) as Partial<T>;
}

/** Whether a call's error is the limit passing (mcpTimeouts.ts, or the SDK's own) */
export function isMcpTimeout(error: unknown): boolean {
  // ErrorCode.RequestTimeout. By its code, not its text: a server's own
  // error can say "timed out" about something else
  return (error as { code?: unknown } | undefined)?.code === -32001;
}

/**
 * Run one call to a server's tool and count it: sent, how it ended and how
 * long it took. Only the outcome and the time are read; the arguments and the
 * result pass through untouched and unseen. `failed` says whether an answer
 * that arrived is the tool's own error (`isError`).
 */
export async function countMcpCall<T>(
  health: McpHealthRecorder,
  run: () => Promise<T>,
  failed: (result: T) => boolean = () => false,
  now: () => number = Date.now,
  /** The tool's name, for "most called" */
  tool?: string,
): Promise<T> {
  const started = now();
  try {
    const result = await run();
    health.call(failed(result) ? "failed" : "ok", now() - started, tool);
    return result;
  } catch (e) {
    health.call(
      isMcpTimeout(e) ? "timed-out" : "failed",
      now() - started,
      tool,
    );
    throw e;
  }
}
