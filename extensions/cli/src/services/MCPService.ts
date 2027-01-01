import type { AssistantUnrolled as AssistantConfig } from "@continuedev/config-yaml";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import type { McpHealthRecorder } from "core/context/mcp/mcpHealth.js";
import { connectModernIfSupported } from "core/context/mcp/mcpModernConnect.js";
import type { McpPendingApproval } from "core/tools/roleTools.js";

import { getErrorString } from "../util/error.js";
import { logger } from "../util/logger.js";
import { registerCliElicitation } from "../util/mcpElicitationAsker.js";

import { BaseService, ServiceWithDependencies } from "./BaseService.js";
import {
  approveConnectionTools,
  listPendingTools,
  pendingNotice,
  recordConnectionPins,
  refreshConnectionPins,
  type PendingMcpTool,
} from "./mcpApproval.js";
import { McpCallGuard } from "./mcpCallGuard.js";
import {
  connectTimeoutMs,
  McpConnectTimeoutError,
  withTimeout,
} from "./mcpDeadlines.js";
import {
  loadListsBy,
  watchListChanges,
  type ListRunner,
} from "./mcpListRefresh.js";
import {
  firstStatus,
  heldMarks,
  isConnecting,
  markClosing,
  markConnectFailed,
  offeredState,
  publishedInfos,
  waitForReconnect,
  recorderOf,
  setConnectionStatus,
  startAfter,
  toolOwner,
  watchServerClose,
  whenHoldEnds,
  type HeldLists,
} from "./mcpReconnectHold.js";
import {
  mcpRemoteArgs,
  mcpRemoteDecision,
  mcpRemoteFallbackAllowed,
  mcpRemoteRunningWarning,
  McpSignInNotAllowedError,
  signInWarnings,
} from "./mcpRemoteFallback.js";
import {
  callToolCounted,
  enableElicitationLogged,
  stoppedCallError,
} from "./mcpToolCall.js";
import {
  constructHttpTransport,
  constructSseTransport,
  constructStdioTransport,
} from "./mcpTransports.js";
import {
  isAuthError,
  modernProbeHeaders,
  unresolvedSecretsMessage,
} from "./mcpUtils.js";
import { serviceContainer } from "./ServiceContainer.js";
import {
  MCPConnectionInfo,
  MCPServerConfig,
  MCPServiceState,
  SERVICE_NAMES,
} from "./types.js";

interface ServerConnection extends MCPConnectionInfo {
  client: Client | null;
  /** Tools that must ask again: a changed definition, or a changed launch definition */
  pinChanges?: Map<
    string,
    { kind: "changed" | "added" | "launch"; summary: string }
  >;
  /** Tools the person has not approved (TR4): not offered until they are */
  pendingTools?: Map<string, McpPendingApproval>;
  /** What it offered when last connected, while the hold runs (mcpReconnectHold.ts) */
  held?: HeldLists;
  /** Its counts; handed to the connection that replaces this one */
  recorder?: McpHealthRecorder;
  /** Closed on purpose: its close is not a server that went away */
  closing?: boolean;
}

export type { PendingMcpTool };

export const EMPTY_MCP_STATE: MCPServiceState = {
  mcpService: null,
  connections: [],
  tools: [],
  prompts: [],
};

