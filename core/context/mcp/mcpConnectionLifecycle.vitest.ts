import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { LATEST_PROTOCOL_VERSION } from "@modelcontextprotocol/sdk/types.js";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { InternalMcpOptions, InternalStdioMcpOptions } from "../..";
import MCPConnection from "./MCPConnection";
import { createSignedInOauthProvider } from "./MCPOauth";
import { evaluatePins } from "./mcpToolPins";
import {
  MCPManagerSingleton,
  MCP_SHUTDOWN_CLOSE_MS,
} from "./MCPManagerSingleton";

// Real unless a test says otherwise
vi.mock("./mcpToolPins", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./mcpToolPins")>();
  return {
    ...actual,
    evaluatePins: vi.fn(actual.evaluatePins),
    adoptLegacyPin: vi.fn(actual.adoptLegacyPin),
    adoptFromHistory: vi.fn(actual.adoptFromHistory),
  };
});
vi.mock("./MCPOauth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./MCPOauth")>();
  return {
    ...actual,
    createSignedInOauthProvider: vi.fn(actual.createSignedInOauthProvider),
  };
});

vi.mock("../../util/shellPath", () => ({
  getEnvPathFromUserShell: vi.fn().mockResolvedValue(undefined),
}));

/*
  What happens to a connection around its edges: two attempts at once, an
  attempt that runs out of time, a server that goes away, shutdown. Offline:
  the SDK client is mocked, or the server is the repository's own mock
  (mockStdioMcpServer.mjs) started with this node.
*/

const MOCK = path.join(__dirname, "mockStdioMcpServer.mjs");

const options: InternalStdioMcpOptions = {
  name: "test-mcp",
  id: "test-id",
  type: "stdio",
  command: "test-cmd",
  args: [],
};

function mockServer(
  mode: string,
  extra: Partial<InternalStdioMcpOptions> = {},
): InternalStdioMcpOptions {
  return {
    name: "mock",
    id: "mock",
    type: "stdio",
    command: process.execPath,
    args: [MOCK],
    ...extra,
    env: { MOCK_MCP_MODE: mode, ...extra.env },
  };
}

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** Each call of `Client.connect` waits for its own gate, in call order. */
function gateConnects(count: number) {
  const gates = Array.from({ length: count }, () => deferred());
  let call = 0;
  const connect = vi
    .spyOn(Client.prototype, "connect")
    .mockImplementation(() => gates[call++].promise);
  return { gates, connect };
}

async function until(what: () => boolean, ms = 10_000) {
  const end = Date.now() + ms;
  while (!what()) {
    if (Date.now() > end) throw new Error("timed out waiting");
    await new Promise((r) => setTimeout(r, 20));
  }
}

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Let the attempt's own promise chain run to its end. */
const settle = () => new Promise((r) => setTimeout(r, 30));

beforeEach(() => {
  vi.restoreAllMocks();
});

