import { UnauthorizedError } from "@modelcontextprotocol/sdk/client/auth.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import {
  PromptListChangedNotificationSchema,
  ResourceListChangedNotificationSchema,
  ToolListChangedNotificationSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { homedir } from "os";
import { isAbsolute } from "path";
import type { Readable } from "stream";
import { fileURLToPath } from "url";

import {
  decodeSecretLocation,
  getTemplateVariables,
} from "@continuedev/config-yaml";
import {
  createWebFetch,
  defaultUseSystemCa,
  getTlsErrorHint,
  needsCustomAgent,
} from "@continuedev/fetch";
import {
  SSEClientTransport,
  SseError,
} from "@modelcontextprotocol/sdk/client/sse.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import {
  StreamableHTTPClientTransport,
  StreamableHTTPError,
} from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { WebSocketClientTransport } from "@modelcontextprotocol/sdk/client/websocket.js";
import {
  IDE,
  InternalMcpOptions,
  InternalSseMcpOptions,
  InternalStdioMcpOptions,
  InternalStreamableHttpMcpOptions,
  InternalWebsocketMcpOptions,
  MCPConnectionStatus,
  MCPPrompt,
  MCPResource,
  MCPResourceTemplate,
  MCPServerStatus,
  MCPTool,
} from "../..";
import type { McpPendingApproval } from "../../tools/roleTools";
import { resolveRelativePathInDir } from "../../util/ideUtils";
import { getContinueGlobalPath } from "../../util/paths";
import { getEnvPathFromUserShell } from "../../util/shellPath";
import {
  calledTools,
  pendingApprovalText,
  serverAutoApproves,
  trustedServersFromPolicyFile,
} from "./mcpApprovalHold";
import {
  listPromptsPaged,
  listResourceTemplatesPaged,
  listResourcesPaged,
  listToolsPaged,
} from "./mcpClientLists";
import { enableElicitation } from "./mcpElicitationClient";
import { listChangeNotice, suspiciousPromptNotice } from "./mcpListNotices";
import { McpHealthRecorder } from "./mcpHealth";
import { connectModernIfSupported } from "./mcpModernConnect";
import {
  DEFAULT_OAUTH_CALLBACK_PORT,
  MCPConnectionOauthProvider,
  createSignedInOauthProvider,
  getOauthCallbackUrl,
} from "./MCPOauth";
import { oauthOptionsFromSettings } from "./mcpOauthSettings";
import { announcePins, announceTrustedApproval } from "./mcpPinNotices";
import {
  MCP_CALL_RECONNECT_WAIT_MS,
  MCP_TOOL_LIST_WAIT_MS,
  MCP_RECONNECT_GRACE_MS,
} from "./mcpReconnect";
import {
  adoptFromHistory,
  adoptLegacyPin,
  approveTools,
  approveTrustedPending,
  evaluatePins,
  getToolPinStore,
  launchSpec,
  pinKey,
  recordApproval,
  type ApprovalEvents,
} from "./mcpToolPins";
import { envFilePath, envFileStamp, stdioServerEnv } from "./stdioEnv";
import {
  eventDuration,
  McpEventHistory,
  McpEventKind,
  type McpEventView,
} from "./lifecycleEvents";
import { getMcpEventSink } from "./mcpEventFile";
import { StdioLogBuffer, StdioLogView } from "./stdioLog";
import { stallAwareTimeout } from "./stallAwareTimeout";
import { abortableSleep, idleWithin } from "./mcpCallReady";
import { StdioOutputBuffer } from "./stdioOutput";
import { nodeSupportsSystemCa, withSystemCaNodeOption } from "./stdioSystemCa";
import { oauthScopeForMcpServer } from "./workspaceMcpPolicy";

/** How long a connection may take when the entry has no `connectionTimeout`. */
export const DEFAULT_MCP_TIMEOUT = 20_000; // 20 seconds

// The grace and the call's wait live in mcpReconnect.ts, which the CLI reads too
export { MCP_CALL_RECONNECT_WAIT_MS, MCP_RECONNECT_GRACE_MS };

/**
 * A server that was connected and stopped (its process exited, its connection
 * dropped) is started again after each of these waits, then left stopped for
 * the person to refresh. Without it its tools leave the model's list at the
 * end of the grace for good, and nothing says so.
 */
export const MCP_AUTO_RECONNECT_DELAYS_MS: readonly number[] = [
  1_000, 5_000, 20_000,
];

/** Connected this long before it stopped: the tries start again from the first. */
export const MCP_STABLE_AFTER_MS = 60_000;

/** What a local server gets from the editor's environment besides PATH and its own `env`. */
export const COMMONS_ENV_VARS = [
  "HOME",
  "USER",
  "USERPROFILE",
  "LOGNAME",
  "USERNAME",
];

/**
 * Did the server answer 401? Looks at the status code the transports expose
 * (and at wrapped causes) rather than the message text, because servers answer
 * with bodies like "invalid_token" or "Invalid or expired token" that never
 * mention 401. The message check stays as a fallback for other transports.
 */
export function isUnauthorizedError(error: unknown): boolean {
  let current: any = error;
  for (let depth = 0; current && depth < 4; depth++) {
    if (
      current instanceof UnauthorizedError ||
      (current instanceof SseError && current.code === 401) ||
      (current instanceof StreamableHTTPError && current.code === 401) ||
      current.code === 401 ||
      current.status === 401 ||
      current.statusCode === 401
    ) {
      return true;
    }
    current = current.cause;
  }
  return (
    error instanceof Error &&
    (error.message.includes("401") || /unauthori[sz]ed/i.test(error.message))
  );
}

export type MCPExtras = {
  ide: IDE;
};

/** The error line of a server that went away, at connect or after it. */
const SERVER_STOPPED = "The server stopped.";
/** How much of a stopped server's stderr goes with that line. */
const STOPPED_STDERR_TAIL = 1500;

/**
 * One call of `connectClient`. A Refresh, a sign-in or a config reload can
 * start the next one while this one is still waiting on the server, and the
 * timeout can pass while its requests are still out. Either way the work it
 * has left must change nothing, which it knows by checking itself against the
 * connection's current attempt.
 */
interface ConnectAttempt {
  id: number;
  /** Aborted by the next attempt, a disconnect, or removal from the config. */
  signal: AbortSignal;
  /** Aborted when the connection timeout passes. */
  timeout: AbortController;
  /** Every transport this attempt started, to close if it fails or is stale. */
  opened: Transport[];
  /** The transport closed under it. */
  lost: boolean;
  /** The sign-in this attempt sends, once it has been looked up. */
  authProvider?: MCPConnectionOauthProvider;
  /**
   * What the attempt is waiting for now. A timeout names it, so a server that
   * is fine but is not reached does not read as a slow server.
   */
  step?: string;
  /** How long this process was held up while the attempt ran (stallAwareTimeout). */
  stalledMs?: number;
}

/** Said on a server's card once it is back after stopping. */
export const mcpRestartedNotice = (name: string) =>
  `MCP server ${name} stopped and was started again.`;

/** Thrown inside an attempt that is over, to unwind it without a message. */
class StaleAttemptError extends Error {
  constructor() {
    super("This connection attempt was replaced or timed out.");
  }
}

class MCPConnection {
  public client: Client;
  /** The SDK client; `client` points at it except while a stateless server is connected. */
  private legacyClient: Client;
  public abortController: AbortController;
  private _status: MCPConnectionStatus = "not-connected";
  /**
   * What the server offered when it was last connected, kept from the moment
   * it left "connected" (a drop, a stop, a reconnect) for
   * MCP_RECONNECT_GRACE_MS. See `offeredView`.
   */
  private lastConnected:
    | {
        status: MCPServerStatus;
        changedTools: MCPConnection["changedTools"];
        pendingTools: MCPConnection["pendingTools"];
        lostAt: number;
      }
    | undefined;
  /** Told when the server leaves "connected", so the end of the grace can be noticed */
  public onLost?: () => void;
  /**
   * Told when the state changes, so the server list can show it at once.
   * Not a reason to reload the config: what is offered did not change.
   */
  public onStateChanged?: () => void;
  /**
   * Counts and times since the editor started (mcpHealth.ts). The manager
   * hands it on when the config replaces this connection.
   */
  public health = new McpHealthRecorder();

