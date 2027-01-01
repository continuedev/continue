import { Client } from "@modelcontextprotocol/sdk/client/index.js";

import {
  InternalMcpOptions,
  InternalStdioMcpOptions,
  MCPServerHealth,
  MCPServerStatus,
} from "../..";
import MCPConnection, { MCPExtras, mcpRestartedNotice } from "./MCPConnection";
import type { McpHealthRecorder } from "./mcpHealth";
import type { PromptTextCache } from "./promptContents";

/**
 * One server as the server list shows it now: its state, its messages and
 * its counts (MCPConnection.shownState). Sent beside the config, because a
 * drop inside the grace reloads nothing.
 */
export interface McpShownState {
  id: string;
  status: MCPServerStatus["status"];
  errors: string[];
  infos: string[];
  health: MCPServerHealth;
  /** Since when it has been in this state; not while connected (MCPServerStatus) */
  statusSince?: number;
}

/**
 * How long shutdown waits for one server to close. The SDK gives a local
 * server two seconds to exit after its input closes and two more after
 * SIGTERM before it kills it; this is just past that, so the wait normally
 * ends with the process gone and never holds the editor's exit for longer.
 */
export const MCP_SHUTDOWN_CLOSE_MS = 5_000;

export class MCPManagerSingleton {
  private static instance: MCPManagerSingleton;

  public onConnectionsRefreshed?: () => void;
  /**
   * A server's state changed (connected, reconnecting, stopped). For showing
   * it; never a reload: only `onConnectionsRefreshed` reloads the config.
   */
  public onStatesChanged?: () => void;
  public connections: Map<string, MCPConnection> = new Map();

  private abortController: AbortController = new AbortController();

  private constructor() {}

  public static getInstance(): MCPManagerSingleton {
    if (!MCPManagerSingleton.instance) {
      MCPManagerSingleton.instance = new MCPManagerSingleton();
    }
    return MCPManagerSingleton.instance;
  }

  /**
   * A server changed its tool list, a pin was updated, or a connected server
   * stopped: reload the config, which is what sends the statuses to the GUI.
   */
  private watchTools(connection: MCPConnection) {
    connection.onToolsChanged = () => this.notifyIfChanged();
    connection.onStateChanged = () => this.onStatesChanged?.();
    // The end of a held server's grace changes what is offered: notice it
    connection.onLost = () => this.scheduleGraceEnd(connection);
  }

  /** What the config was last told, for notifyIfChanged */
  private lastNotified: string | undefined;
  private graceTimers = new Map<MCPConnection, ReturnType<typeof setTimeout>>();

  /**
   * What the config reads of the servers (getStatuses plus the approval
   * marks), as text: two states that read the same give the same config.
   */
  offeredSignature(now: number = Date.now()): string {
    return JSON.stringify(
      Array.from(this.connections.entries()).map(([id, connection]) => {
        const view = connection.offeredView(now);
        const status = view?.status ?? connection.getStatus();
        const restarted = mcpRestartedNotice(status.name);
        return [
          id,
          // A restart by itself is news for the card (`mcp/states`), not a
          // change to what is offered
          { ...status, infos: status.infos?.filter((i) => i !== restarted) },
          [...(view?.changedTools ?? connection.changedTools).entries()],
          [...(view?.pendingTools ?? connection.pendingTools).entries()],
        ];
      }),
    );
  }

  /**
   * Tell the config (a reload) only when what it reads changed. A server that
   * drops and reconnects with the same lists inside MCP_RECONNECT_GRACE_MS,
   * or that re-sends an identical tool list, reloads nothing, so no check
   * waits behind a reload and the model's tool list does not churn.
   */
  notifyIfChanged(): boolean {
    const signature = this.offeredSignature();
    if (signature === this.lastNotified) return false;
    this.lastNotified = signature;
    this.onConnectionsRefreshed?.();
    return true;
  }

  /**
   * Every server as it is now (MCPConnection.shownState), for the server
   * list. Reading it changes nothing and reloads nothing.
   */
  shownStates(now: number = Date.now()): McpShownState[] {
    return Array.from(this.connections.entries()).map(([id, connection]) => ({
      id,
      ...connection.shownState(now),
    }));
  }

