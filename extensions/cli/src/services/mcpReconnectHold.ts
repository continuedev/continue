import { abortableSleep, mcpCallReady } from "core/context/mcp/mcpCallReady.js";
import { McpHealthRecorder } from "core/context/mcp/mcpHealth.js";
import { MCP_RECONNECT_GRACE_MS } from "core/context/mcp/mcpReconnect.js";
import { mcpShownStateForWebview } from "core/context/mcp/mcpStatusForWebview.js";

import { logger } from "../util/logger.js";

/**
 * What a server offered when it was last connected, kept while it connects
 * again or after it went away, for MCP_RECONNECT_GRACE_MS: the same rule as
 * the editor's (core/context/mcp/MCPConnection.ts, `offeredView`). A server
 * that is restarted, reloaded with the config, or that drops and comes back
 * with the same tools changes nothing in the next request's tool list, so
 * the prompt cache is not broken by it. A server the person stops is not
 * held.
 */
export interface HeldLists {
  tools: any[];
  prompts: any[];
  pendingTools?: Map<string, any>;
  pinChanges?: Map<string, any>;
  /** The hold ends then */
  until: number;
}

/** What of a connection the hold reads and writes */
export interface HoldableConnection {
  config?: unknown;
  status: string;
  tools: any[];
  prompts: any[];
  pendingTools?: Map<string, any>;
  pinChanges?: Map<string, any>;
  held?: HeldLists;
  recorder?: McpHealthRecorder;
}

/** Keep what a connected server offers, from now. */
export function holdLists(
  connection: HoldableConnection,
  now: number = Date.now(),
): HeldLists {
  return {
    tools: [...connection.tools],
    prompts: [...connection.prompts],
    pendingTools: connection.pendingTools && new Map(connection.pendingTools),
    pinChanges: connection.pinChanges && new Map(connection.pinChanges),
    until: now + MCP_RECONNECT_GRACE_MS,
  };
}

/** The hold of a connection, while it runs. */
export function activeHold(
  connection: HoldableConnection,
  now: number = Date.now(),
): HeldLists | undefined {
  return connection.held && connection.held.until > now
    ? connection.held
    : undefined;
}

/**
 * What a server offers to the next request: the held lists while a hold
 * runs (also for a server that just connected and whose lists are still
 * loading), its own lists when it is connected, nothing otherwise.
 */
export function offeredLists(
  connection: HoldableConnection,
  now: number = Date.now(),
):
  | Pick<HeldLists, "tools" | "prompts" | "pendingTools" | "pinChanges">
  | undefined {
  return (
    activeHold(connection, now) ??
    (connection.status === "connected" ? connection : undefined)
  );
}

/** The connection's counts, made on first use. */
export function recorderOf(connection: HoldableConnection): McpHealthRecorder {
  return (connection.recorder ??= new McpHealthRecorder());
}

/** Change a connection's state and count it. */
export function setConnectionStatus<S extends string>(
  connection: HoldableConnection & { status: S },
  next: S,
): void {
  const was = connection.status;
  connection.status = next;
  recorderOf(connection).state(was, next);
}

/** The error of a connected server that went away */
export const MCP_SERVER_STOPPED = "The server stopped.";

/** What of a connection the helpers below read and write besides the hold */
export interface WatchedConnection extends HoldableConnection {
  config?: { name: string };
  client: unknown;
  error?: string;
  closing?: boolean;
}

/** A connection as the service's state publishes it, with its counts of now. */
export function publishedInfo<C extends WatchedConnection>(
  connection: C,
  now: number = Date.now(),
) {
  const {
    client: _,
    held: _h,
    recorder: _r,
    closing: _c,
    ...rest
  } = connection;
  const held = activeHold(connection, now);
  const health = recorderOf(connection).snapshot(
    rest.status === "connected" ? undefined : held?.until,
  );
  return {
    ...rest,
    // While held, the lists the request is offered: what reads the published
    // connections (an agent file's exclusions) must name those same tools
    ...(held && {
      tools: held.tools,
      prompts: held.prompts,
      pendingTools: held.pendingTools,
      pinChanges: held.pinChanges,
    }),
    // The server's own secrets are hidden in its error, as in the editor
    health: mcpShownStateForWebview(
      { errors: [], infos: [], health },
      (connection.config ?? {}) as Parameters<
        typeof mcpShownStateForWebview
      >[1],
    ).health,
  };
}