  get status(): MCPConnectionStatus {
    return this._status;
  }

  set status(next: MCPConnectionStatus) {
    const was = this._status;
    if (next !== was) this.noteTransition(was, next);
    this.setStatus(next);
    if (was !== this._status) this.onStateChanged?.();
  }

  private setStatus(next: MCPConnectionStatus) {
    const was = this._status;
    if (was === "connected" && next !== "connected" && next !== "disabled") {
      // Read before the reconnect clears the lists (connectClient); copies,
      // since a stop pushes its message onto the live errors next
      const live = this.getStatus();
      this.lastConnected = {
        status: {
          ...live,
          errors: [...live.errors],
          infos: [...live.infos],
          tools: [...live.tools],
          prompts: [...live.prompts],
          resources: [...live.resources],
          resourceTemplates: [...live.resourceTemplates],
        },
        changedTools: new Map(this.changedTools),
        pendingTools: new Map(this.pendingTools),
        lostAt: Date.now(),
      };
      this._status = next;
      this.onLost?.();
      return;
    }
    if (next === "connected" || next === "disabled") {
      // Connected again: the live lists answer. Turned off: nothing is held.
      this.lastConnected = undefined;
    }
    if (next === "connected") this.connectedAt = Date.now();
    this._status = next;
  }

  /**
   * What happened to this server over time, kept across attempts (a
   * connection's errors and log are cleared by the next attempt). See
   * lifecycleEvents.ts.
   */
  public readonly events = new McpEventHistory();
  /** The reason for the next status change, set just before it. */
  private pendingEventDetail: string | undefined;
  /**
   * The automatic restart now waiting or running (`scheduleReconnect`): try
   * `attempt` of `of`, starting at `at`; `running` once it has started.
   * Part of the one state the surfaces read (`shownState`), not a second one.
   */
  private reconnectPlan:
    { attempt: number; of: number; at: number; running: boolean } | undefined;

  /** One thing that happened, to the history and, if one is set, the file. */
  recordEvent(
    kind: McpEventKind,
    extra: { detail?: string; durationMs?: number } = {},
  ): void {
    try {
      const at = Date.now();
      const event = this.events.add(kind, extra, at);
      // The file keeps every occurrence; only the in-memory view counts repeats
      getMcpEventSink()?.write(
        { id: this.options.id, name: this.options.name },
        {
          at,
          lastAt: at,
          kind,
          detail: event.detail,
          durationMs: extra.durationMs,
          count: 1,
        },
      );
    } catch {
      // a log never breaks a connection
    }
  }

  /** The history as the card shows it. */
  getEventView(): McpEventView {
    return this.events.view();
  }

  private noteTransition(
    was: MCPConnectionStatus,
    next: MCPConnectionStatus,
  ): void {
    const now = Date.now();
    const detail = this.pendingEventDetail;
    this.pendingEventDetail = undefined;
    // The counts, the clock and the attempt's start live in one place: the
    // history below reads them, it keeps no timer of its own
    const took = this.health.attemptElapsed(now);
    this.health.state(was, next, now);
    switch (next) {
      case "connecting":
      case "reconnecting":
        // No event of its own: the outcome (connected, did not start) carries
        // how long the attempt took, and a server retried every few seconds
        // would otherwise alternate two lines that never merge
        break;
      case "connected":
        this.reconnectPlan = undefined;
        this.recordEvent(McpEventKind.Connected, { durationMs: took });
        break;
      case "error":
        this.reconnectPlan = undefined;
        if (was === "connected") {
          this.recordEvent(McpEventKind.Stopped, {
            detail,
            durationMs: this.connectedAt ? now - this.connectedAt : undefined,
          });
        } else {
          this.recordEvent(McpEventKind.Failed, { detail, durationMs: took });
        }
        break;
      case "disabled":
        this.reconnectPlan = undefined;
        this.recordEvent(McpEventKind.Disabled);
        break;
      case "not-connected":
        this.reconnectPlan = undefined;
        if (was === "connected" || was === "connecting") {
          this.recordEvent(McpEventKind.Disconnected, { detail });
        }
        break;
    }
  }

  /**
   * A connection error or a stop, said once: it is the last error of the
   * counts and the reason the history gives for the change of state that
   * follows. `detail` is the one line for the history.
   */
  private noteFailure(text: string, detail: string): void {
    this.health.error(text);
    this.pendingEventDetail = detail;
  }

  /** The tools of a server that has not come back left the model's list. */
  noteToolsLeft(): void {
    this.recordEvent(McpEventKind.ToolsLeft, {
      detail: "the server was not back within the hold",
    });
  }

  /**
   * What this server offers to the config: its live state, or for
   * MCP_RECONNECT_GRACE_MS after it left "connected", the state it had then
   * (same tools, same order, same schemas, same approval marks). A server
   * that drops and comes back with the same list changes nothing the model
   * or the prompt cache sees. A call to one of its tools in the gap waits
   * for the reconnect (`waitUntilConnected`), within a bound.
   */
  offeredView(now: number = Date.now()):
    | {
        status: MCPServerStatus;
        changedTools: MCPConnection["changedTools"];
        pendingTools: MCPConnection["pendingTools"];
        held: boolean;
      }
    | undefined {
    if (this._status === "connected") {
      return {
        status: this.getStatus(),
        changedTools: this.changedTools,
        pendingTools: this.pendingTools,
        held: false,
      };
    }
    const last = this.lastConnected;
    if (last && now - last.lostAt < MCP_RECONNECT_GRACE_MS) {
      return { ...last, held: true };
    }
    return undefined;
  }

  /** When the hold of the last connected state ends, if one is running. */
  heldUntil(): number | undefined {
    return this.lastConnected
      ? this.lastConnected.lostAt + MCP_RECONNECT_GRACE_MS
      : undefined;
  }

  /**
   * The state as it is, for the server list: unlike `offeredView`, which
   * reads "connected" for the whole grace so the tool list stays as it was,
   * this says reconnecting or stopped from the moment it happens, with the
   * messages of now and the counts.
   */
  shownState(now: number = Date.now()): {
    status: MCPConnectionStatus;
    errors: string[];
    infos: string[];
    health: ReturnType<McpHealthRecorder["snapshot"]>;
    statusSince: number | undefined;
  } {
    const until = this.heldUntil();
    const plan = this.reconnectPlan;
    return {
      status: this._status,
      errors: this.errors,
      infos: this.infos,
      health: this.health.snapshot(
        this._status !== "connected" && until !== undefined && until > now
          ? until
          : undefined,
        plan
          ? {
              attempt: plan.attempt,
              of: MCP_AUTO_RECONNECT_DELAYS_MS.length,
              at: plan.running ? undefined : plan.at,
            }
          : undefined,
      ),
      statusSince: this.shownSince(),
    };
  }

