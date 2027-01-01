import type { MCPServerHealth, MCPServerStatus } from "core";
import { mcpDuration, mcpElapsed } from "core/context/mcp/mcpStateWords";
import { describeMcpStatus } from "./mcpServerStatus";

/*
  The two tables of a server card's Details: the connection and the calls,
  read from the counts core keeps since the editor started (MCPServerHealth).
  A count is a number, zero included. A time or a length that does not exist
  yet says "none yet"; one that core did not send says "unspecified". Neither
  is ever shown as 0.
*/

export interface McpDetailRow {
  key: string;
  label: string;
  value: string;
}

export const NONE_YET = "none yet";
export const UNSPECIFIED = "unspecified";

const ago = (at: number, now: number) => `${mcpDuration(now - at)} ago`;

function transport(server: MCPServerStatus): string {
  if ("command" in server && server.command) {
    return `stdio: ${[server.command, ...(server.args ?? [])].join(" ")}`;
  }
  const url = "url" in server ? server.url : undefined;
  const kind =
    server.type === "sse"
      ? "SSE"
      : server.type === "websocket"
        ? "WebSocket"
        : server.type === "streamable-http"
          ? "streamable HTTP"
          : "streamable HTTP, then SSE";
  return url ? `${kind}: ${url}` : kind;
}

export function mcpConnectionRows(
  server: MCPServerStatus,
  now: number,
): McpDetailRow[] {
  const health: MCPServerHealth | undefined = server.health;
  const label = describeMcpStatus(server.status, 0).label;
  const rows: McpDetailRow[] = [
    {
      key: "state",
      label: "State",
      value:
        health?.since !== undefined
          ? `${label} for ${mcpDuration(now - health.since)}`
          : `${label}; since when is ${UNSPECIFIED}`,
    },
  ];
  if (!health) {
    for (const [key, text] of [
      ["connected-for", "Connected for"],
      ["time-to-connect", "Time to connect"],
      ["connects", "Connects"],
      ["disconnects", "Disconnects"],
      ["last-error", "Last error"],
      ["list-changes", "Tool-list changes"],
    ]) {
      rows.push({ key, label: text, value: UNSPECIFIED });
    }
  } else {
    rows.push(
      {
        key: "connected-for",
        label: "Connected for",
        value:
          server.status === "connected" && health.lastConnectedAt !== undefined
            ? mcpDuration(now - health.lastConnectedAt)
            : server.status === "connected"
              ? UNSPECIFIED
              : "not connected",
      },
      {
        key: "time-to-connect",
        label: "Time to connect",
        value:
          health.lastConnectMs !== undefined
            ? mcpElapsed(health.lastConnectMs)
            : NONE_YET,
      },
      { key: "connects", label: "Connects", value: String(health.connects) },
      {
        key: "disconnects",
        label: "Disconnects",
        value: [
          String(health.disconnects),
          health.drops > 0 ? ` (${health.drops} by itself)` : "",
          health.lastDisconnectedAt !== undefined
            ? `, last ${ago(health.lastDisconnectedAt, now)}`
            : "",
        ].join(""),
      },
      {
        key: "last-error",
        label: "Last error",
        value:
          health.lastError !== undefined
            ? `${health.lastError}${health.lastErrorAt !== undefined ? ` (${ago(health.lastErrorAt, now)})` : ""}`
            : NONE_YET,
      },
      {
        key: "list-changes",
        label: "Tool-list changes",
        value: [
          `${health.toolListChanges} received, ${health.toolListReloads} reloaded the config`,
          health.lastToolListChangeAt !== undefined
            ? `, last ${ago(health.lastToolListChangeAt, now)}`
            : "",
        ].join(""),
      },
    );
  }
  rows.push({ key: "transport", label: "Transport", value: transport(server) });
  return rows;
}

function responseTime(health: MCPServerHealth | undefined): string {
  if (!health) return UNSPECIFIED;
  const { medianCallMs, slowestCallMs, calls } = health;
  if (medianCallMs !== undefined && slowestCallMs !== undefined) {
    return `median ${mcpElapsed(medianCallMs)}, slowest ${mcpElapsed(slowestCallMs)}`;
  }
  return calls > 0 ? "unspecified under five calls" : NONE_YET;
}

export function mcpCallRows(
  health: MCPServerHealth | undefined,
): McpDetailRow[] {
  const count = (n: number | undefined) =>
    n === undefined ? UNSPECIFIED : String(n);
  return [
    { key: "calls", label: "Calls", value: count(health?.calls) },
    { key: "failed", label: "Failed", value: count(health?.callsFailed) },
    {
      key: "timed-out",
      label: "Timed out",
      value: count(health?.callsTimedOut),
    },
    {
      key: "waited",
      label: "Waited for the server to connect",
      value:
        health?.longestWaitMs !== undefined
          ? `${health.callsWaited}, longest ${mcpElapsed(health.longestWaitMs)}`
          : count(health?.callsWaited),
    },
    {
      key: "not-sent",
      label: "Not sent, the server was not connected",
      value: count(health?.callsNotSent),
    },
    {
      key: "total-time",
      label: "Total time",
      value: !health
        ? UNSPECIFIED
        : health.calls > 0
          ? mcpElapsed(health.totalCallMs)
          : NONE_YET,
    },
    {
      key: "last-time",
      label: "Last call took",
      value: !health
        ? UNSPECIFIED
        : health.lastCallMs !== undefined
          ? mcpElapsed(health.lastCallMs)
          : NONE_YET,
    },
    {
      key: "response-time",
      label: "Response time",
      value: responseTime(health),
    },
    {
      key: "most-called",
      label: "Most called",
      value: !health
        ? UNSPECIFIED
        : health.topTools
          ? health.topTools.map((t) => `${t.name} (${t.calls})`).join(", ")
          : NONE_YET,
    },
  ];
}
