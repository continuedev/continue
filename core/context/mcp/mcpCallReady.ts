import type { McpHealthRecorder } from "./mcpHealth";
import {
  MCP_CALL_RECONNECT_WAIT_MS,
  MCP_TOOL_LIST_WAIT_MS,
} from "./mcpReconnect";

/** What mcpCallReady reads of a connection */
export interface ReadyConnection {
  status: string;
  options: { name: string };
  errors: string[];
  /** Ends early (false) when `signal` aborts */
  waitUntilConnected(ms: number, signal?: AbortSignal): Promise<boolean>;
  /** Counts the calls that waited and the calls that were not sent */
  health?: Pick<McpHealthRecorder, "callWaited" | "callNotSent">;
}

/**
 * Before a call to an MCP server's tool: a server that is connecting (a
 * reconnect) is waited for, up to `waitMs`. A server that is not connected
 * then answers the call with its name, its state and its last error, and
 * what the model can do instead. Only a call to this server's own tools
 * waits here; no other call depends on it. When the person stops the call
 * (`signal`), the wait ends at once and nothing is sent.
 */
export async function mcpCallReady(
  connection: ReadyConnection,
  toolName: string,
  waitMs: number = MCP_CALL_RECONNECT_WAIT_MS,
  signal?: AbortSignal,
): Promise<void> {
  if (connection.status === "connected") return;
  if (signal?.aborted) throw stoppedWaiting(connection, toolName);
  const waited =
    connection.status === "connecting" || connection.status === "reconnecting";
  const started = Date.now();
  const ready = await connection.waitUntilConnected(waitMs, signal);
  if (waited) connection.health?.callWaited(Date.now() - started);
  if (signal?.aborted && !ready) throw stoppedWaiting(connection, toolName);
  if (ready) return;
  connection.health?.callNotSent();
  throw new Error(mcpUnavailableText(connection, toolName, waited, waitMs));
}

/** A pause that ends at once when `signal` aborts */
export function abortableSleep(
  ms: number,
  signal?: AbortSignal,
): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener("abort", done, { once: true });
  });
}

/**
 * Waits until `latest` answers nothing: true then, false when `signal` aborts
 * or `ms` passes first.
 */
export async function idleWithin(
  latest: () => Promise<unknown> | undefined,
  ms: number,
  signal?: AbortSignal,
): Promise<boolean> {
  if (!latest()) return true;
  const stop = new AbortController();
  const abort = () => stop.abort();
  if (signal?.aborted) abort();
  signal?.addEventListener("abort", abort, { once: true });
  const idle = async () => {
    while (latest() && !stop.signal.aborted) await latest();
    return !latest();
  };
  try {
    return await Promise.race([
      idle(),
      abortableSleep(ms, stop.signal).then(() => false),
    ]);
  } finally {
    abort();
    signal?.removeEventListener("abort", abort);
  }
}

/** Why a call was not sent while the server's new tool list was not in. */
export function mcpListPendingError(
  connection: Pick<ReadyConnection, "options">,
  toolName: string,
  stopped: boolean,
): Error {
  const name = connection.options.name;
  if (stopped) {
    const error = new Error(
      `${toolName} was stopped while waiting for the MCP server "${name}" to send its changed tool list. Nothing was sent to the server.`,
    );
    error.name = "AbortError";
    return error;
  }
  return new Error(
    `${toolName} did not run: the MCP server "${name}" announced a changed tool list and has not delivered it after ${Math.round(MCP_TOOL_LIST_WAIT_MS / 1000)} s, so the tool could not be compared with what this call was checked against. Nothing was sent to the server. Use another tool for this, or tell the person that "${name}" needs to be restarted from the MCP servers list.`,
  );
}

function stoppedWaiting(
  connection: Pick<ReadyConnection, "options">,
  toolName: string,
): Error {
  const error = new Error(
    `${toolName} was stopped while waiting for the MCP server "${connection.options.name}" to reconnect. Nothing was sent to the server.`,
  );
  error.name = "AbortError";
  return error;
}

export function mcpUnavailableText(
  connection: Pick<ReadyConnection, "status" | "options" | "errors">,
  toolName: string,
  waited: boolean,
  waitMs: number,
): string {
  const name = connection.options.name;
  const state =
    connection.status === "connecting"
      ? `is still connecting after ${Math.round(waitMs / 1000)} s`
      : connection.status === "reconnecting"
        ? `is still reconnecting after ${Math.round(waitMs / 1000)} s`
        : connection.status === "disabled"
          ? "is turned off"
          : connection.status === "error"
            ? "stopped with an error"
            : waited
              ? "did not finish connecting"
              : "is not connected";
  const lastError = connection.errors.at(-1)?.split("\n", 1)[0];
  return [
    `${toolName} did not run: the MCP server "${name}" ${state}.${lastError ? ` Its last error: ${lastError}` : ""}`,
    `Nothing was sent to the server. Use another tool for this, or tell the person that "${name}" needs to be started again from the MCP servers list; calls to its tools fail the same way until it is connected.`,
  ].join("\n");
}