describe("overlapping connection attempts", () => {
  it("a replaced attempt that then succeeds changes nothing and closes its transport", async () => {
    const { gates, connect } = gateConnects(2);
    vi.spyOn(Client.prototype, "getServerCapabilities").mockReturnValue({});
    const close = vi.spyOn(StdioClientTransport.prototype, "close");
    const conn = new MCPConnection(options);
    const signal = new AbortController().signal;

    const first = conn.connectClient(true, signal);
    await until(() => connect.mock.calls.length === 1);
    const firstTransport = connect.mock.calls[0][0];

    const second = conn.connectClient(true, signal);
    // The first call returns as soon as it is replaced
    await first;
    await until(() => connect.mock.calls.length === 2);
    const secondPromise = (conn as any).connectionPromise;
    expect(secondPromise).not.toBeNull();

    // The replaced attempt's server answers late
    gates[0].resolve();
    await settle();
    expect(conn.status).toBe("connecting");
    expect(conn.errors).toEqual([]);
    expect((conn as any).connectionPromise).toBe(secondPromise);
    expect(close.mock.contexts).toContain(firstTransport);

    gates[1].resolve();
    await second;
    expect(conn.status).toBe("connected");
    expect((conn as any).transport).toBe(connect.mock.calls[1][0]);
    expect((conn as any).connectionPromise).toBeNull();
  });

  it("a replaced attempt that then fails leaves no error and no error status", async () => {
    const { gates, connect } = gateConnects(2);
    vi.spyOn(Client.prototype, "getServerCapabilities").mockReturnValue({});
    const conn = new MCPConnection(options);
    const signal = new AbortController().signal;

    void conn.connectClient(true, signal);
    await until(() => connect.mock.calls.length === 1);
    const second = conn.connectClient(true, signal);
    await until(() => connect.mock.calls.length === 2);
    gates[1].resolve();
    await second;
    expect(conn.status).toBe("connected");

    gates[0].reject(new Error("spawn test-cmd ENOENT"));
    await settle();
    expect(conn.status).toBe("connected");
    expect(conn.errors).toEqual([]);
    expect(conn.infos).toEqual([]);
  });

  it("an attempt disconnected while it waits does not come back as connected", async () => {
    const { gates, connect } = gateConnects(1);
    vi.spyOn(Client.prototype, "getServerCapabilities").mockReturnValue({});
    const conn = new MCPConnection(options);

    const attempt = conn.connectClient(true, new AbortController().signal);
    await until(() => connect.mock.calls.length === 1);
    await conn.disconnect(true);
    await attempt;
    gates[0].resolve();
    await settle();

    expect(conn.status).toBe("disabled");
    expect(conn.errors).toEqual([]);
  });
});

describe("a connection attempt that runs out of time", () => {
  it("closes the transport it opened and stays failed when the server answers late", async () => {
    const { gates, connect } = gateConnects(1);
    vi.spyOn(Client.prototype, "getServerCapabilities").mockReturnValue({
      tools: {},
    });
    const listTools = vi
      .spyOn(Client.prototype, "listTools")
      .mockResolvedValue({ tools: [] });
    const close = vi.spyOn(StdioClientTransport.prototype, "close");
    const conn = new MCPConnection({ ...options, timeout: 50 });

    await conn.connectClient(false, new AbortController().signal);
    expect(conn.status).toBe("error");
    expect(conn.errors).toHaveLength(1);
    expect(conn.errors[0]).toContain("Connection timed out");
    expect(close.mock.contexts).toContain(connect.mock.calls[0][0]);

    gates[0].resolve();
    await settle();
    expect(conn.status).toBe("error");
    expect(conn.errors).toHaveLength(1);
    expect(listTools).not.toHaveBeenCalled();
  });

  it("stops the process of a local server that never answered", async () => {
    const conn = new MCPConnection(mockServer("hang", { timeout: 1500 }));
    const start = vi.spyOn(StdioClientTransport.prototype, "start");

    const attempt = conn.connectClient(false, new AbortController().signal);
    await until(() => !!(start.mock.contexts[0] as StdioClientTransport)?.pid);
    const transport = start.mock.contexts[0] as StdioClientTransport;
    const pid = transport.pid!;
    expect(isRunning(pid)).toBe(true);

    await attempt;
    expect(conn.status).toBe("error");
    expect(conn.errors[0]).toContain("Connection timed out");
    await until(() => !isRunning(pid), 15_000);
    // Nothing is left for the next attempt to wait on
    await until(() => (conn as any).closing.size === 0, 15_000);
    expect(transport.pid).toBeNull();
  }, 40_000);
});

