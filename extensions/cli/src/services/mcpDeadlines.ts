import { ErrorCode } from "@modelcontextprotocol/sdk/types.js";
import {
  mcpToolCallTimeout,
  resolveMcpToolTimeout,
  type McpToolTimeout,
} from "core/context/mcp/mcpTimeouts.js";

/**
 * How long `cn` waits for an MCP server, by the same rules as the editor
 * (core/context/mcp/MCPConnection.ts): a server's `connectionTimeout` is how
 * long it may take to connect, 20 seconds when not set; `toolTimeout` is how
 * long one tool call may take, `connectionTimeout` when only that is set, and
 * the MCP library's own 60 seconds when neither is.
 */

/** The wait for a connection when the entry has no `connectionTimeout`. */
export const DEFAULT_CONNECT_TIMEOUT_MS = 20_000;

/** The timing settings of a server entry (a local copy: core's types do not resolve here). */
export interface McpDeadlineSettings {
  connectionTimeout?: number;
  toolTimeout?: number;
}

function positive(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

/** Milliseconds a server may take to connect. */
export function connectTimeoutMs(settings: McpDeadlineSettings): number {
  return positive(settings.connectionTimeout)
    ? settings.connectionTimeout
    : DEFAULT_CONNECT_TIMEOUT_MS;
}

/** The entry's settings as core's rules read them. */
function coreTimeouts(settings: McpDeadlineSettings) {
  return {
    timeout: positive(settings.connectionTimeout)
      ? settings.connectionTimeout
      : undefined,
    toolTimeout: positive(settings.toolTimeout)
      ? settings.toolTimeout
      : undefined,
  };
}

/** The options for one `callTool`: the third argument of the SDK's method. */
export function toolCallOptions(settings: McpDeadlineSettings): {
  timeout: number;
} {
  return { timeout: mcpToolCallTimeout(coreTimeouts(settings)) };
}

/** A limit as set: "20 s", "80 ms". Exact, not rounded to minutes. */
export function limitText(ms: number): string {
  return ms < 1000 ? `${ms} ms` : `${ms / 1000} s`;
}

/** The two limits in effect and where each comes from, for `/mcp`. */
export function timeoutLines(settings: McpDeadlineSettings): string[] {
  const call: McpToolTimeout = resolveMcpToolTimeout(coreTimeouts(settings));
  const connectFrom = positive(settings.connectionTimeout)
    ? "connectionTimeout"
    : "built in";
  return [
    `Connect timeout: ${limitText(connectTimeoutMs(settings))} (${connectFrom})`,
    `Tool-call timeout: ${limitText(call.ms)} (${call.from === "built-in" ? "built in" : call.from})`,
  ];
}

/** By code, not class: core's copy of the SDK can raise it. */
export function isRequestTimeout(error: unknown): boolean {
  return (error as { code?: unknown })?.code === ErrorCode.RequestTimeout;
}

/** A tool call that ran out of time, said so the next step is clear. */
export function toolCallTimeoutError(
  server: string,
  tool: string,
  settings: McpDeadlineSettings,
): Error {
  const call = resolveMcpToolTimeout(coreTimeouts(settings));
  const from =
    call.from === "built-in" ? "the built-in limit" : `its ${call.from}`;
  return new Error(
    `MCP server ${server} did not answer the call to tool ${tool} within ${limitText(call.ms)} (${from}). The server may still be carrying it out, so check what it changed before asking for the same work. Ask for less in one call (a smaller range, page or file), or ask the person to set toolTimeout on server ${server} to more than ${call.ms} (milliseconds) in config.yaml and start cn again.`,
  );
}

export class McpConnectTimeoutError extends Error {
  constructor(
    readonly serverName: string,
    readonly ms: number,
    step = "starting the connection",
  ) {
    super(
      `MCP server ${serverName} did not connect within ${ms / 1000} seconds: no answer while ${step}. Check that its command or URL works, or set connectionTimeout on server ${serverName} to more than ${ms} (milliseconds) in config.yaml and start cn again.`,
    );
    this.name = "McpConnectTimeoutError";
  }
}

/**
 * Settles with `work`, or rejects with `timedOut()` after `ms`. The timer is
 * cleared as soon as `work` settles, so a finished call keeps nothing alive.
 * A result that arrives after the timeout is handed to `onLate` (to close a
 * client nobody will use) and a late failure is dropped.
 */
export function withTimeout<T>(
  work: Promise<T>,
  ms: number,
  timedOut: () => Error,
  onLate?: (value: T) => void,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      settled = true;
      reject(timedOut());
    }, ms);
    work.then(
      (value) => {
        if (settled) {
          onLate?.(value);
          return;
        }
        settled = true;
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}