  /**
   * For a call to one of this server's tools: resolves true once the server
   * is connected, false when it is not by `ms` or cannot become so without
   * the person (disabled, stopped with an error, not connecting).
   */
  async waitUntilConnected(ms: number, signal?: AbortSignal): Promise<boolean> {
    const end = Date.now() + ms;
    while (this._status !== "connected") {
      if (signal?.aborted) return false;
      // Stopped with an error or turned off: only the person starts it again
      if (this._status === "error" || this._status === "disabled") {
        return false;
      }
      if (
        this._status !== "connecting" &&
        this._status !== "reconnecting" &&
        !this.lastConnected
      ) {
        return false;
      }
      if (Date.now() >= end) return false;
      await abortableSleep(200, signal);
    }
    return true;
  }
  public isProtectedResource = false;
  /** A request in the current connection attempt was answered with 401. */
  private sawUnauthorized = false;
  public errors: string[] = [];
  public infos: string[] = [];
  public prompts: MCPPrompt[] = [];
  public tools: MCPTool[] = [];
  /**
   * Tools whose definition changed (or that appeared) since the person
   * approved this server. They ask again at every level, IDGAF included, while
   * the `approve-mcp-tools` check is on. Empty for a
   * server seen for the first time: the normal approval flow handles that.
   */
  public changedTools: Map<
    string,
    { kind: "changed" | "added" | "launch"; summary: string }
  > = new Map();
  /**
   * Tools the person has not approved (TR4): not offered to the model until
   * they are (`approveTools`), unless the `approve-mcp-tools` check is off.
   */
  public pendingTools: Map<string, McpPendingApproval> = new Map();
  /**
   * Told when the tool list or its pin state, or the prompt or resource list,
   * changed after connect, and when a connected server stopped. Answers
   * whether the config was reloaded for it.
   */
  public onToolsChanged?: () => boolean | void;
  /** The latest `tools/list_changed` reload while it runs; see toolListSettled. */
  private toolsReload: Promise<void> | undefined;
  /** How many of those started, to drop an answer a later one replaced. */
  private toolsFetches = 0;
  /** Per kind of list: how many refetches started, to drop a stale answer. */
  private listFetches = { prompts: 0, resources: 0 };
  /** The change notices now in `infos`, replaced by the next change. */
  private listNotices = new Map<"prompts" | "resources", string[]>();
  public resources: MCPResource[] = [];
  public resourceTemplates: MCPResourceTemplate[] = [];
  private transport: Transport;
  private connectionPromise: Promise<unknown> | null = null;
  /** The id of the latest attempt; see ConnectAttempt. */
  private attemptId = 0;
  /** The transport whose close is running now; see watchForClose. */
  private closingTransport: Transport | undefined;
  /** Transports of failed attempts that have not finished closing. */
  private closing = new Set<Promise<void>>();
  /**
   * Transports that were closed. The SDK's HTTP and SSE transports run
   * `onclose` on every `close()`, and that clears whatever transport the shared
   * client has now, so a second close of an old one would detach a newer one.
   */
  private closedTransports = new WeakSet<object>();
  /** The latest attempt, so `dispose` can close what it opened. */
  private currentAttempt: ConnectAttempt | undefined;
  /** When the server last became connected, for `scheduleReconnect`. */
  private connectedAt = 0;
  /** Automatic reconnects made since the server was last stable. */
  private reconnectTries = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  /** The `envFile` the running process was started with, and its state then. */
  private envFileAtStart: { path: string; stamp: string } | undefined;
  private stdioStderr = new StdioOutputBuffer();
  // The same stderr, kept line by line for the life of the connection for the
  // Logs view. Replaced when the connection restarts.
  private stdioLog = new StdioLogBuffer();
  // The stream the child's stderr is read from, so the failure message can
  // check that it was read to the end.
  private stdioStderrStream: Readable | null = null;
  private stdioEnv: Record<string, string> = {};

  constructor(
    public options: InternalMcpOptions,
    public extras?: MCPExtras,
  ) {
    // Don't construct transport in constructor to avoid blocking
    this.transport = {} as Transport; // Will be set in connectClient

    this.client = new Client(
      {
        name: "continuous-client",
        version: "1.0.0",
      },
      {
        capabilities: {},
      },
    );
    this.legacyClient = this.client;

    this.abortController = new AbortController();

    // `tools/list_changed`: fetch the list again and compare it with the pins,
    // so a definition swapped in mid-session is held to the same rule as one
    // seen at connect.
    this.client.setNotificationHandler(
      ToolListChangedNotificationSchema,
      () => {
        const reload = this.reloadTools();
        this.toolsReload = reload;
        void reload.finally(() => {
          if (this.toolsReload === reload) this.toolsReload = undefined;
        });
        return reload;
      },
    );
    this.client.setNotificationHandler(
      PromptListChangedNotificationSchema,
      () => this.reloadPrompts(),
    );
    this.client.setNotificationHandler(
      ResourceListChangedNotificationSchema,
      () => this.reloadResources(),
    );

    // A folder's server does not start, and does not open a transport, until
    // that folder is trusted. connectClient checks this again.
    if (this.options.projectTrust === "required") {
      this.status = "disabled";
      this.infos.push(
        "Defined by this folder, which is not trusted, so this server was not started.",
      );
    }
  }