/** The tools and prompts the next request is offered, from every server. */
export function offeredState(
  connections: WatchedConnection[],
  now: number = Date.now(),
) {
  return {
    tools: connections.flatMap((s) =>
      (offeredLists(s, now)?.tools ?? []).map((tool) => ({
        ...tool,
        serverName: s.config?.name,
      })),
    ),
    prompts: connections.flatMap((s) => offeredLists(s, now)?.prompts ?? []),
  };
}

/** Before a call to a server's tool: wait for its reconnect, within a bound and until `signal` aborts. */
export function waitForReconnect(
  connections: { get(name: string): WatchedConnection | undefined },
  serverName: string,
  toolName: string,
  signal?: AbortSignal,
) {
  return mcpCallReady(
    reconnectReadiness(serverName, () => connections.get(serverName)),
    toolName,
    undefined,
    signal,
  );
}

/**
 * A server as core's mcpCallReady reads it. By name, through `current`,
 * because a restart replaces the connection object while the call waits.
 */
export function reconnectReadiness(
  serverName: string,
  current: () => WatchedConnection | undefined,
) {
  // Connected with its lists and approval marks read: until then the held
  // marks answer, and a call must not run against the server yet
  const ready = (c?: WatchedConnection) =>
    c?.status === "connected" && Boolean(c.client) && !activeHold(c);
  return {
    get status() {
      const c = current();
      return c?.status === "connected" && !ready(c)
        ? "reconnecting"
        : (c?.status ?? "idle");
    },
    options: { name: serverName },
    get errors() {
      const error = current()?.error;
      return error ? [error] : [];
    },
    get health() {
      const c = current();
      return c && recorderOf(c);
    },
    async waitUntilConnected(ms: number, signal?: AbortSignal) {
      const end = Date.now() + ms;
      for (;;) {
        const c = current();
        if (ready(c)) return true;
        if (signal?.aborted) return false;
        if (!isConnecting(c?.status) && c?.status !== "connected") return false;
        if (Date.now() >= end) return false;
        await abortableSleep(200, signal);
      }
    },
  };
}

/**
 * A connected server whose transport closes without us closing it went away.
 * Nothing reconnects it: its state says so, and its tools stay offered for
 * the hold, as after a restart. The SDK rejects the calls that were out, so
 * none of them hangs. `stopped` runs after the connection was marked.
 */
export function watchServerClose(
  client: { onclose?: () => void },
  connection: WatchedConnection,
  isCurrent: () => boolean,
  stopped: () => void,
): void {
  const sdkClose = client.onclose;
  client.onclose = () => {
    sdkClose?.();
    if (
      connection.closing ||
      connection.client !== client ||
      connection.status !== "connected" ||
      !isCurrent()
    ) {
      return;
    }
    connection.held = holdLists(connection);
    setConnectionStatus(connection, "error");
    connection.error = MCP_SERVER_STOPPED;
    connection.client = null;
    recorderOf(connection).dropped();
    recorderOf(connection).error(MCP_SERVER_STOPPED);
    logger.warn("MCP server stopped", { name: connection.config?.name });
    stopped();
  };
}

/** When a connection's hold ends, what is offered changes: run `ended` then. */
export function whenHoldEnds(
  connection: HoldableConnection,
  ended: () => void,
): void {
  const held = connection.held;
  if (!held) return;
  const timer = setTimeout(
    () => {
      if (connection.held !== held) return;
      connection.held = undefined;
      ended();
    },
    Math.max(0, held.until - Date.now()) + 50,
  );
  // Never keeps the process alive
  (timer as { unref?: () => void }).unref?.();
}