describe("a server that stops after it connected", () => {
  it("reports a local server that exited, with what it last wrote, and tells the listener", async () => {
    const conn = new MCPConnection(mockServer("chatty", { timeout: 20_000 }));
    const changed = vi.fn();
    await conn.connectClient(false, new AbortController().signal);
    expect(conn.status).toBe("connected");
    conn.onToolsChanged = changed;

    process.kill((conn as any).transport.pid);
    // "Reconnecting" at once: core starts it again by itself (autoReconnect)
    await until(() => conn.errors.length > 0);

    expect(conn.errors).toHaveLength(1);
    expect(conn.errors[0]).toContain("The server stopped.");
    expect(conn.errors[0]).toContain("log line 1999");
    expect(conn.errors[0].length).toBeLessThan(2000);
    expect(changed).toHaveBeenCalledTimes(1);
    // Not yet started again, and says which try it waits for
    await settle();
    expect(conn.status).toBe("reconnecting");
    expect(conn.shownState().health.reconnect).toMatchObject({
      attempt: 1,
      of: 3,
    });
    await conn.dispose();
  }, 40_000);

  it("masks the server's own environment values in what it last wrote", async () => {
    const secret = "plain-looking-secret-value-78";
    const conn = new MCPConnection(
      mockServer("chatty", {
        timeout: 20_000,
        env: { MOCK_MCP_SECRET: secret },
      }),
    );
    await conn.connectClient(false, new AbortController().signal);
    expect(conn.status).toBe("connected");

    process.kill((conn as any).transport.pid);
    await until(() => conn.errors.length > 0);

    expect(conn.errors[0]).toContain("log line 1999");
    expect(conn.errors[0]).not.toContain(secret);
    await conn.dispose();
  }, 40_000);

  it("says nothing when the connection was closed on purpose or replaced", async () => {
    vi.spyOn(Client.prototype, "connect").mockResolvedValue(undefined);
    vi.spyOn(Client.prototype, "getServerCapabilities").mockReturnValue({});
    const conn = new MCPConnection(options);
    const changed = vi.fn();
    conn.onToolsChanged = changed;
    const signal = new AbortController().signal;

    await conn.connectClient(true, signal);
    const firstOnClose = conn.client.onclose!;
    await conn.connectClient(true, signal);
    firstOnClose();
    expect(conn.status).toBe("connected");

    const secondOnClose = conn.client.onclose!;
    await conn.disconnect();
    secondOnClose();
    expect(conn.status).toBe("not-connected");
    expect(conn.errors).toEqual([]);
    expect(changed).not.toHaveBeenCalled();
  });

  it("ignores a late close of an older attempt's transport", async () => {
    // As the SDK does: the transport's close runs the client's `onclose`
    const connect = vi
      .spyOn(Client.prototype, "connect")
      .mockImplementation(async function (this: Client, transport: any) {
        transport.onclose = () => this.onclose?.();
      });
    vi.spyOn(Client.prototype, "getServerCapabilities").mockReturnValue({});
    const conn = new MCPConnection(options);
    const changed = vi.fn();
    conn.onToolsChanged = changed;
    const signal = new AbortController().signal;

    await conn.connectClient(true, signal);
    const firstTransport = connect.mock.calls[0][0] as any;
    await conn.connectClient(true, signal);
    const secondTransport = connect.mock.calls[1][0] as any;
    expect(conn.status).toBe("connected");

    // The first transport finishes closing after the second connected
    firstTransport.onclose();
    expect(conn.status).toBe("connected");
    expect(conn.errors).toEqual([]);
    expect(changed).not.toHaveBeenCalled();

    // The second one closing is still news
    secondTransport.onclose();
    expect(conn.status).toBe("reconnecting");
    expect(conn.errors.at(-1)).toContain("The server stopped.");
  });

  it("fails the attempt when the server goes away while its lists load", async () => {
    vi.spyOn(Client.prototype, "connect").mockResolvedValue(undefined);
    vi.spyOn(Client.prototype, "getServerCapabilities").mockReturnValue({
      tools: {},
    });
    const conn = new MCPConnection(options);
    vi.spyOn(Client.prototype, "listTools").mockImplementation(async () => {
      conn.client.onclose!();
      throw new Error("Connection closed");
    });

    await conn.connectClient(false, new AbortController().signal);
    expect(conn.status).toBe("error");
    expect(conn.errors.at(-1)).toContain("The server stopped.");
  });
});