  private scheduleGraceEnd(connection: MCPConnection) {
    const until = connection.heldUntil();
    if (until === undefined) return;
    clearTimeout(this.graceTimers.get(connection));
    const timer = setTimeout(
      () => {
        this.graceTimers.delete(connection);
        // Still not back when the hold ended: its tools leave the model's list
        if (
          connection.status !== "connected" &&
          connection.status !== "disabled"
        ) {
          connection.noteToolsLeft();
        }
        this.notifyIfChanged();
      },
      Math.max(0, until - Date.now()) + 50,
    );
    // Never keeps the process alive
    (timer as { unref?: () => void }).unref?.();
    this.graceTimers.set(connection, timer);
  }

  async setEnabled(serverId: string, enabled: boolean) {
    const conn = this.connections.get(serverId);
    if (conn) {
      if (enabled && conn.options.projectTrust === "required") {
        // Enabling from the list is not a trust decision. The folder has to
        // be trusted, which reloads this server without the hold.
        conn.status = "disabled";
        return;
      }
      if (enabled) {
        conn.status = "not-connected";
        await this.refreshConnection(serverId);
      } else {
        try {
          await conn.disconnect(true);
        } catch (e) {
          console.error(`Error disconnecting from MCP server ${serverId}`, e);
        }
      }
    }
  }

  createConnection(id: string, options: InternalMcpOptions): MCPConnection {
    if (this.connections.has(id)) {
      return this.connections.get(id)!;
    } else {
      const connection = new MCPConnection(options);
      this.watchTools(connection);
      this.connections.set(id, connection);
      return connection;
    }
  }

  getConnection(id: string) {
    return this.connections.get(id);
  }

  async shutdown() {
    if (this.connections.size > 0) {
      await Promise.allSettled(
        Array.from(this.connections.entries()).map(async ([id, connection]) => {
          this.connections.delete(id);
          // Wait for the close, which is what stops a local server's process,
          // but not for ever: a server that will not go must not block exit.
          let timer: ReturnType<typeof setTimeout> | undefined;
          try {
            await Promise.race([
              connection.dispose(),
              new Promise<void>((resolve) => {
                timer = setTimeout(resolve, MCP_SHUTDOWN_CLOSE_MS);
              }),
            ]);
          } finally {
            clearTimeout(timer);
          }
        }),
      );
    }
  }

  setConnections(
    servers: InternalMcpOptions[],
    forceRefresh: boolean,
    extras?: MCPExtras,
  ) {
    let refresh = false;
    // A connection replaced below (its command or address changed) keeps
    // counting where the one before it stopped
    const counted = new Map<string, McpHealthRecorder>();

    // Remove any connections that are no longer in config
    Array.from(this.connections.entries()).forEach(([id, connection]) => {
      if (
        !servers.find(
          // Refresh the connection if TransportOptions changed
          (s) =>
            s.id === id &&
            this.compareTransportOptions(connection.options, s) &&
            // Same path, but the process was started with what the file held
            !connection.envFileChanged(),
        )
      ) {
        refresh = true;
        counted.set(id, connection.health);
        void connection.dispose().catch(() => {});
        this.connections.delete(id);
      }
    });

    // Add any connections that are not yet in manager
    servers.forEach((server) => {
      if (this.connections.has(server.id)) {
        const conn = this.connections.get(server.id);
        if (conn) {
          // A folder server must not take the connection of one the user
          // already has. The user's command, env and URL stay.
          if (
            conn.options.configSource !== "workspace" &&
            server.configSource === "workspace"
          ) {
            return;
          }
          // Some attributes may have changed, such as name, faviconUrl, etc.
          conn.options = server;
        }
      } else {
        refresh = true;
        const created = new MCPConnection(server, extras);
        created.health = counted.get(server.id) ?? created.health;
        this.watchTools(created);
        this.connections.set(server.id, created);
      }
    });

    // NOTE the id is made by stringifying the options
    if (refresh) {
      void this.refreshConnections(forceRefresh);
    }
  }