/**
 * What a new connection starts with: empty lists, and from the connection it
 * replaces (a restart, a config reload) the counts, and the hold when the
 * server's entry is the same. A changed entry is not held, as in the editor:
 * its tools may be another program's.
 */
export function startAfter(
  previous: HoldableConnection | undefined,
  config: unknown,
) {
  const same =
    previous && JSON.stringify(previous.config) === JSON.stringify(config);
  return {
    tools: [] as any[],
    prompts: [] as any[],
    recorder: previous?.recorder ?? new McpHealthRecorder(),
    held: same ? activeHold(previous) : undefined,
  };
}

/** Connected before, since `cn` started: this connect is a reconnect. */
export function firstStatus(
  connection: HoldableConnection,
): "connecting" | "reconnecting" {
  return recorderOf(connection).snapshot().connects > 0
    ? "reconnecting"
    : "connecting";
}

/**
 * Before closing a connection on purpose. `hold`: it is about to connect
 * again, so what it offers is kept; otherwise nothing is.
 */
export function markClosing(
  connection: HoldableConnection & { closing?: boolean },
  hold: boolean,
): void {
  if (!hold) connection.held = undefined;
  else if (connection.status === "connected") {
    connection.held = holdLists(connection);
  }
  connection.closing = true;
}

/**
 * Before a server's tool list is read again: returns what to call after, to
 * count the change with whether the list the model is offered changed.
 */
export function countToolListChange(connection: HoldableConnection) {
  const before = JSON.stringify(connection.tools);
  return () =>
    recorderOf(connection).toolListChanged(
      JSON.stringify(connection.tools) !== before,
    );
}

/**
 * The server that offers `name` (held servers included), of `serverName`
 * when one is given. More than one: refused, because running "whichever
 * connected first" is how an approval card and the executed server differ.
 */
export function toolOwner<C extends WatchedConnection>(
  connections: C[],
  name: string,
  serverName?: string,
): C | undefined {
  const owners = connections.filter(
    (c) =>
      (serverName === undefined || c.config?.name === serverName) &&
      (offeredLists(c)?.tools ?? []).some((t) => t.name === name),
  );
  if (owners.length > 1) {
    throw new Error(
      `Tool ${name} is offered by more than one MCP server (${owners
        .map((c) => c.config?.name)
        .join(", ")}); refusing to guess which one to run`,
    );
  }
  return owners[0];
}

/**
 * A connect that failed: the state, the count, and the error with what the
 * server wrote before it (its warnings). A client still starting (a
 * timeout) is stopped, not left running.
 */
export function markConnectFailed(
  connection: WatchedConnection & { warnings: string[] },
  errorMessage: string,
): void {
  setConnectionStatus(connection, "error");
  recorderOf(connection).error(errorMessage);
  const unfinished = connection.client as { close?: () => unknown } | null;
  connection.client = null;
  void Promise.resolve(unfinished?.close?.()).catch(() => undefined);

  // Convert any warnings to error at time of connection failure
  if (connection.warnings.length > 0) {
    const stderrContent = connection.warnings.join("\n");
    connection.error = `${errorMessage}\n\nServer stderr:\n${stderrContent}`;
    connection.warnings = [];
  } else {
    connection.error = errorMessage;
  }
}

export const isConnecting = (status?: string) =>
  status === "connecting" || status === "reconnecting";

/**
 * The approval marks of a server's tools: the ones it had when last
 * connected while its hold runs, so a tool waiting for approval is not
 * offered because a reconnect has not read the list yet.
 */
export function heldMarks<C extends HoldableConnection>(connection?: C) {
  return connection && (offeredLists(connection) ?? connection);
}

/** Every connection as the service's state publishes it. */
export function publishedInfos<C extends WatchedConnection>(
  connections: Map<string, C>,
) {
  return [...connections.values()].map((c) => publishedInfo(c));
}