describe("MCPManagerSingleton shutdown", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  function managerWith(close: () => Promise<void>) {
    (MCPManagerSingleton as any).instance = undefined;
    const manager = MCPManagerSingleton.getInstance();
    const conn = manager.createConnection("a", options);
    conn.client = { close } as any;
    return { manager, conn };
  }

  it("waits for the connection to close", async () => {
    const closed = deferred();
    const { manager, conn } = managerWith(() => closed.promise);
    let done = false;
    const shutdown = manager.shutdown().then(() => (done = true));
    await settle();
    expect(done).toBe(false);
    expect(conn.abortController.signal.aborted).toBe(true);
    closed.resolve();
    await shutdown;
    expect(manager.connections.size).toBe(0);
  });

  it("stops waiting for a connection that never closes", async () => {
    vi.useFakeTimers();
    const { manager } = managerWith(() => new Promise<void>(() => {}));
    let done = false;
    void manager.shutdown().then(() => (done = true));
    await vi.advanceTimersByTimeAsync(MCP_SHUTDOWN_CLOSE_MS - 1);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(done).toBe(true);
  });

  it("is not stopped by a close that fails", async () => {
    const { manager } = managerWith(() => Promise.reject(new Error("no")));
    await expect(manager.shutdown()).resolves.toBeUndefined();
    expect(manager.connections.size).toBe(0);
  });
});

describe("an envFile edited after the server started", () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-envfile-"));
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("replaces the connection on the next config load, and only then", async () => {
    const envFile = path.join(dir, "server.env");
    fs.writeFileSync(envFile, "TOKEN=one\n");
    const server = { ...options, envFile, cwd: dir };

    (MCPManagerSingleton as any).instance = undefined;
    const manager = MCPManagerSingleton.getInstance();
    vi.spyOn(manager, "refreshConnections").mockResolvedValue(undefined);
    manager.setConnections([server], false);
    const conn = manager.getConnection(server.id)!;
    expect(conn.envFileChanged()).toBe(false);

    // What a start does: read the file and remember its state
    await (conn as any).constructStdioTransport(conn.options);
    expect(conn.envFileChanged()).toBe(false);
    manager.setConnections([{ ...server }], false);
    expect(manager.getConnection(server.id)).toBe(conn);

    fs.writeFileSync(envFile, "TOKEN=two-and-longer\n");
    expect(conn.envFileChanged()).toBe(true);
    manager.setConnections([{ ...server }], false);
    expect(manager.getConnection(server.id)).not.toBe(conn);
    expect(conn.abortController.signal.aborted).toBe(true);
  });

  it("counts a removed file as a change", async () => {
    const envFile = path.join(dir, "server.env");
    fs.writeFileSync(envFile, "TOKEN=one\n");
    const conn = new MCPConnection({ ...options, envFile, cwd: dir });
    await (conn as any).constructStdioTransport(conn.options);
    fs.rmSync(envFile);
    expect(conn.envFileChanged()).toBe(true);
  });
});

/*
  A URL server with transports that behave as the SDK's HTTP and SSE ones do:
  `close()` runs `onclose` every time it is called. The real SDK client talks
  to them.
*/

class FakeTransport implements Transport {
  onclose?: () => void;
  onerror?: (error: Error) => void;
  onmessage?: (message: any) => void;
  closes = 0;
  constructor(
    private o: {
      startGate?: Promise<void>;
      startError?: Error;
      closeGate?: Promise<void>;
      capabilities?: Record<string, unknown>;
    } = {},
  ) {}
  async start() {
    await this.o.startGate;
    if (this.o.startError) throw this.o.startError;
  }
  async send(message: any) {
    if (message.id === undefined) return;
    const result =
      message.method === "initialize"
        ? {
            protocolVersion: LATEST_PROTOCOL_VERSION,
            capabilities: this.o.capabilities ?? {},
            serverInfo: { name: "fake", version: "1" },
          }
        : message.method === "tools/list"
          ? { tools: [] }
          : {};
    queueMicrotask(() =>
      this.onmessage?.({ jsonrpc: "2.0", id: message.id, result }),
    );
  }
  async close() {
    this.closes++;
    this.onclose?.();
    await this.o.closeGate;
  }
}