  private compareTransportOptions(
    a: InternalMcpOptions,
    b: InternalMcpOptions,
  ): boolean {
    if (a.type !== b.type) {
      return false;
    }
    if (a.projectTrust !== b.projectTrust) {
      return false;
    }
    if ("command" in a && "command" in b) {
      return (
        a.command === b.command &&
        JSON.stringify(a.args) === JSON.stringify(b.args) &&
        this.compareEnv(a.env, b.env) &&
        // Anything else that changes what the process is started with
        JSON.stringify(this.startSettings(a)) ===
          JSON.stringify(this.startSettings(b))
      );
    } else if ("url" in a && "url" in b) {
      return a.url === b.url;
    }
    return false;
  }

  private startSettings(o: InternalStdioMcpOptions): unknown[] {
    return [
      o.cwd,
      o.envFile,
      o.envPassthrough,
      o.envDefaults,
      o.envDefaultNames,
      o.requestOptions?.useSystemCa,
      o.requestOptions?.caBundlePath,
    ];
  }

  private compareEnv(
    aEnv: Record<string, string> | undefined,
    bEnv: Record<string, string> | undefined,
  ): boolean {
    const a = aEnv ?? {};
    const b = bEnv ?? {};
    const aKeys = Object.keys(a);
    const bKeys = Object.keys(b);

    return (
      aKeys.length === bKeys.length && aKeys.every((key) => a[key] === b[key])
    );
  }

  async refreshConnection(serverId: string) {
    const connection = this.connections.get(serverId);
    if (!connection) {
      throw new Error(`MCP Connection ${serverId} not found`);
    }
    await connection.connectClient(true, this.abortController.signal);
    this.notifyIfChanged();
  }

  async refreshConnections(force: boolean) {
    this.abortController.abort();
    this.abortController = new AbortController();
    await Promise.race([
      new Promise((resolve) => {
        this.abortController.signal.addEventListener("abort", () => {
          resolve(undefined);
        });
      }),
      (async () => {
        await Promise.all(
          Array.from(this.connections.values()).map(async (connection) => {
            await connection.connectClient(force, this.abortController.signal);
          }),
        );
        this.notifyIfChanged();
      })(),
    ]);
  }

  /**
   * Each server as the config sees it: live, or for a server that left
   * "connected" within MCP_RECONNECT_GRACE_MS, as it was then
   * (MCPConnection.offeredView), so a brief drop does not take its tools away.
   */
  getStatuses(
    now: number = Date.now(),
  ): (MCPServerStatus & { client: Client; held?: boolean })[] {
    return Array.from(this.connections.values()).map((connection) => {
      const view = connection.offeredView(now);
      return {
        ...(view?.status ?? connection.getStatus()),
        client: connection.client,
        ...(view?.held ? { held: true } : {}),
      };
    });
  }

  setStatus(serverId: string, status: MCPServerStatus["status"]) {
    this.connections.get(serverId)!.status = status;
  }

  /** The last text each MCP prompt gave a config load (promptContents.ts) */
  public promptTextCache: PromptTextCache = new Map();

  /**
   * The approval marks the config reads for a server's tools: the ones it had
   * when last connected while it is held, so a tool waiting for approval is
   * not offered because a reconnect cleared the live map.
   */
  offeredMarks(serverId: string) {
    const connection = this.connections.get(serverId);
    if (!connection) return undefined;
    const view = connection.offeredView();
    return {
      changedTools: view?.changedTools ?? connection.changedTools,
      pendingTools: view?.pendingTools ?? connection.pendingTools,
    };
  }

  async getPrompt(
    serverName: string,
    promptName: string,
    args: Record<string, string> = {},
  ) {
    const connection = this.connections.get(serverName);
    if (!connection) {
      throw new Error(
        `Error getting prompt: MCP Connection ${serverName} not found`,
      );
    }
    return await connection.client.getPrompt({
      name: promptName,
      arguments: args,
    });
  }
}