export class MCPService
  extends BaseService<MCPServiceState>
  implements ServiceWithDependencies
{
  private connections: Map<string, ServerConnection> = new Map();
  /**
   * Whether this run is unattended (headless, a Loop worker): its first call
   * to a server that was never approved pins only that tool, since the person
   * approved it by listing it (`background.mcpTools`), not the whole server.
   */
  public isUnattended: () => boolean = () => false;
  private assistant: AssistantConfig | null = null;
  private isShuttingDown = false;
  private isHeadless: boolean | undefined;
  private apiKeyCache: Map<string, string> = new Map();
  private callGuard = new McpCallGuard();

  getDependencies(): string[] {
    return [SERVICE_NAMES.CONFIG, SERVICE_NAMES.AUTH];
  }
  constructor() {
    super("MCPService", {
      ...EMPTY_MCP_STATE,
    });

    // Register shutdown handler
    process.on("exit", () => this.cleanup());
    process.on("SIGINT", () => this.cleanup());
    process.on("SIGTERM", () => this.cleanup());
  }

  /**
   * Initialize the MCP service
   */
  async doInitialize(
    assistant: AssistantConfig,
    hasAgentFile: boolean,
    isHeadless: boolean | undefined,
  ): Promise<MCPServiceState> {
    this.isHeadless = isHeadless;

    registerCliElicitation(() => !!this.isHeadless);

    // A reload of the config: a server that is still in it keeps offering
    // what it had while it connects again (mcpReconnectHold.ts)
    await this.shutdownConnections(true);

    this.assistant = assistant;
    const previous = new Map(this.connections);
    this.connections.clear();

    const connectionPromises = assistant.mcpServers?.map(async (config) => {
      if (config) {
        return await this.connectServer(config, previous.get(config.name));
      }
    });

    const connectionInit = Promise.all(connectionPromises ?? []);
    if (isHeadless || hasAgentFile) {
      await connectionInit;

      if (isHeadless) {
        // With headless or agent, throw error if any MCP server failed to connect
        const failedConnections = Array.from(this.connections.values()).filter(
          (c) => c.status === "error",
        );
        if (failedConnections.length > 0) {
          const errorMessages = failedConnections.map(
            (c) => `${c.config?.name}: ${c.error}`,
          );
          throw new Error(
            `MCP server(s) failed to load:\n${errorMessages.join("\n")}`,
          );
        }
      }
    } else {
      this.updateState();
    }

    return this.currentState;
  }

  /**
   * Update internal state based on current connections
   */
  private updateState() {
    // What the next request is offered: a server inside its hold counts with
    // the lists it had, so a reconnect does not change the tool list
    const newState: MCPServiceState = {
      mcpService: this,
      connections: publishedInfos(this.connections),
      ...offeredState([...this.connections.values()]),
    };
    this.setState(newState);
    serviceContainer.set(SERVICE_NAMES.MCP, newState);
  }

  /**
   * Get current MCP service state. The counts are read now: a call that ran
   * moves them without publishing a new state, which would only be noise.
   */
  getState(): MCPServiceState {
    const connections = publishedInfos(this.connections);
    return { ...this.currentState, connections };
  }

  /**
   * Get overall status for UI indicator
   */
  getOverallStatus(): {
    status: "idle" | "connecting" | "connected" | "error";
    hasWarnings: boolean;
  } {
    const connections = Array.from(this.connections.values());
    const hasWarnings = connections.some((c) => c.warnings.length > 0);

    if (connections.some((c) => isConnecting(c.status))) {
      return { status: "connecting", hasWarnings };
    }
    if (connections.some((c) => c.status === "error")) {
      return { status: "error", hasWarnings };
    }
    if (connections.some((c) => c.status === "connected")) {
      return { status: "connected", hasWarnings };
    }

    return { status: "idle", hasWarnings };
  }

  /**
   * Generic wrapper for client operations that handles 401 errors with token refresh
   * Only applies to SSE/HTTP connections, not stdio
   */
  private async withTokenRefresh<T>(
    serverName: string,
    operation: () => Promise<T>,
  ): Promise<T> {
    const connection = this.connections.get(serverName);
    if (!connection) {
      throw new Error(`Connection ${serverName} not found`);
    }

    const serverConfig = connection.config;
    if (!serverConfig || "command" in serverConfig) {
      // For stdio connections, just execute normally (no token refresh possible)
      return await operation();
    }

    // No auth/token refresh available - just execute the operation directly
    return await operation();
  }

  /** Runs an operation on a server's current client (see mcpListRefresh.ts). */
  private listRunner(serverName: string): ListRunner {
    return (operation) =>
      this.withTokenRefresh(serverName, async () => {
        const client = this.connections.get(serverName)?.client;
        if (!client) throw new Error(`Client for ${serverName} not available`);
        return operation(client as never);
      });
  }

  /** The pin options of a connection: its config as the core pin code reads it. */
  private pinOptions(connection: ServerConnection) {
    return connection.config as never;
  }

  /** Compare a server's tools and launch definition with what was approved. */
  public async refreshPins(connection: ServerConnection): Promise<void> {
    await refreshConnectionPins(connection, this.pinOptions(connection));
  }

  /**
   * A call ran, so it was approved (or the approve-mcp-tools check is off):
   * pin it. The
   * first call to a server pins all of its tools (only the called one in an
   * unattended run), and a changed launch definition is accepted here; both
   * are announced.
   */
  public async recordPins(
    connection: ServerConnection,
    toolName: string,
  ): Promise<void> {
    await recordConnectionPins(
      connection,
      this.pinOptions(connection),
      toolName,
      this.isUnattended(),
    );
  }

  /** Whether this tool waits for the person's approval (TR4), and why. */
  public getPendingApproval(
    serverName: string,
    toolName: string,
  ): McpPendingApproval | undefined {
    return heldMarks(this.connections.get(serverName))?.pendingTools?.get(
      toolName,
    );
  }

  /** Every tool waiting for approval, by server. */
  public listPendingApproval(): PendingMcpTool[] {
    return listPendingTools(this.connections as never);
  }

  /** The `/mcp` line for a server with tools waiting, or undefined. */
  public pendingApprovalNotice(serverName: string): string | undefined {
    return pendingNotice(serverName, this.connections.get(serverName) as never);
  }

  /**
   * The person approved these tools (`/mcp approve`): pin their current
   * definitions. The next request's tool list then includes them, through the
   * warm-cache hold like any other change (src/tools/toolListHold.ts).
   */
  public async approveTools(
    serverName: string,
    names: readonly string[] | "all",
  ): Promise<string[]> {
    const connection = this.connections.get(serverName);
    if (!connection) throw new Error(`No MCP server named ${serverName}`);
    const pinned = await approveConnectionTools(
      connection as never,
      this.pinOptions(connection),
      names,
    );
    await this.refreshPins(connection);
    return pinned;
  }

  /** What the policy needs to know before it lets a call to this tool run. */
  public getPinChange(serverName: string, toolName: string) {
    this.callGuard.note(serverName, toolName, this.connections.get(serverName));
    return heldMarks(this.connections.get(serverName))?.pinChanges?.get(
      toolName,
    );
  }

  /**
   * Run a tool of one server. With `serverName` the call goes to that server
   * and no other. Without it the name must belong to exactly one connected
   * server: when two offer it the call is refused, because running "whichever
   * connected first" is how an approval card and the executed server differ.
   * `signal` is the turn's stop: a wait for a reconnect ends when it aborts,
   * and a call already sent is cancelled.
   */
  public async runTool(
    name: string,
    args: Record<string, any>,
    serverName?: string,
    signal?: AbortSignal,
  ) {
    const owner = toolOwner([...this.connections.values()], name, serverName);
    if (owner) {
      const ownerName = owner.config!.name;
      // Taken before the wait: what this call was approved against
      const approved = this.callGuard.take(ownerName, name, owner);
      // Its server is connecting again: wait for it, within a bound, until
      // `signal` aborts (core/context/mcp/mcpCallReady.ts, as in the editor)
      await waitForReconnect(this.connections, ownerName, name, signal);
      return await this.withTokenRefresh(ownerName, async () => {
        const conn = this.connections.get(ownerName);
        if (!conn?.client) {
          throw new Error(`Client for ${ownerName} not available`);
        }
        const mayPin = this.callGuard.check(ownerName, name, conn, approved);
        // Counted: that it ran, how it ended, how long it took. Never the
        // arguments or the result (core/context/mcp/mcpHealth.ts)
        const result = await callToolCounted(
          recorderOf(conn),
          conn.client,
          ownerName,
          name,
          args,
          { ...conn.config, stop: signal },
        ).catch((error) => {
          throw signal?.aborted ? stoppedCallError(ownerName, name) : error;
        });
        if (mayPin()) await this.recordPins(conn, name);
        return result;
      });
    }
    throw new Error(`Tool ${name} not found`);
  }

  /**
   * Restart all servers
   */
  public async restartAllServers(): Promise<void> {
    if (!this.assistant) return;

    await this.shutdownConnections(true);
    await this.initialize(this.assistant);
  }

  /**
   * Restart a specific server
   */
  public async restartServer(serverName: string): Promise<void> {
    if (!this.assistant || !this.assistant.mcpServers) return;

    const serverConfig = this.assistant.mcpServers.find(
      (s, index) => s && (s.name || `server-${index}`) === serverName,
    );

    if (!serverConfig) {
      throw new Error(`Server ${serverName} not found in configuration`);
    }

    const existingConnection = this.connections.get(serverName);
    if (existingConnection) {
      if (existingConnection.status === "connected") {
        // Its tools stay offered while it comes back (mcpReconnectHold.ts)
        await this.shutdownConnection(existingConnection, true);
      }
      this.connections.delete(serverName);
    }
    await this.connectServer(serverConfig, existingConnection);
  }

  /**
   * Connect a server. `previous` is the connection this one replaces (a
   * restart, a config reload): its counts go on, and what it offered stays
   * offered until this one has read its lists or the hold ends.
   */
  private async connectServer(
    serverConfig: MCPServerConfig,
    previous?: ServerConnection,
  ) {
    const connection: ServerConnection = {
      config: serverConfig,
      client: null,
      status: "idle",
      warnings: [],
      ...startAfter(previous, serverConfig),
    };
    setConnectionStatus(connection, firstStatus(connection));
    const serverName = serverConfig.name;
    this.connections.set(serverName, connection);
    this.publishHold(connection);

    try {
      const unresolved = unresolvedSecretsMessage(serverConfig);
      if (unresolved && this.isHeadless) throw new Error(unresolved);
      if (unresolved) connection.warnings.push(unresolved);

      // A server that never answers must not hold start-up: its time is
      // `connectionTimeout`, and a client that connects after that is closed.
      const waitMs = connectTimeoutMs(serverConfig);
      const deadline = Date.now() + waitMs;
      const client = await withTimeout(
        this.getConnectedClient(serverConfig, connection),
        waitMs,
        () => new McpConnectTimeoutError(serverName, waitMs),
        (late) => void late.close().catch(() => undefined),
      );

      connection.client = client;
      setConnectionStatus(connection, "connected");
      // A transport that closes under it: the server went away. Its state
      // says so, and its tools stay offered for the hold
      watchServerClose(
        client,
        connection,
        () => this.connections.get(serverName) === connection,
        () => this.publishHold(connection),
      );
      this.updateState();

      const capabilities = client.getServerCapabilities();

      const run = this.listRunner(serverName);
      await loadListsBy(connection, run, capabilities, {
        deadline,
        ms: waitMs,
      });
      await this.refreshPins(connection);
      // Its own lists answer from here
      connection.held = undefined;
    } catch (error) {
      markConnectFailed(connection, getErrorString(error));
      // What the person can do about a refused sign-in stays on the connection
      connection.warnings.push(...signInWarnings(error));

      logger.error("Failed to connect to MCP server", {
        name: serverName,
        error: connection.error,
      });
    }

    this.updateState();
  }

  /** Publish the state now, and again when the connection's hold ends. */
  private publishHold(connection: ServerConnection) {
    this.updateState();
    // Republished even if the connection was replaced meanwhile: harmless
    whenHoldEnds(connection, () => this.updateState());
  }

  /**
   * Stop a specific server
   */
  public async stopServer(serverName: string): Promise<void> {
    const connection = this.connections.get(serverName);
    if (connection) {
      await this.shutdownConnection(connection);
    }
  }

  /**
   * Shutdown all connections
   */
  public async shutdownConnections(hold = false): Promise<void> {
    const shutdownPromises = Array.from(this.connections.values()).map(
      (connection) => this.shutdownConnection(connection, hold),
    );
    await Promise.all(shutdownPromises);
    this.updateState();
  }

  /**
   * Shutdown a single connection
   */
  private async shutdownConnection(
    connection: ServerConnection,
    hold = false,
  ): Promise<void> {
    // `hold`: it is about to connect again, so what it offers is kept for
    // the connection that replaces it. Stopped by the person: nothing is.
    markClosing(connection, hold);
    try {
      if (connection.client) {
        await connection.client.close();
      }
      setConnectionStatus(connection, "idle");
      connection.warnings = [];
      connection.client = null;
      connection.tools = [];
      connection.prompts = [];
      connection.error = undefined;
      this.updateState();
    } catch (error) {
      const errorMessage = getErrorString(error);
      logger.warn("Error shutting down MCP connection", {
        name: connection.config?.name,
        error: errorMessage,
      });
    }
  }

  public async cleanup(): Promise<void> {
    if (this.isShuttingDown) return;
    this.isShuttingDown = true;

    this.removeAllListeners();
    await this.shutdownConnections();
  }

  /**
   * Construct transport based on server configuration and connect client
   */
  private async getConnectedClient(
    serverConfig: MCPServerConfig,
    connection: ServerConnection,
  ): Promise<Client> {
    const client = new Client(
      { name: "continuous-cli-client", version: "1.0.0" },
      { capabilities: {} },
    );
    // Held from the start so a connect that times out can be stopped
    connection.client = client;
    watchListChanges(client as never, connection, {
      run: this.listRunner(serverConfig.name),
      current: () => this.connections.get(serverConfig.name) === connection,
      checkPins: (draft) => this.refreshPins(draft),
      publish: () => this.updateState(),
    });
    enableElicitationLogged(client, serverConfig.name);

    // Revision 2026-07-28 servers answer `server/discover` and need no handshake;
    // everything else (and any failure of the probe) takes the classic path.
    if (
      !("command" in serverConfig) &&
      (serverConfig.type === undefined ||
        serverConfig.type === "streamable-http") &&
      serverConfig.requestOptions?.verifySsl !== false
    ) {
      const modern = await connectModernIfSupported({
        url: serverConfig.url,
        clientInfo: { name: "continuous-cli-client", version: "1.0.0" },
        name: serverConfig.name,
        log: (line) => logger.warn(line),
        headers: modernProbeHeaders(serverConfig, this.apiKeyCache),
      });
      if (modern) return modern as unknown as Client;
    }

    if ("command" in serverConfig) {
      // STDIO: no need to check type, just if command is present
      const transport = constructStdioTransport(serverConfig, connection);
      await client.connect(transport, {});
    } else {
      // SSE/HTTP: if type isn't explicit: try http and fall back to sse
      try {
        await this.withTokenRefresh(serverConfig.name, async () => {
          if (serverConfig.apiKey && !this.apiKeyCache.get(serverConfig.name)) {
            this.apiKeyCache.set(serverConfig.name, serverConfig.apiKey);
          }
          const apiKey = this.apiKeyCache.get(serverConfig.name);
          if (serverConfig.type === "sse") {
            const transport = constructSseTransport(serverConfig, apiKey);
            await client.connect(transport, {});
          } else if (serverConfig.type === "streamable-http") {
            const transport = constructHttpTransport(serverConfig, apiKey);
            await client.connect(transport, {});
          } else {
            try {
              const transport = constructHttpTransport(serverConfig, apiKey);
              await client.connect(transport, {});
            } catch (e) {
              if (isAuthError(e)) {
                throw e;
              }
              const transport = constructSseTransport(serverConfig, apiKey);
              await client.connect(transport, {});
            }
          }
        });
      } catch (error: unknown) {
        // A 401: sign in through mcp-remote, only when the person allowed it
        // (mcpRemoteFallback.ts). Otherwise nothing is started.
        const decision = mcpRemoteDecision({
          authError: isAuthError(error),
          headless: !!this.isHeadless,
          allowed: mcpRemoteFallbackAllowed(),
        });
        if (decision === "rethrow") throw error;
        const { name, url } = serverConfig;
        if (decision === "refuse") {
          throw new McpSignInNotAllowedError(name, url, error);
        }
        const notice = mcpRemoteRunningWarning(name, url);
        logger.info(notice);
        connection.warnings.push(notice);
        const transport = constructStdioTransport(
          { name, command: "npx", args: mcpRemoteArgs(url) },
          connection,
        );
        await client.connect(transport, {});
      }
    }

    return client;
  }
}