const urlOptions = {
  name: "u",
  id: "u",
  type: "streamable-http",
  url: "http://127.0.0.1:9/mcp",
} as InternalMcpOptions;

function urlConnection(
  http: FakeTransport[],
  opts: InternalMcpOptions = urlOptions,
  sse: FakeTransport[] = [],
  extras?: ConstructorParameters<typeof MCPConnection>[1],
) {
  const conn = new MCPConnection(opts, extras);
  vi.spyOn(conn as any, "connectStateless").mockResolvedValue(undefined);
  vi.spyOn(conn as any, "constructHttpTransport").mockImplementation(() =>
    http.shift(),
  );
  vi.spyOn(conn as any, "constructSseTransport").mockImplementation(() =>
    sse.shift(),
  );
  return conn;
}

const withTools = () => new FakeTransport({ capabilities: { tools: {} } });
const noPins = () => ({ flagged: new Map(), pending: new Map() }) as never;

async function stubPinStore() {
  const { adoptLegacyPin, adoptFromHistory } = await import("./mcpToolPins");
  vi.mocked(adoptLegacyPin).mockResolvedValue(undefined as never);
  vi.mocked(adoptFromHistory).mockResolvedValue(false);
}

describe("a replaced attempt and the transport of an older one", () => {
  it("closes the older HTTP transport once, so the newer one stays attached", async () => {
    const gate = deferred();
    const t1 = withTools();
    const t2 = withTools();
    const conn = urlConnection([t1, t2]);
    let pins = 0;
    vi.spyOn(conn, "refreshPins").mockImplementation(() =>
      ++pins === 1 ? gate.promise : Promise.resolve(),
    );
    const signal = new AbortController().signal;

    const first = conn.connectClient(true, signal);
    await until(() => pins === 1);
    await conn.connectClient(true, signal);
    await first;
    expect(conn.status).toBe("connected");
    expect(t1.closes).toBe(1);

    // The first attempt wakes up, finds itself replaced and cleans up
    gate.resolve();
    await settle();

    expect(t1.closes).toBe(1);
    expect(t2.closes).toBe(0);
    expect(conn.status).toBe("connected");
    expect(conn.errors).toEqual([]);
    expect(conn.client.transport).toBe(t2);
    await expect(conn.client.listTools()).resolves.toEqual({ tools: [] });
  });
});