  /**
   * `prompts/list_changed`: fetch every page again, say what differs and warn
   * about definitions that read like instructions. The reload that follows
   * fetches each prompt's text again.
   */
  private async reloadPrompts(): Promise<void> {
    if (this.status !== "connected") return;
    const fetch = ++this.listFetches.prompts;
    const { signal } = this.abortController;
    try {
      const { items, warning } = await listPromptsPaged(this.client, {
        signal,
      });
      // A later notification or a reconnect owns the list now
      if (signal.aborted || fetch !== this.listFetches.prompts) return;
      const changed = listChangeNotice<MCPPrompt>(
        this.options.name,
        "prompt",
        this.prompts,
        items,
        (p) => p.name,
      );
      this.prompts = items;
      if (warning) this.addInfoOnce(warning);
      if (changed) {
        this.setListNotices("prompts", [
          changed,
          suspiciousPromptNotice(this.options.name, items),
        ]);
      }
      this.onToolsChanged?.();
    } catch (e) {
      if (signal.aborted) return;
      this.errors.push(
        `Error reloading prompts for MCP Server ${this.options.name}: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  }

  /**
   * `resources/list_changed`: fetch every page of the resources and of the
   * templates again. A list that fails to load keeps what it had.
   */
  private async reloadResources(): Promise<void> {
    if (this.status !== "connected") return;
    const fetch = ++this.listFetches.resources;
    const { signal } = this.abortController;
    const [resources, templates] = await Promise.allSettled([
      listResourcesPaged(this.client, { signal }),
      listResourceTemplatesPaged(this.client, { signal }),
    ]);
    if (signal.aborted || fetch !== this.listFetches.resources) return;

    const notices: (string | undefined)[] = [];
    if (resources.status === "fulfilled") {
      const { items, warning } = resources.value;
      notices.push(
        listChangeNotice<MCPResource>(
          this.options.name,
          "resource",
          this.resources,
          items,
          (r) => r.uri,
        ),
      );
      this.resources = items;
      if (warning) this.addInfoOnce(warning);
    }
    if (templates.status === "fulfilled") {
      const { items, warning } = templates.value;
      notices.push(
        listChangeNotice<MCPResourceTemplate>(
          this.options.name,
          "resource template",
          this.resourceTemplates,
          items,
          (t) => t.uriTemplate,
        ),
      );
      this.resourceTemplates = items;
      if (warning) this.addInfoOnce(warning);
    }
    for (const [what, result] of [
      ["resources", resources],
      ["resource templates", templates],
    ] as const) {
      if (result.status === "rejected") {
        const e = result.reason;
        this.errors.push(
          `Error reloading ${what} for MCP Server ${this.options.name}: ${e instanceof Error ? e.message : String(e)}`,
        );
      }
    }
    if (notices.some(Boolean)) this.setListNotices("resources", notices);
    this.onToolsChanged?.();
  }

  private addInfoOnce(message: string) {
    if (!this.infos.includes(message)) this.infos.push(message);
  }

  /** Replace the last notices of this kind, so repeats do not pile up. */
  private setListNotices(
    kind: "prompts" | "resources",
    notices: (string | undefined)[],
  ) {
    const old = this.listNotices.get(kind) ?? [];
    const next = notices.filter((n): n is string => !!n);
    this.infos = [...this.infos.filter((i) => !old.includes(i)), ...next];
    this.listNotices.set(kind, next);
    for (const n of next) console.warn(n);
  }

  /**
   * A check that turns true once the attempt (or the connection) that is
   * current now has been replaced, aborted or disconnected. Capture it before
   * an await and ask it after.
   */
  private watchLive(): () => boolean {
    const id = this.attemptId;
    const { signal } = this.abortController;
    return () => id !== this.attemptId || signal.aborted;
  }

  async disconnect(disable = false) {
    // Whatever attempt is running is stale from here, and the close below is
    // not a server that stopped
    this.attemptId++;
    this.connectionPromise = null;
    this.abortController.abort();
    // Said now, not when the close ends (it can take seconds): a disabled
    // server does not connect in the meantime, and a connect that starts
    // meanwhile keeps its own status.
    this.status = disable ? "disabled" : "not-connected";
    const transport = this.transport;
    try {
      await this.closeClient();
    } finally {
      // Even if the client failed to close. Before the first successful
      // connect there is no transport yet.
      await this.closeTransport(transport);
    }
  }

  /**
   * Close the client, and remember which transport that closed. A
   * transport the client was attached to is closed by it.
   */
  private async closeClient(): Promise<void> {
    const attached = this.legacyClient.transport;
    if (attached) this.closedTransports.add(attached);
    try {
      await this.client.close();
    } catch (e) {
      // It may still be open, and closing it directly is then the way out
      if (attached) this.closedTransports.delete(attached);
      throw e;
    }
  }

  /**
   * Close a transport once, and only while the shared client is not attached
   * to another: closing an old one then would detach the new one.
   */
  private closeTransport(transport: Transport): Promise<void> {
    if (!transport.close || this.closedTransports.has(transport)) {
      return Promise.resolve();
    }
    this.closedTransports.add(transport);
    const attached = this.legacyClient.transport;
    if (attached && attached !== transport) return Promise.resolve();
    return Promise.resolve()
      .then(() => transport.close())
      .catch(() => {});
  }

  /**
   * Stop everything this connection has open: the client and every transport,
   * including those of an attempt still running. Never rejects. Shutdown awaits
   * it, bounded, and so does removal from the config.
   */
  async dispose(): Promise<void> {
    this.attemptId++;
    this.connectionPromise = null;
    this.abortController.abort();
    const transport = this.transport;
    // The client first, which closes the transport it is attached to; the rest
    // is what it is not attached to.
    const clientClosed = this.closeClient();
    const attempt = this.currentAttempt;
    if (attempt) this.closeOpened(attempt);
    await Promise.allSettled([...this.closing, clientClosed]);
    await this.closeTransport(transport);
  }

  /** `tools/list_changed`: fetch the list again and compare it with the pins. */
  private async reloadTools(): Promise<void> {
    if (this.status !== "connected") return;
    // A reconnect, a disconnect or a server that stopped while the list
    // loaded owns the state now
    const superseded = this.watchLive();
    const over = () => superseded() || this.status !== "connected";
    const fetch = ++this.toolsFetches;
    try {
      const { items, warning } = await listToolsPaged(this.client, {
        signal: this.abortController.signal,
      });
      // A later notification owns the list, in whatever order they answer
      if (over() || fetch !== this.toolsFetches) return;
      this.tools = items;
      if (warning) this.infos.push(warning);
      await this.refreshPins();
      if (over()) return;
      this.health.toolListChanged(this.onToolsChanged?.() === true);
    } catch (e) {
      if (over()) return;
      this.errors.push(
        `Error reloading tools for MCP Server ${this.options.name}: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  }

  /**
   * Waits for the announced tool lists that are still loading, so that a call
   * is compared with the list the server says it has now. False when `signal`
   * aborts or `ms` passes first. Never rejects.
   */
  toolListSettled(
    signal?: AbortSignal,
    ms: number = MCP_TOOL_LIST_WAIT_MS,
  ): Promise<boolean> {
    return idleWithin(() => this.toolsReload, ms, signal);
  }

  /** Compare the current tools with the pins and set `changedTools`. */
  async refreshPins(): Promise<void> {
    // A reconnect or a disconnect during the awaits below owns the state
    const superseded = this.watchLive();
    try {
      await adoptLegacyPin(this.options, getToolPinStore());
      // Upgrade: a server someone used before this release stays approved
      const adopted = await adoptFromHistory(
        pinKey(this.options),
        { name: this.options.name, id: this.options.id },
        this.tools,
        getToolPinStore(),
        await calledTools(getContinueGlobalPath()),
        launchSpec(this.options),
      );
      if (superseded()) return;
      if (adopted) {
        this.infos.push(
          `MCP server ${this.options.name} was used before this version, so its current tools stay approved. A tool it adds or changes later waits for your approval.`,
        );
      }
      let { flagged, pending } = await evaluatePins(
        pinKey(this.options),
        this.tools,
        getToolPinStore(),
        launchSpec(this.options),
      );
      // TR24: a server the person trusts pins what it lists on sight
      const trustedPinned = await approveTrustedPending(
        pinKey(this.options),
        this.tools,
        getToolPinStore(),
        pending,
        serverAutoApproves(
          this.options,
          trustedServersFromPolicyFile(getContinueGlobalPath()),
        ),
        launchSpec(this.options),
      );
      if (superseded()) return;
      if (trustedPinned.length) {
        announceTrustedApproval(this.options.name, trustedPinned, this.infos);
        ({ flagged, pending } = await evaluatePins(
          pinKey(this.options),
          this.tools,
          getToolPinStore(),
          launchSpec(this.options),
        ));
        if (superseded()) return;
      }
      this.changedTools = flagged;
      this.pendingTools = pending;
    } catch (e) {
      if (superseded()) return;
      // The comparison failed (file system error): no new information.
      this.errors.push(
        `Could not check the saved tool definitions for MCP Server ${this.options.name}: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  }

  /**
   * A call to this tool ran, so it was approved (or the `approve-mcp-tools`
   * check is off).
   * Pins it: a `new` server is pinned whole, a changed server only has this
   * tool's new definition accepted. Reloads the tool flags if that changed
   * anything.
   */
  async recordToolUse(toolName: string): Promise<void> {
    try {
      await adoptLegacyPin(this.options, getToolPinStore());
      const events: ApprovalEvents = {};
      const changed = await recordApproval(
        pinKey(this.options),
        this.tools,
        getToolPinStore(),
        toolName,
        new Date(),
        launchSpec(this.options),
        events,
      );
      if (!changed) return;
      announcePins(this.options.name, events, this.infos);
      const before = this.changedTools.size;
      await this.refreshPins();
      if (this.changedTools.size !== before) this.onToolsChanged?.();
    } catch (e) {
      console.error("Could not save the MCP tool pin", e);
    }
  }

  /**
   * What a stdio server has written to stderr since it was last started,
   * bounded by `StdioOutputBuffer` and masked with the server's own
   * environment. Empty for a remote server. The add wizard's probe reads it.
   */
  getCapturedStderr(): string {
    return this.stdioStderr.isEmpty
      ? ""
      : this.stdioStderr.render(this.stdioEnv);
  }

  /**
   * What the Logs view shows: a local server's stderr since it was last
   * started, line by line, masked with the server's own environment.
   * `undefined` for a server that is not a local process.
   */
  getStdioLog(): StdioLogView | undefined {
    // A remote server has no stderr, but this client writes its own lines
    // (a question declined without asking, a refused action) to the same log
    if (this.options.type !== "stdio" && this.stdioLog.isEmpty) {
      return undefined;
    }
    return this.stdioLog.view(this.stdioEnv);
  }

  /**
   * One line of this client's own, for the Logs view: what it did on behalf
   * of the server (answered a question, was refused). Masked when read, like
   * the server's stderr. `alsoInfo` shows it on the server's card too.
   */
  logEvent(line: string, alsoInfo = false): void {
    try {
      this.stdioLog.append(
        `[continuous] ${line.replace(/\s*\r?\n\s*/g, " ")}\n`,
      );
      if (alsoInfo) this.addInfoOnce(line);
    } catch {
      // a log never blocks a call
    }
  }

  /**
   * The person approved these tools (or all of them): pin them and tell the
   * manager, which reloads the config. The new tool list then goes through
   * the warm-cache hold like any other change (core/tools/toolListHold.ts).
   */
  async approveTools(names: readonly string[] | "all"): Promise<string[]> {
    const pinned = await approveTools(
      pinKey(this.options),
      this.tools,
      getToolPinStore(),
      names,
      new Date(),
      launchSpec(this.options),
    );
    await this.refreshPins();
    if (pinned.length) this.onToolsChanged?.();
    return pinned;
  }

  /** What the server card shows while tools wait for approval. */
  pendingApprovalNotice(): string | undefined {
    return pendingApprovalText(this.options.name, this.pendingTools);
  }

  getStatus(): MCPServerStatus {
    return {
      ...this.options,
      errors: this.errors,
      infos: this.infos,
      prompts: this.prompts,
      resources: this.resources,
      resourceTemplates: this.resourceTemplates,
      tools: this.tools,
      status: this.status,
      isProtectedResource: this.isProtectedResource,
      // Not while connected: what a connected server offers must read the
      // same after it drops and comes back inside the hold (offeredView), or
      // the config reloads and the model's tool list changes for nothing. The
      // page needs it only for a server that is down.
      statusSince: this.shownSince(),
    };
  }

  /**
   * Since when the server has been in the state it is in, for the server list
   * and the servers-down indicator: the clock the counts keep. Not while
   * connected, so a server that drops and returns reads as it did.
   */
  private shownSince(): number | undefined {
    return this._status !== "connected" ? this.health.stateSince() : undefined;
  }

  /** Superseded by a later attempt, a disconnect or removal: it changes nothing. */
  private isStale(attempt: ConnectAttempt): boolean {
    return attempt.id !== this.attemptId || attempt.signal.aborted;
  }

  /** Still the attempt that decides this connection's state, and in time. */
  /** Say what the attempt waits for while `work` runs. */
  private async at<T>(
    attempt: ConnectAttempt | undefined,
    step: string,
    work: Promise<T>,
  ): Promise<T> {
    if (attempt) attempt.step = step;
    return work;
  }

  private assertLive(attempt: ConnectAttempt): void {
    if (this.isStale(attempt) || attempt.timeout.signal.aborted) {
      throw new StaleAttemptError();
    }
  }

  /**
   * Close what an attempt opened, which for a local server stops the process.
   * Not awaited by the caller: the SDK gives a child up to four seconds. The
   * next attempt waits for it, because the client stays attached to a
   * transport until that transport has closed.
   */
  private closeOpened(attempt: ConnectAttempt): void {
    for (const transport of attempt.opened.splice(0)) {
      const closing: Promise<void> = this.closeTransport(transport).finally(
        () => this.closing.delete(closing),
      );
      this.closing.add(closing);
    }
  }

  async connectClient(forceRefresh: boolean, externalSignal: AbortSignal) {
    if (this.options.projectTrust === "required") {
      this.status = "disabled";
      return;
    }
    if (this.status === "disabled") {
      return;
    }
    if (!forceRefresh) {
      // Already connected
      if (this.status === "connected") {
        return;
      }

      // Connection is already in progress; wait for it to complete
      if (this.connectionPromise) {
        await this.connectionPromise;
        return;
      }
    }

    // Connected before, in this run of the editor: this is a reconnect
    this.status =
      this._status === "connected" || this.lastConnected
        ? "reconnecting"
        : "connecting";
    // A try started (this one, or a Refresh that overtakes the wait for the
    // automatic one): the wait before it, if there was one, is over
    clearTimeout(this.reconnectTimer);
    this.health.attemptStarted();
    if (this.reconnectPlan && !this.reconnectPlan.running) {
      this.reconnectPlan.running = true;
      // The status is "reconnecting" still, so the setter told nobody
      this.onStateChanged?.();
    }
    this.tools = [];
    this.changedTools = new Map();
    this.pendingTools = new Map();
    this.prompts = [];
    this.resources = [];
    this.resourceTemplates = [];
    this.errors = [];
    this.infos = [];
    this.stdioStderr = new StdioOutputBuffer();
    this.stdioLog = new StdioLogBuffer();
    this.stdioStderrStream = null;

    this.abortController.abort();
    this.abortController = new AbortController();

    // From here on an earlier attempt is stale: whatever it still has running
    // finds a different id and leaves this one's state alone.
    const attempt: ConnectAttempt = {
      id: ++this.attemptId,
      signal: this.abortController.signal,
      timeout: new AbortController(),
      opened: [],
      lost: false,
    };
    this.currentAttempt = attempt;
    const run = this.runAttempt(attempt, externalSignal);
    this.connectionPromise = run;
    await run;
  }

  private async runAttempt(
    attempt: ConnectAttempt,
    externalSignal: AbortSignal,
  ): Promise<void> {
    await Promise.race([
      // If aborted by a refresh or other, stop waiting. The attempt goes on
      // unless a later one replaced it.
      new Promise((resolve) => {
        externalSignal.addEventListener("abort", () => {
          resolve(undefined);
        });
      }),
      new Promise((resolve) => {
        attempt.signal.addEventListener("abort", () => {
          resolve(undefined);
        });
      }),
      this.connectWithTimeout(attempt),
    ]);
  }

  /**
   * What comes before the transport opens: wait for the previous attempt's
   * transport to close, and look up the sign-in. Inside the timeout, so a step
   * that hangs fails the attempt like any other, and a throw is its failure.
   */
  private async prepare(attempt: ConnectAttempt): Promise<void> {
    // A transport a failed attempt is still closing holds the client
    await this.at(
      attempt,
      "the process of the previous attempt to finish closing",
      Promise.allSettled([...this.closing]),
    );
    this.assertLive(attempt);
    // Reconnecting (Refresh, or after signing in) must not leave the previous
    // transport attached: the SDK refuses a second connect() otherwise.
    try {
      await this.at(
        attempt,
        "the previous connection to close",
        this.closeClient(),
      );
    } catch {
      // nothing to close, or it was already closed
    }
    this.assertLive(attempt);
    // A previous stateless connection is replaced by the SDK client; the
    // negotiation below decides again.
    this.client = this.legacyClient;
    // Declared in the handshake, so it has to happen before connect().
    try {
      const enabled = enableElicitation(
        this.client,
        this.options.name,
        () => this.abortController.signal,
        (line) => this.logEvent(line),
      );
      // A local process keeps its Logs view to what the process wrote
      if (!enabled.enabled && this.options.type !== "stdio") {
        this.logEvent(
          `Questions from ${this.options.name} are not enabled on the classic connection: ${enabled.reason}`,
        );
      }
    } catch (e) {
      this.infos.push(
        `Confirmation prompts from ${this.options.name} are off: ${e instanceof Error ? e.message : String(e)}`,
      );
    }

    this.sawUnauthorized = false;
    // OAuth for SSE and streamable-http: if the user has signed in, hand the
    // SDK a provider so it sends the token and refreshes it when it expires.
    attempt.authProvider = await this.at(
      attempt,
      "the saved sign-in to be looked up",
      this.getAuthProvider(attempt),
    );
    this.assertLive(attempt);

    const vars = getTemplateVariables(JSON.stringify(this.options));
    const unrendered = vars.map((v) => {
      const stripped = v.replace("secrets.", "");
      try {
        return decodeSecretLocation(stripped).secretName;
      } catch {
        return stripped;
      }
    });

    if (unrendered.length > 0) {
      this.errors.push(
        `${this.options.name} MCP Server has unresolved secrets: ${unrendered.join(", ")}.
Set each one in ~/.continuous/.env, <workspace>/.continuous/.env or <workspace>/.env (NAME=value), or as an environment variable.`,
      );
    }
  }

  /** Prepare, connect and load the lists within the timeout, or record why not. */
  private async connectWithTimeout(attempt: ConnectAttempt): Promise<void> {
    // Not a plain timer: when this process was held up, the time it was
    // blocked is not the server's silence, and is given back (stallAwareTimeout)
    const connectionTimeout = stallAwareTimeout({
      ms: this.options.timeout ?? DEFAULT_MCP_TIMEOUT,
      onStall: ({ lateMs }) =>
        this.logEvent(
          `This window was held up for ${Math.round(lateMs / 1000)} s while connecting; the connection gets that time back.`,
        ),
      onExpire: ({ stalledMs }) => {
        attempt.stalledMs = stalledMs;
        attempt.timeout.abort();
      },
    });

    try {
      await Promise.race([
        new Promise((_, reject) => {
          attempt.timeout.signal.addEventListener("abort", () => {
            const stalled = attempt.stalledMs ?? 0;
            reject(
              new Error(
                (attempt.step
                  ? `Connection timed out while waiting for ${attempt.step}`
                  : "Connection timed out") +
                  (stalled >= 1_000
                    ? `\n\nThis window was held up for ${Math.round(stalled / 1000)} s while this ran, so the server may be fine. Reload the window if it keeps happening.`
                    : ""),
              ),
            );
          });
        }),
        this.prepare(attempt).then(() =>
          this.openAndLoad(attempt, attempt.authProvider),
        ),
      ]);
    } catch (error) {
      await this.failAttempt(attempt, error, !!attempt.authProvider);
    } finally {
      connectionTimeout.cancel();
      if (attempt.id === this.attemptId) {
        this.connectionPromise = null;
      }
    }
  }

  /**
   * The attempt failed or ran out of time. Whatever it opened is closed, so a
   * local server that never answered does not stay running. A stale attempt
   * stops there: the status and the messages belong to the attempt after it.
   */
  private async failAttempt(
    attempt: ConnectAttempt,
    error: unknown,
    hadSignIn: boolean,
  ): Promise<void> {
    this.closeOpened(attempt);
    if (this.isStale(attempt)) return;

    let errorMessage = this.connectFailureMessage(error, hadSignIn);

    // Include stderr if the stdio server wrote any. Capped, and masked
    // with the shared secret scanner. stdout is the protocol channel
    // and is not captured.
    const stderrStream = this.stdioStderrStream;
    if (
      stderrStream &&
      !stderrStream.readableEnded &&
      !stderrStream.destroyed
    ) {
      // The transport closes on the child's "close" event, which Node
      // emits after the child's stdio has reached end of file, so a
      // child that exited has normally been read to the end already.
      // This covers the hop through the transport's own stream. A child
      // that is still running (a timeout) never ends its stderr, hence
      // the cap.
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([
        new Promise<void>((resolve) => {
          stderrStream.once("end", resolve);
          stderrStream.once("close", resolve);
        }),
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, 250);
        }),
      ]);
      clearTimeout(timer);
      if (this.isStale(attempt)) return;
    }
    // By its command, not its `type`: a config that writes only
    // `command:` has no type, and is the usual way to write one
    if ("command" in this.options && !this.stdioStderr.isEmpty) {
      errorMessage += `\n\nProcess output:\nSTDERR:\n${this.stdioStderr.render(this.stdioEnv)}`;
    }

    // One entry point: the same text is the last error of the counts and, cut
    // to a line without the lead-in and the process output (which are on the
    // card), the reason the history keeps
    this.noteFailure(
      errorMessage,
      errorMessage
        .replace(/^Failed to connect to "[^"]*"\s*/, "")
        .split("\n\nProcess output:")[0],
    );
    // The message first: the status change is what sends the state to the page
    this.errors.push(errorMessage);
    this.status = "error";
  }

  /** The first lines of the connect-failure message, and the hints that go with them. */
  private connectFailureMessage(error: unknown, hadSignIn: boolean): string {
    let errorMessage = `Failed to connect to "${this.options.name}"\n`;
    if (error instanceof Error) {
      const msg = error.message.toLowerCase();
      if (msg.includes("spawn") && msg.includes("enoent")) {
        const command = msg.split(" ")[1];
        errorMessage += `Error: command "${command}" not found. To use this MCP server, install the ${command} CLI.`;
        if (["uv", "uvx"].includes(command)) {
          this.infos.push(
            "Please install uv by following the installation guide: https://docs.astral.sh/uv/getting-started/installation/",
          );
        }
        if (["node", "npx"].includes(command)) {
          this.infos.push(
            "Please install npx by following the installation guide: https://docs.npmjs.com/downloading-and-installing-node-js-and-npm",
          );
        }
      } else {
        errorMessage += "Error: " + error.message;
      }
    }

    const tlsHint = getTlsErrorHint(error);
    if (tlsHint) {
      errorMessage += `\n\n${tlsHint}`;
    }

    if (this.sawUnauthorized || isUnauthorizedError(error)) {
      this.isProtectedResource = true;
      this.infos.push(this.signInGuidance(hadSignIn));
    }
    return errorMessage;
  }

  /** Start `transport` for this attempt, unless the attempt is over. */
  private async attach(
    attempt: ConnectAttempt,
    transport: Transport,
  ): Promise<void> {
    this.assertLive(attempt);
    attempt.opened.push(transport);
    await this.at(
      attempt,
      "the server to answer the MCP handshake (initialize)",
      this.client.connect(transport, {}),
    );
    this.assertLive(attempt);
    this.transport = transport;
  }

  private async openTransport(
    attempt: ConnectAttempt,
    authProvider: MCPConnectionOauthProvider | undefined,
  ): Promise<void> {
    if ("command" in this.options) {
      // STDIO: no need to check type, just if command is present
      const transport = await this.constructStdioTransport(
        this.options,
        attempt,
      );
      try {
        await this.attach(attempt, transport);
      } catch (error) {
        // Allow the case where for whatever reason is already connected
        if (
          error instanceof Error &&
          error.message.startsWith("StdioClientTransport already started")
        ) {
          await this.client.close();
          this.assertLive(attempt);
          await this.client.connect(transport);
          this.assertLive(attempt);
          this.transport = transport;
        } else {
          throw error;
        }
      }
      return;
    }
    const modern = await this.connectStateless(authProvider);
    if (modern) {
      // Revision 2026-07-28: no handshake and no transport to open.
      this.assertLive(attempt);
      this.client = modern;
      this.transport = { close: async () => {} } as Transport;
      return;
    }
    // SSE/HTTP: if type isn't explicit: try http and fall back to sse
    if (this.options.type === "sse") {
      await this.attach(
        attempt,
        this.constructSseTransport(this.options, authProvider),
      );
    } else if (this.options.type === "streamable-http") {
      await this.attach(
        attempt,
        this.constructHttpTransport(this.options, authProvider),
      );
    } else if (this.options.type === "websocket") {
      await this.attach(
        attempt,
        this.constructWebsocketTransport(this.options),
      );
    } else if (this.options.type) {
      throw new Error(`Unsupported transport type: ${this.options.type}`);
    } else {
      try {
        await this.attach(
          attempt,
          this.constructHttpTransport(
            { ...this.options, type: "streamable-http" },
            authProvider,
          ),
        );
      } catch (httpError) {
        if (httpError instanceof StaleAttemptError) throw httpError;
        // Remember a 401 from the first attempt: the final error
        // below is a plain Error that no longer carries the status.
        // Only the attempt that is still current may say so
        this.assertLive(attempt);
        if (isUnauthorizedError(httpError)) {
          this.sawUnauthorized = true;
        }
        try {
          await this.attach(
            attempt,
            this.constructSseTransport(
              { ...this.options, type: "sse" },
              authProvider,
            ),
          );
        } catch (e) {
          if (e instanceof StaleAttemptError) throw e;
          this.assertLive(attempt);
          if (isUnauthorizedError(e)) {
            this.sawUnauthorized = true;
          }
          throw new Error(
            `MCP config with URL and no type specified failed both SSE and HTTP connection: ${e instanceof Error ? e.message : String(e)}`,
          );
        }
      }
    }
  }

  /**
   * One list of the server. A failure is a message and the connection goes
   * on, unless the attempt is over: then nothing is kept.
   */
  private async loadList<T>(
    attempt: ConnectAttempt,
    what: string,
    fetch: () => Promise<{ items: T[]; warning?: string }>,
    keep: (items: T[]) => void | Promise<void>,
  ): Promise<void> {
    try {
      attempt.step = `the server's list of ${what}`;
      const { items, warning } = await fetch();
      this.assertLive(attempt);
      if (warning) this.infos.push(warning);
      await keep(items);
    } catch (e) {
      this.assertLive(attempt);
      let errorMessage = `Error loading ${what} for MCP Server ${this.options.name}`;
      if (e instanceof Error) {
        errorMessage += `: ${e.message}`;
      }
      this.errors.push(errorMessage);
    }
  }

  private async openAndLoad(
    attempt: ConnectAttempt,
    authProvider: MCPConnectionOauthProvider | undefined,
  ): Promise<void> {
    await this.openTransport(attempt, authProvider);
    this.watchForClose(attempt);

    const capabilities = this.client.getServerCapabilities();
    const signal = attempt.timeout.signal;

    // Resources <—> Context Provider
    if (capabilities?.resources) {
      await this.loadList(
        attempt,
        "resources",
        () => listResourcesPaged(this.client, { signal }),
        (items) => {
          this.resources = items;
        },
      );
      await this.loadList(
        attempt,
        "resource templates",
        () => listResourceTemplatesPaged(this.client, { signal }),
        (items) => {
          this.resourceTemplates = items;
        },
      );
    }

    // Tools <—> Tools
    if (capabilities?.tools) {
      await this.loadList(
        attempt,
        "tools",
        () => listToolsPaged(this.client, { signal }),
        async (items) => {
          this.tools = items;
          await this.refreshPins();
        },
      );
    }

    // Prompts <—> Slash commands
    if (capabilities?.prompts) {
      await this.loadList(
        attempt,
        "prompts",
        () => listPromptsPaged(this.client, { signal }),
        (items) => {
          this.prompts = items;
        },
      );
    }

    this.assertLive(attempt);
    if (attempt.lost) {
      // It went away while the lists were loading
      throw new Error(SERVER_STOPPED);
    }
    this.status = "connected";
  }

  /**
   * The SDK calls `onclose` when the transport closes for any reason: the
   * process exited, the socket dropped, or this class closed it. Only the
   * first two are news, and only for the attempt that is still current.
   * `onerror` is not watched: the SDK also raises it for things a connection
   * survives, such as a reply to a request it no longer waits for.
   */
  private watchForClose(attempt: ConnectAttempt): void {
    if (this.client !== this.legacyClient) return;
    // The SDK's `onclose` says that a transport closed, not which. The client
    // is shared, so an older attempt's transport can finish closing after this
    // handler replaced the one it was set for. Noting the transport whose
    // close is running tells the two apart.
    const transport = this.transport;
    const sdkClose = transport.onclose;
    transport.onclose = () => {
      this.closingTransport = transport;
      try {
        sdkClose?.();
      } finally {
        this.closingTransport = undefined;
      }
    };
    this.client.onclose = () => {
      if (this.closingTransport && this.closingTransport !== transport) return;
      if (this.isStale(attempt)) return;
      attempt.lost = true;
      if (this.status === "connected") {
        const wasStableFor = Date.now() - this.connectedAt;
        this.reportServerStopped();
        this.scheduleReconnect(wasStableFor >= MCP_STABLE_AFTER_MS);
      }
    };
  }

  /**
   * Start a server that stopped again, a few times, with growing waits. Not
   * when the person turned it off or refreshed it meanwhile (a new attempt
   * owns the state then), and not for good once the tries are used: the
   * person's Refresh starts it after that.
   */
  private scheduleReconnect(stable: boolean): void {
    if (stable) this.reconnectTries = 0;
    clearTimeout(this.reconnectTimer);
    const delay = MCP_AUTO_RECONNECT_DELAYS_MS[this.reconnectTries];
    if (delay === undefined) {
      this.recordEvent(McpEventKind.GaveUp, {
        detail: `stopped ${MCP_AUTO_RECONNECT_DELAYS_MS.length} times in a row; Refresh starts it`,
      });
      this.infos.push(
        `MCP server ${this.options.name} stopped ${MCP_AUTO_RECONNECT_DELAYS_MS.length} times in a row and was started again each time. Use Refresh to start it.`,
      );
      // The status stays as it is, so nothing else sends the notice
      this.onStateChanged?.();
      return;
    }
    this.recordEvent(McpEventKind.ReconnectScheduled, {
      detail: `try ${this.reconnectTries + 1} of ${MCP_AUTO_RECONNECT_DELAYS_MS.length} in ${eventDuration(delay)}`,
    });
    const id = this.attemptId;
    // From here until it is connected again, or it is left to the person, the
    // server reads "Reconnecting", with the try and when it starts: the one
    // state every surface shows (shownState), and what a call to its tools
    // waits on (waitUntilConnected)
    this.reconnectPlan = {
      attempt: this.reconnectTries + 1,
      of: MCP_AUTO_RECONNECT_DELAYS_MS.length,
      at: Date.now() + delay,
      running: false,
    };
    this.status = "reconnecting";
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = undefined;
      // Refreshed, turned off or removed since: that owns the server now
      if (id !== this.attemptId || this._status !== "reconnecting") return;
      if (this.options.projectTrust === "required") return;
      this.reconnectTries++;
      void this.connectClient(true, new AbortController().signal)
        .then(() => {
          if (this._status === "connected") {
            this.infos.push(mcpRestartedNotice(this.options.name));
            this.onStateChanged?.();
            // Back after the hold ended, its tools have to be offered again.
            // Inside it, with the same lists, this reloads nothing.
            this.onToolsChanged?.();
          }
        })
        .catch(() => {});
    }, delay);
    // Never keeps the process alive
    (this.reconnectTimer as { unref?: () => void }).unref?.();
  }

  /** A connected server went away. `scheduleReconnect` starts it again. */
  private reportServerStopped(): void {
    this.health.dropped();
    this.noteFailure(
      `MCP server ${this.options.name}: ${SERVER_STOPPED}`,
      SERVER_STOPPED,
    );
    this.status = "error";
    let message = `MCP server ${this.options.name}: ${SERVER_STOPPED}`;
    const output = this.getCapturedStderr().trimEnd();
    if (output) {
      // Masked before it is cut, so no part of a secret is left by the cut
      const tail = output.slice(-STOPPED_STDERR_TAIL).replace(/^[^\n]*\n/, "");
      message += `\n\nThe last it wrote:\n${output.length > STOPPED_STDERR_TAIL ? tail : output}`;
    }
    this.errors.push(message);
    this.onToolsChanged?.();
  }

  /** Where OAuth settings for this server live, if it is a remote one. */
  private get oauthSettings() {
    return "oauth" in this.options ? this.options.oauth : undefined;
  }

  /**
   * Provider for servers the user has signed in to. Undefined when there is no
   * stored sign-in (or no IDE to talk to), so a first connection never starts
   * OAuth on its own.
   */
  private async getAuthProvider(
    attempt: ConnectAttempt,
  ): Promise<MCPConnectionOauthProvider | undefined> {
    if (
      !("url" in this.options) ||
      this.options.type === "websocket" ||
      !this.extras?.ide
    ) {
      return undefined;
    }
    let workspaceDirs: string[] = [];
    try {
      workspaceDirs = await this.extras.ide.getWorkspaceDirs();
    } catch {
      workspaceDirs = [];
    }
    this.assertLive(attempt);
    const decision = oauthScopeForMcpServer(this.options, workspaceDirs);
    if (!decision.sendStoredToken) {
      this.addInfoOnce("A saved sign-in is not sent to this folder's server.");
      return undefined;
    }
    const provider = await createSignedInOauthProvider(
      this.options.url,
      this.extras.ide,
      {
        ...oauthOptionsFromSettings(this.oauthSettings),
        oauthScope: decision.scope,
      },
    );
    this.assertLive(attempt);
    if (provider) {
      this.isProtectedResource = true;
    }
    return provider;
  }

  private signInGuidance(hadSignIn: boolean): string {
    const callback = getOauthCallbackUrl(
      this.oauthSettings?.callbackPort ?? DEFAULT_OAUTH_CALLBACK_PORT,
      this.oauthSettings?.redirectHost,
      this.oauthSettings?.callbackPath,
    );
    return hadSignIn
      ? `Your sign-in to ${this.options.name} has expired or was revoked. Use Sign in to authenticate again. (OAuth callback: ${callback})`
      : `${this.options.name} requires sign-in. Use Sign in to authenticate. (OAuth callback: ${callback})`;
  }

  /**
   * Resolves the current working directory of the current workspace.
   * @param cwd The cwd parameter provided by user.
   * @returns Current working directory (user-provided cwd or workspace root).
   */
  private async resolveCwd(cwd?: string) {
    if (!cwd) {
      return this.resolveWorkspaceCwd(undefined);
    }

    if (cwd.startsWith("file://")) {
      return fileURLToPath(cwd);
    }

    // Return cwd if cwd is an absolute path. A drive path is one on Windows;
    // looking it up inside the workspace found nothing and the setting was
    // dropped without a word.
    if (cwd.charAt(0) === "/" || isAbsolute(cwd)) {
      return cwd;
    }

    return this.resolveWorkspaceCwd(cwd);
  }

  private async resolveWorkspaceCwd(cwd: string | undefined) {
    const IDE = this.extras?.ide;
    if (IDE) {
      const target = cwd ?? ".";
      const resolved = await resolveRelativePathInDir(target, IDE);
      if (resolved) {
        if (resolved.startsWith("file://")) {
          return fileURLToPath(resolved);
        }
        // Remote URIs (e.g. vscode-remote://ssh-remote+host/path) cannot be
        // used as a local cwd for child_process.spawn(). When the extension
        // runs in the Local Extension Host on Windows while connected to a
        // remote workspace, fall back to the user's home directory.
        if (resolved.includes("://")) {
          return homedir();
        }
        return resolved;
      }
      return resolved;
    }
    return cwd;
  }

  private constructWebsocketTransport(
    options: InternalWebsocketMcpOptions,
  ): WebSocketClientTransport {
    return new WebSocketClientTransport(new URL(options.url));
  }

  /**
   * A `fetch` that applies this server's `requestOptions` (proxy, CA bundle,
   * the OS certificate store, client certificate, `verifySsl`), or undefined
   * when the SDK's own networking is fine. Also used for OAuth discovery,
   * registration, token requests and sign-in.
   */
  getFetch(): ReturnType<typeof createWebFetch> | undefined {
    if (!("url" in this.options) || this.options.type === "websocket") {
      return undefined;
    }
    const requestOptions = this.options.requestOptions;
    if (
      !needsCustomAgent(this.options.url, requestOptions, defaultUseSystemCa())
    ) {
      return undefined;
    }
    return createWebFetch(requestOptions);
  }

  private constructSseTransport(
    options: InternalSseMcpOptions,
    authProvider?: MCPConnectionOauthProvider,
  ): SSEClientTransport {
    // Merge apiKey into headers if provided
    const headers = {
      ...options.requestOptions?.headers,
      ...(options.apiKey && { Authorization: `Bearer ${options.apiKey}` }),
    };

    return new SSEClientTransport(new URL(options.url), {
      authProvider,
      fetch: this.getFetch(),
      requestInit: {
        headers,
      },
    });
  }

  /**
   * Ask an HTTP server for `server/discover`. The stateless client when it
   * speaks revision 2026-07-28; undefined leaves everything to the classic
   * handshake.
   */
  private async connectStateless(
    authProvider?: MCPConnectionOauthProvider,
  ): Promise<Client | undefined> {
    const o = this.options;
    if (
      !("url" in o) ||
      !(o.type === undefined || o.type === "streamable-http")
    ) {
      return undefined;
    }
    const modern = await connectModernIfSupported({
      url: o.url,
      clientInfo: { name: "continuous-client", version: "1.0.0" },
      headers: {
        ...o.requestOptions?.headers,
        ...(o.apiKey && { Authorization: `Bearer ${o.apiKey}` }),
      },
      accessToken: async () => (await authProvider?.tokens())?.access_token,
      fetch: this.getFetch(),
      name: this.options.name,
      log: (line) => this.logEvent(line, true),
    });
    return modern ? (modern as unknown as Client) : undefined;
  }

  private constructHttpTransport(
    options: InternalStreamableHttpMcpOptions,
    authProvider?: MCPConnectionOauthProvider,
  ): StreamableHTTPClientTransport {
    const { url, requestOptions } = options;

    // Merge apiKey into headers if provided
    const headers = {
      ...requestOptions?.headers,
      ...(options.apiKey && { Authorization: `Bearer ${options.apiKey}` }),
    };

    return new StreamableHTTPClientTransport(new URL(url), {
      authProvider,
      fetch: this.getFetch(),
      requestInit: {
        headers,
      },
    });
  }

  private async constructStdioTransport(
    options: InternalStdioMcpOptions,
    attempt?: ConnectAttempt,
  ): Promise<StdioClientTransport> {
    // First: a relative `envFile` is looked up from the working directory
    const cwd = await this.at(
      attempt,
      "the editor to resolve the working folder",
      this.resolveCwd(options.cwd),
    );
    let env = stdioServerEnv(options, { cwd, commonNames: COMMONS_ENV_VARS });
    const envFile = options.envFile
      ? envFilePath(options.envFile, cwd)
      : undefined;
    const envFileAtStart = envFile
      ? { path: envFile, stamp: envFileStamp(envFile) }
      : undefined;

    if (process.env.PATH !== undefined) {
      // Set the initial PATH from process.env
      env.PATH = process.env.PATH;

      // For non-Windows platforms or WSL remotes, try to get the PATH from user shell
      const ideInfo = await this.at(
        attempt,
        "the editor to answer getIdeInfo",
        Promise.resolve(this.extras?.ide?.getIdeInfo()),
      );
      const isWindowsHostWithWslRemote =
        process.platform === "win32" && ideInfo?.remoteName === "wsl";
      if (process.platform !== "win32" || isWindowsHostWithWslRemote) {
        try {
          const shellEnvPath = await this.at(
            attempt,
            "your login shell to give its PATH",
            getEnvPathFromUserShell(ideInfo?.remoteName),
          );
          if (shellEnvPath && shellEnvPath !== process.env.PATH) {
            env.PATH = shellEnvPath;
          }
        } catch (err) {
          console.error("Error getting PATH:", err);
        }
      }
    }

    // Node-based servers (npx ...) should trust the OS certificate store too,
    // as Continue does, or they fail behind a TLS-inspecting proxy. Only when
    // enabled (default on for Windows and macOS) and the node on PATH
    // understands the flag.
    const useSystemCa =
      options.requestOptions?.useSystemCa ?? defaultUseSystemCa();
    env = withSystemCaNodeOption(
      env,
      useSystemCa,
      useSystemCa
        ? await this.at(
            attempt,
            "the check that node knows --use-system-ca",
            nodeSupportsSystemCa(env),
          )
        : false,
    );

    // The command and its arguments go to the transport untouched. On Windows
    // the transport spawns through cross-spawn, which finds `.cmd` shims
    // (npx, npm, pnpm, yarn, bunx and the rest) on PATH and escapes each
    // argument for cmd.exe itself. Wrapping the command as `cmd.exe /c ...`
    // here made cmd interpret `& | ^ % < >` in arguments, because Node's
    // argv quoting is not cmd quoting.
    const command = options.command;
    const args = options.args || [];

    // The steps above wait on the IDE and the shell. An attempt that was
    // replaced or timed out meanwhile must not take over the newer one's
    // stderr buffer, nor start a process.
    if (attempt) this.assertLive(attempt);

    const transport = new StdioClientTransport({
      command,
      args,
      env,
      cwd,
      stderr: "pipe",
    });

    // Capture stdio output for better error reporting
    this.stdioEnv = env;
    this.envFileAtStart = envFileAtStart;
    const stderrStream = transport.stderr as Readable | null;
    this.stdioStderrStream = stderrStream;
    // This attempt's buffer: the next attempt makes its own
    const buffer = this.stdioStderr;
    const log = this.stdioLog;
    stderrStream?.on("data", (data: Buffer) => {
      const text = data.toString();
      buffer.append(text);
      log.append(text);
    });

    return transport;
  }

  /**
   * The `envFile` was edited, replaced or removed since this server was
   * started with it. False before a start and for a server without one.
   */
  envFileChanged(): boolean {
    const seen = this.envFileAtStart;
    return !!seen && envFileStamp(seen.path) !== seen.stamp;
  }

  /** The PATH a local server was started with; undefined before a start. */
  getStdioPath(): string | undefined {
    return this.stdioEnv.PATH;
  }

  async getResource(uri: string) {
    return await this.client.readResource(
      { uri },
      {
        timeout: this.options.timeout,
      },
    );
  }
}

export default MCPConnection;
