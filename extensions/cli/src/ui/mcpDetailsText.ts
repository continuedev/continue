import {
  mcpDuration,
  mcpElapsed,
  mcpStateSentence,
} from "core/context/mcp/mcpStateWords.js";

import { timeoutLines } from "../services/mcpDeadlines.js";
import { ownStandardNames } from "../services/mcpServerEnv.js";
import type { MCPConnectionInfo } from "../services/types.js";

/*
  An MCP server's state and counts as plain text, for `/mcp status` and the
  server's page in `/mcp`: the same sentence and the same rows as the
  editor's server card (gui McpServerDetails). A count is a number, zero
  included; a time or a length that does not exist yet says "none yet".
*/

const NONE_YET = "none yet";
/** What `/mcp` calls the action that starts a server again */
const RESTART = "Restart server";

const STATE: Record<string, string> = {
  idle: "stopped",
  connecting: "connecting",
  reconnecting: "reconnecting",
  connected: "connected",
  error: "error",
};

/** The one sentence of a state that needs one (core mcpStateWords.ts). */
export function mcpStateLine(
  conn: Pick<MCPConnectionInfo, "status" | "health">,
  now: number = Date.now(),
): string | undefined {
  return mcpStateSentence(conn.status, conn.health, now, RESTART);
}

/** `text(value)` when there is a value, `otherwise` when there is none yet */
function known<T>(
  value: T | undefined,
  text: (value: T) => string,
  otherwise = "",
): string {
  return value === undefined ? otherwise : text(value);
}

function mostCalled(tools: { name: string; calls: number }[]): string {
  return tools.map((t) => `${t.name} (${t.calls})`).join(", ");
}

function responseTime(h: NonNullable<MCPConnectionInfo["health"]>): string {
  if (h.medianCallMs !== undefined && h.slowestCallMs !== undefined) {
    return `median ${mcpElapsed(h.medianCallMs)}, slowest ${mcpElapsed(h.slowestCallMs)}`;
  }
  return h.calls > 0 ? "unspecified under five calls" : NONE_YET;
}

/** Which standard variables a local server gets (mcpServerEnv.ts). Names only. */
function standardVariables(server: { envDefaults?: boolean }): string {
  if (server.envDefaults === false) {
    return "kept from this server (envDefaults: false)";
  }
  const own = ownStandardNames();
  if (!own) return "inherited from cn's environment";
  const listed = own.map((name) => name.replace(/=[\s\S]*$/, "")).join(", ");
  return `only the ones in mcpEnvPassthrough: ${listed || "none ([])"}`;
}

/** The server's settings in effect, each with where it comes from. */
function settingLines(config: MCPConnectionInfo["config"] | undefined) {
  if (!config) return [];
  return [
    ...timeoutLines(config),
    ...("command" in config
      ? [`Standard variables: ${standardVariables(config)}`]
      : []),
  ];
}

export function mcpDetailLines(
  conn: Pick<MCPConnectionInfo, "status" | "health"> &
    Partial<Pick<MCPConnectionInfo, "config">>,
  now: number = Date.now(),
): string[] {
  return [...activityLines(conn, now), ...settingLines(conn.config)];
}

function activityLines(
  conn: Pick<MCPConnectionInfo, "status" | "health">,
  now: number,
): string[] {
  const h = conn.health;
  const state = STATE[conn.status] ?? conn.status;
  if (!h) return [`State: ${state}`];
  const ago = (at: number) => `${mcpDuration(now - at)} ago`;
  const drops = h.drops > 0 ? ` (${h.drops} by itself)` : "";
  const total = h.calls > 0 ? `total ${mcpElapsed(h.totalCallMs)}` : NONE_YET;
  return [
    `State: ${state}${known(h.since, (at) => ` for ${mcpDuration(now - at)}`)}`,
    `Connects: ${h.connects}, disconnects: ${h.disconnects}${drops}${known(h.lastDisconnectedAt, (at) => `, last ${ago(at)}`)}`,
    `Time to connect: ${known(h.lastConnectMs, mcpElapsed, NONE_YET)}`,
    `Last error: ${known(h.lastError, (text) => text.split("\n", 1)[0] + known(h.lastErrorAt, (at) => ` (${ago(at)})`), NONE_YET)}`,
    `Tool-list changes: ${h.toolListChanges} received, ${h.toolListReloads} changed the list`,
    `Calls: ${h.calls}, failed: ${h.callsFailed}, timed out: ${h.callsTimedOut}, waited for the server: ${h.callsWaited}, not sent: ${h.callsNotSent}`,
    `Call time: ${total}${known(h.lastCallMs, (ms) => `, last ${mcpElapsed(ms)}`)}`,
    `Longest wait: ${known(h.longestWaitMs, mcpElapsed, NONE_YET)}`,
    `Response time: ${responseTime(h)}`,
    `Most called: ${known(h.topTools, mostCalled, NONE_YET)}`,
  ];
}

/** Every server, for `/mcp status`. */
export function mcpStatusText(
  connections: MCPConnectionInfo[],
  now: number = Date.now(),
): string {
  if (!connections.length) return "No MCP servers configured.";
  return connections
    .flatMap((conn) => {
      const sentence = mcpStateLine(conn, now);
      return [
        `${conn.config.name}`,
        ...(sentence ? [`  ${sentence}`] : []),
        ...mcpDetailLines(conn, now).map((line) => `  ${line}`),
      ];
    })
    .join("\n");
}