describe("work a replaced attempt still has after an await", () => {
  const stale = new Map([
    ["stale", { kind: "changed" as const, summary: "from the old attempt" }],
  ]);

  async function replacedWhilePinsEvaluate() {
    const gate = deferred<any>();
    const conn = urlConnection([withTools(), withTools()]);
    await stubPinStore();
    vi.mocked(evaluatePins)
      .mockImplementationOnce(() => gate.promise)
      .mockImplementation(async () => noPins());
    const signal = new AbortController().signal;
    const first = conn.connectClient(true, signal);
    await until(() => vi.mocked(evaluatePins).mock.calls.length === 1);
    await conn.connectClient(true, signal);
    await first;
    expect(conn.status).toBe("connected");
    return { gate, conn };
  }

  it("refreshPins writes no flags when the attempt that asked was replaced", async () => {
    const { gate, conn } = await replacedWhilePinsEvaluate();
    gate.resolve({ flagged: stale, pending: stale });
    await settle();
    expect(conn.changedTools.size).toBe(0);
    expect(conn.pendingTools.size).toBe(0);
  });

  it("refreshPins adds no error when the attempt that asked was replaced", async () => {
    const { gate, conn } = await replacedWhilePinsEvaluate();
    gate.reject(new Error("disk gone"));
    await settle();
    expect(conn.errors).toEqual([]);
  });

  function toolsChanged(conn: MCPConnection): Promise<void> {
    const handler = (conn.client as any)._notificationHandlers.get(
      "notifications/tools/list_changed",
    );
    return handler({ method: "notifications/tools/list_changed" });
  }
  const lateTool = {
    tools: [{ name: "late", inputSchema: { type: "object" } }],
  };

  it("tools/list_changed writes nothing when a reconnect replaced it", async () => {
    const gate = deferred<any>();
    const conn = urlConnection([new FakeTransport(), new FakeTransport()]);
    const signal = new AbortController().signal;
    await conn.connectClient(true, signal);
    const changed = vi.fn();
    conn.onToolsChanged = changed;
    const refresh = vi.spyOn(conn, "refreshPins");
    vi.spyOn(conn.client, "listTools").mockImplementationOnce(
      () => gate.promise,
    );

    const reload = toolsChanged(conn);
    await conn.connectClient(true, signal);
    expect(conn.status).toBe("connected");
    gate.resolve(lateTool);
    await reload;

    expect(conn.tools).toEqual([]);
    expect(refresh).not.toHaveBeenCalled();
    expect(changed).not.toHaveBeenCalled();
  });

  it("tools/list_changed adds no error when a reconnect replaced it", async () => {
    const gate = deferred<any>();
    const conn = urlConnection([new FakeTransport(), new FakeTransport()]);
    const signal = new AbortController().signal;
    await conn.connectClient(true, signal);
    vi.spyOn(conn.client, "listTools").mockImplementationOnce(
      () => gate.promise,
    );

    const reload = toolsChanged(conn);
    await conn.connectClient(true, signal);
    gate.reject(new Error("Connection closed"));
    await reload;

    expect(conn.errors).toEqual([]);
  });

  it("tools/list_changed does nothing once the server stopped", async () => {
    const gate = deferred<any>();
    const conn = urlConnection([new FakeTransport()]);
    await conn.connectClient(true, new AbortController().signal);
    const refresh = vi.spyOn(conn, "refreshPins");
    vi.spyOn(conn.client, "listTools").mockImplementationOnce(
      () => gate.promise,
    );

    const reload = toolsChanged(conn);
    conn.status = "error";
    gate.resolve(lateTool);
    await reload;

    expect(conn.tools).toEqual([]);
    expect(refresh).not.toHaveBeenCalled();
  });

  it("a 401 that reaches a replaced attempt late does not mark the newer one as signed out", async () => {
    const gate1 = deferred();
    const gate2 = deferred();
    const unauthorized = Object.assign(new Error("Unauthorized"), {
      code: 401,
    });
    const h1 = new FakeTransport({
      startGate: gate1.promise,
      startError: unauthorized,
    });
    const h2 = new FakeTransport({
      startGate: gate2.promise,
      startError: new Error("boom"),
    });
    const s2 = new FakeTransport({ startError: new Error("boom") });
    const conn = urlConnection(
      [h1, h2],
      { ...urlOptions, type: undefined } as any,
      [s2],
    );
    const made = () => (conn as any).constructHttpTransport.mock.calls.length;
    const signal = new AbortController().signal;

    const first = conn.connectClient(true, signal);
    await until(() => made() === 1);
    const second = conn.connectClient(true, signal);
    await until(() => made() === 2);
    await first;

    // The old attempt's 401 arrives while the new one is still waiting
    gate1.resolve();
    await settle();
    gate2.resolve();
    await second;

    expect(conn.status).toBe("error");
    expect(conn.isProtectedResource).toBe(false);
    expect(conn.infos).toEqual([]);
  });
});

describe("a connection attempt that fails before the transport opens", () => {
  const ide = (dirs: () => Promise<string[]>) =>
    ({ getWorkspaceDirs: dirs }) as any;

  it("ends in the error status, with one message, when the sign-in lookup throws", async () => {
    vi.mocked(createSignedInOauthProvider).mockRejectedValueOnce(
      new Error("keychain locked"),
    );
    const conn = urlConnection([], urlOptions, [], {
      ide: ide(async () => ["file:///ws"]),
    });

    await expect(
      conn.connectClient(true, new AbortController().signal),
    ).resolves.toBeUndefined();

    expect(conn.status).toBe("error");
    expect(conn.errors).toHaveLength(1);
    expect(conn.errors[0]).toContain("keychain locked");
    expect((conn as any).connectionPromise).toBeNull();
  });

  it("times out a step that never answers", async () => {
    const conn = urlConnection([], { ...urlOptions, timeout: 100 } as any, [], {
      ide: ide(() => new Promise<string[]>(() => {})),
    });

    await conn.connectClient(true, new AbortController().signal);

    expect(conn.status).toBe("error");
    expect(conn.errors).toHaveLength(1);
    expect(conn.errors[0]).toContain("Connection timed out");
  });
});

describe("disconnect", () => {
  async function connected(conn: MCPConnection) {
    await conn.connectClient(true, new AbortController().signal);
    expect(conn.status).toBe("connected");
  }

  it("does not overwrite the status of a connect that began while it closed", async () => {
    const closeGate = deferred();
    const t1 = new FakeTransport({ closeGate: closeGate.promise });
    const t2 = new FakeTransport();
    const conn = urlConnection([t1, t2]);
    await connected(conn);

    const disconnect = conn.disconnect();
    await until(() => t1.closes === 1);
    await conn.connectClient(true, new AbortController().signal);
    expect(conn.status).toBe("connected");

    closeGate.resolve();
    await disconnect;
    expect(conn.status).toBe("connected");
    expect(conn.client.transport).toBe(t2);
  });

  it("keeps a disabled server disabled when a connect starts during the close", async () => {
    const closeGate = deferred();
    const t1 = new FakeTransport({ closeGate: closeGate.promise });
    const conn = urlConnection([t1, new FakeTransport()]);
    await connected(conn);
    const construct = (conn as any).constructHttpTransport;
    construct.mockClear();

    const disconnect = conn.disconnect(true);
    await until(() => t1.closes === 1);
    await conn.connectClient(true, new AbortController().signal);
    closeGate.resolve();
    await disconnect;
    await settle();

    expect(conn.status).toBe("disabled");
    expect(construct).not.toHaveBeenCalled();
  });

  it("closes the transport even when the client fails to close", async () => {
    const t1 = new FakeTransport();
    const conn = urlConnection([t1]);
    await connected(conn);
    vi.spyOn(conn.client, "close").mockRejectedValue(new Error("no"));

    await expect(conn.disconnect()).rejects.toThrow("no");

    expect(t1.closes).toBe(1);
    expect(conn.status).toBe("not-connected");
  });
});

describe("shutdown reaches the transport", () => {
  it("waits for a transport that closes late", async () => {
    (MCPManagerSingleton as any).instance = undefined;
    const manager = MCPManagerSingleton.getInstance();
    const conn = manager.createConnection("a", options);
    conn.client = { close: async () => {} } as any;
    const closeGate = deferred();
    const transport = new FakeTransport({ closeGate: closeGate.promise });
    (conn as any).transport = transport;

    let done = false;
    const shutdown = manager.shutdown().then(() => (done = true));
    await settle();
    expect(transport.closes).toBe(1);
    expect(done).toBe(false);

    closeGate.resolve();
    await shutdown;
    expect(done).toBe(true);
  });

  it("closes what a running attempt opened", async () => {
    const t1 = new FakeTransport({ startGate: new Promise(() => {}) });
    const conn = urlConnection([t1]);
    void conn.connectClient(true, new AbortController().signal);
    await until(() => (conn as any).currentAttempt?.opened.length === 1);

    await conn.dispose();

    expect(t1.closes).toBe(1);
  });
});
