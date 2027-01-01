import { LATEST_PROTOCOL_VERSION } from "@modelcontextprotocol/sdk/types.js";
import * as fs from "fs";
import * as path from "path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { InternalMcpOptions, MCPServerStatus } from "../..";
import MCPConnection from "./MCPConnection";
import { MCPManagerSingleton } from "./MCPManagerSingleton";
import { mcpCallReady } from "./mcpCallReady";
import { McpHealthRecorder, countMcpCall } from "./mcpHealth";
import { MCP_RECONNECT_GRACE_MS } from "./mcpReconnect";
import { mcpStateSentence } from "./mcpStateWords";
import {
  mcpShownStatesForWebview,
  mcpStatusForWebview,
} from "./mcpStatusForWebview";

// No pin file is read or written here: every tool is approved
vi.mock("./mcpToolPins", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./mcpToolPins")>();
  return {
    ...actual,
    adoptLegacyPin: vi.fn(async () => undefined),
    adoptFromHistory: vi.fn(async () => false),
    approveTrustedPending: vi.fn(async () => []),
    evaluatePins: vi.fn(async () => ({
      flagged: new Map(),
      pending: new Map(),
    })),
  };
});
vi.mock("./mcpApprovalHold", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./mcpApprovalHold")>();
  return {
    ...actual,
    calledTools: vi.fn(async () => new Set()),
    trustedServersFromPolicyFile: vi.fn(() => []),
  };
});

/*
  The state the server list shows (reconnecting, stopped) against the state
  the config builds the tool list from, which must not move during the grace,
  and the counts kept beside both. Offline: the transport is a fake that
  answers the handshake and tools/list.
*/

const TOOLS = [
  {
    name: "decompile",
    description: "Decompile a function",
    inputSchema: { type: "object", properties: { at: { type: "string" } } },
  },
  { name: "list", inputSchema: { type: "object" } },
];

class FakeTransport {
  onclose?: () => void;
  onerror?: (e: Error) => void;
  onmessage?: (message: any) => void;
  constructor(private startGate?: Promise<void>) {}
  async start() {
    await this.startGate;
  }
  async send(message: any) {
    if (message.id === undefined) return;
    const result =
      message.method === "initialize"
        ? {
            protocolVersion: LATEST_PROTOCOL_VERSION,
            capabilities: { tools: {} },
            serverInfo: { name: "fake", version: "1" },
          }
        : message.method === "tools/list"
          ? { tools: structuredClone(TOOLS) }
          : {};
    queueMicrotask(() =>
      this.onmessage?.({ jsonrpc: "2.0", id: message.id, result }),
    );
  }
  async close() {
    this.onclose?.();
  }
  /** The server went away: the socket closed under the client */
  drop() {
    this.onclose?.();
  }
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => (resolve = r));
  return { promise, resolve };
}

const options = (name: string, extra: object = {}) =>
  ({
    name,
    id: name,
    type: "streamable-http",
    url: `http://127.0.0.1:9/${name}`,
    ...extra,
  }) as InternalMcpOptions;

/** A manager's connection whose transports are the given fakes, in order */
function serverWith(
  manager: MCPManagerSingleton,
  name: string,
  transports: FakeTransport[],
  extra: object = {},
) {
  const conn = manager.createConnection(name, options(name, extra));
  vi.spyOn(conn as any, "connectStateless").mockResolvedValue(undefined);
  vi.spyOn(conn as any, "constructHttpTransport").mockImplementation(() =>
    transports.shift(),
  );
  return conn;
}

/** What the config builds the tool list and the model's request from */
function offered(manager: MCPManagerSingleton) {
  return JSON.stringify(
    manager.getStatuses().map(({ client, held, ...rest }) => rest),
  );
}

async function until(what: () => boolean, ms = 10_000) {
  const end = Date.now() + ms;
  while (!what()) {
    if (Date.now() > end) throw new Error("timed out waiting");
    await new Promise((r) => setTimeout(r, 10));
  }
}

const signal = () => new AbortController().signal;

let manager: MCPManagerSingleton;
let reloads: ReturnType<typeof vi.fn<() => void>>;
let shown: ReturnType<typeof vi.fn<() => void>>;

beforeEach(() => {
  manager = MCPManagerSingleton.getInstance();
  manager.connections.clear();
  (manager as unknown as { lastNotified?: string }).lastNotified = undefined;
  reloads = vi.fn<() => void>();
  shown = vi.fn<() => void>();
  manager.onConnectionsRefreshed = reloads;
  manager.onStatesChanged = shown;
});
afterEach(() => {
  manager.connections.clear();
  manager.onConnectionsRefreshed = undefined;
  manager.onStatesChanged = undefined;
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("a reconnect is its own state", () => {
  it("a first connect reads connecting, a connect after it was connected reads reconnecting", async () => {
    const gates = [deferred(), deferred()];
    const conn = serverWith(manager, "ghidra", [
      new FakeTransport(gates[0].promise),
      new FakeTransport(gates[1].promise),
    ]);

    const first = conn.connectClient(true, signal());
    expect(conn.status).toBe("connecting");
    gates[0].resolve();
    await first;
    expect(conn.status).toBe("connected");

    const second = conn.connectClient(true, signal());
    expect(conn.status).toBe("reconnecting");
    expect(manager.shownStates()[0].status).toBe("reconnecting");
    gates[1].resolve();
    await second;
    expect(conn.status).toBe("connected");
    expect(conn.health.snapshot()).toMatchObject({
      connects: 2,
      disconnects: 1,
      drops: 0,
    });
  });

  it("while it reconnects the model's tool list is byte for byte what it was, and nothing reloads", async () => {
    const gate = deferred();
    const conn = serverWith(manager, "ghidra", [
      new FakeTransport(),
      new FakeTransport(gate.promise),
    ]);
    await manager.refreshConnection("ghidra");
    expect(reloads).toHaveBeenCalledTimes(1);
    const before = offered(manager);
    expect(JSON.parse(before)[0].tools).toEqual(TOOLS);
    shown.mockClear();

    const reconnect = conn.connectClient(true, signal());
    // The server list is told, at once, and reads the state as it is
    expect(shown).toHaveBeenCalledTimes(1);
    const now = manager.shownStates()[0];
    expect(now.status).toBe("reconnecting");
    expect(now.health.since).toBeTypeOf("number");
    expect(now.health.toolsHeldUntil).toBe(
      now.health.lastDisconnectedAt! + MCP_RECONNECT_GRACE_MS,
    );
    // What the config reads did not move, and it was not asked to reload
    manager.notifyIfChanged();
    expect(offered(manager)).toBe(before);
    expect(reloads).toHaveBeenCalledTimes(1);

    gate.resolve();
    await reconnect;
    manager.notifyIfChanged();
    expect(offered(manager)).toBe(before);
    expect(reloads).toHaveBeenCalledTimes(1);
    expect(manager.shownStates()[0].status).toBe("connected");
    expect(manager.shownStates()[0].health.toolsHeldUntil).toBeUndefined();
  });

  it("a server that goes away reads stopped at once, with its error and when; its tools stay for the grace and then leave in one reload", async () => {
    const transport = new FakeTransport();
    // The automatic restart never gets an answer (its start is held)
    const restart = new FakeTransport(new Promise<void>(() => {}));
    const conn = serverWith(manager, "ghidra", [transport, restart]);
    await manager.refreshConnection("ghidra");
    const before = offered(manager);
    shown.mockClear();
    vi.useFakeTimers();

    transport.drop();
    // Stopped, and core is already starting it again: one state, not two
    expect(conn.status).toBe("reconnecting");
    expect(shown).toHaveBeenCalledTimes(2);
    const now = manager.shownStates()[0];
    expect(now.status).toBe("reconnecting");
    expect(now.health.reconnect).toMatchObject({ attempt: 1, of: 3 });
    expect(now.errors.at(-1)).toContain("The server stopped.");
    expect(now.health).toMatchObject({
      drops: 1,
      disconnects: 1,
      lastError: "MCP server ghidra: The server stopped.",
    });
    expect(now.health.lastErrorAt).toBe(now.health.lastDisconnectedAt);
    expect(now.health.toolsHeldUntil).toBeGreaterThan(Date.now());
    expect(offered(manager)).toBe(before);
    expect(reloads).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(MCP_RECONNECT_GRACE_MS + 100);
    expect(reloads).toHaveBeenCalledTimes(2);
    // Past the grace the config reads the state as it is: not connected,
    // so none of its tools are offered
    // (the restart got no answer and timed out, so it did not start)
    expect(manager.getStatuses()[0].status).toBe("error");
    expect(manager.getStatuses()[0].held).toBeUndefined();
    expect(manager.shownStates()[0].health.toolsHeldUntil).toBeUndefined();
  });

  it("the config's statuses carry no counts, so a count that moves reloads nothing", async () => {
    const conn = serverWith(manager, "ghidra", [new FakeTransport()]);
    await manager.refreshConnection("ghidra");
    const before = offered(manager);
    expect(before).not.toContain("health");

    conn.health.call("ok", 120);
    conn.health.call("timed-out", 9000);
    conn.health.toolListChanged(false);
    expect(manager.notifyIfChanged()).toBe(false);
    expect(offered(manager)).toBe(before);
    expect(reloads).toHaveBeenCalledTimes(1);
  });

  it("a call made while it reconnects waits and is counted; one that gives up is counted as not sent and names the state", async () => {
    const gate = deferred();
    const conn = serverWith(manager, "ghidra", [
      new FakeTransport(),
      new FakeTransport(gate.promise),
    ]);
    await manager.refreshConnection("ghidra");
    const reconnect = conn.connectClient(true, signal());

    await expect(mcpCallReady(conn, "decompile", 300)).rejects.toThrow(
      'the MCP server "ghidra" is still reconnecting after 0 s',
    );
    expect(conn.health.snapshot()).toMatchObject({
      callsWaited: 1,
      callsNotSent: 1,
      calls: 0,
    });

    const ready = mcpCallReady(conn, "decompile", 5_000);
    gate.resolve();
    await reconnect;
    await ready;
    expect(conn.health.snapshot()).toMatchObject({
      callsWaited: 2,
      callsNotSent: 1,
    });
  });
});

describe("tools/list_changed is counted, with whether it reloaded", () => {
  function toolsChanged(conn: MCPConnection): Promise<void> {
    const handler = (conn.client as any)._notificationHandlers.get(
      "notifications/tools/list_changed",
    );
    return handler({ method: "notifications/tools/list_changed" });
  }

  it("an identical list counts as received and not as a reload; a different one as both", async () => {
    const conn = serverWith(manager, "ghidra", [new FakeTransport()]);
    await manager.refreshConnection("ghidra");
    expect(conn.health.snapshot().lastToolListChangeAt).toBeUndefined();

    await toolsChanged(conn);
    expect(conn.health.snapshot()).toMatchObject({
      toolListChanges: 1,
      toolListReloads: 0,
    });
    expect(reloads).toHaveBeenCalledTimes(1);

    vi.spyOn(conn.client, "listTools").mockResolvedValueOnce({
      tools: [...TOOLS, { name: "rename", inputSchema: { type: "object" } }],
    } as never);
    await toolsChanged(conn);
    expect(conn.health.snapshot()).toMatchObject({
      toolListChanges: 2,
      toolListReloads: 1,
    });
    expect(conn.health.snapshot().lastToolListChangeAt).toBeTypeOf("number");
    expect(reloads).toHaveBeenCalledTimes(2);
  });
});

describe("the counts", () => {
  it("a server that was never called or connected has no times and no lengths, not zeros", () => {
    const health = new McpHealthRecorder().snapshot();
    expect(health).toEqual({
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
    });
    for (const absent of [
      "since",
      "lastCallMs",
      "lastConnectMs",
      "lastConnectedAt",
      "lastDisconnectedAt",
      "lastError",
      "lastErrorAt",
      "toolsHeldUntil",
    ]) {
      expect(health).not.toHaveProperty(absent);
    }
  });

  it("counts a call that ran, one whose answer is the tool's error, one that threw and one that timed out, with their times", async () => {
    const health = new McpHealthRecorder();
    let clock = 1_000;
    const now = () => clock;
    const took =
      <T>(ms: number, answer: () => T) =>
      async () => {
        clock += ms;
        return answer();
      };
    const isError = (r: { isError?: boolean }) => r.isError === true;

    await countMcpCall(
      health,
      took(120, () => ({})),
      isError,
      now,
    );
    await countMcpCall(
      health,
      took(80, () => ({ isError: true })),
      isError,
      now,
    );
    await expect(
      countMcpCall(
        health,
        took(40, () => {
          throw new Error("Connection closed");
        }),
        isError,
        now,
      ),
    ).rejects.toThrow("Connection closed");
    await expect(
      countMcpCall(
        health,
        took(5_000, () => {
          throw Object.assign(new Error("Request timed out"), { code: -32001 });
        }),
        isError,
        now,
      ),
    ).rejects.toThrow("Request timed out");

    expect(health.snapshot()).toMatchObject({
      calls: 4,
      callsFailed: 3,
      callsTimedOut: 1,
      totalCallMs: 5_240,
      lastCallMs: 5_000,
    });
  });

  it("keep no argument and no result: the snapshot is numbers, tool names and the last connection error only", async () => {
    const health = new McpHealthRecorder();
    const secretArgument = "argument-value-7f3a";
    const secretResult = "result-text-91bc";
    await countMcpCall(
      health,
      async () => ({ content: [{ type: "text", text: secretResult }] }),
      () => false,
    );
    await expect(
      countMcpCall(health, async () => {
        // A server's error can echo what it was sent
        throw new Error(`Invalid arguments: ${secretArgument}`);
      }),
    ).rejects.toThrow();
    health.error("Failed to connect");

    const kept = health.snapshot();
    const text = JSON.stringify(kept);
    expect(text).not.toContain(secretArgument);
    expect(text).not.toContain(secretResult);
    for (const [key, value] of Object.entries(kept)) {
      expect(typeof value, key).toBe(key === "lastError" ? "string" : "number");
    }
  });

  it("are not written to disk: the module that keeps them can reach no file", () => {
    const source = fs.readFileSync(
      path.join(__dirname, "mcpHealth.ts"),
      "utf8",
    );
    // Types only: nothing it imports runs, so it has no file system, no
    // logger and no network to write with
    expect(source.match(/^import (?!type )/gm)).toBeNull();
    expect(source).not.toMatch(/require\(|import\(|process\.\w|globalThis/);
  });

  it("measure the time to connect from the attempt's start", () => {
    const health = new McpHealthRecorder();
    health.state("not-connected", "connecting", 1_000);
    health.state("connecting", "connected", 1_750);
    health.state("connected", "reconnecting", 9_000);
    health.state("reconnecting", "connected", 9_300);
    expect(health.snapshot()).toMatchObject({
      connects: 2,
      disconnects: 1,
      lastConnectMs: 300,
      lastConnectedAt: 9_300,
      lastDisconnectedAt: 9_000,
      since: 9_300,
    });
  });

  it("follow a server whose command changed in the config", () => {
    const stdio = (command: string) =>
      ({ id: "s", name: "s", type: "stdio", command }) as InternalMcpOptions;
    vi.spyOn(manager, "refreshConnections").mockResolvedValue(undefined);
    manager.setConnections([stdio("one")], false);
    const first = manager.getConnection("s")!;
    first.health.call("ok", 10);

    manager.setConnections([stdio("two")], false);
    const second = manager.getConnection("s")!;
    expect(second).not.toBe(first);
    expect(second.health.snapshot().calls).toBe(1);
  });
});

describe("what the webview gets", () => {
  const SECRET = "sk-live-0123456789abcdef0123";
  const lists = {
    errors: [],
    infos: [],
    isProtectedResource: false,
    prompts: [],
    tools: [],
    resources: [],
    resourceTemplates: [],
  };

  it("the last error in the status is scrubbed like the errors beside it", () => {
    const health = new McpHealthRecorder();
    health.error(`Failed to connect: 401 for key ${SECRET}`);
    const out = mcpStatusForWebview({
      ...lists,
      ...options("remote", { apiKey: SECRET }),
      status: "error",
      health: health.snapshot(),
    } as MCPServerStatus);
    expect(out.health?.lastError).toContain("Failed to connect");
    expect(JSON.stringify(out)).not.toContain(SECRET);
  });

  it("the state sent between config loads is scrubbed too, and carries no options", async () => {
    const transport = new FakeTransport();
    const conn = serverWith(manager, "remote", [transport], {
      requestOptions: { headers: { Authorization: `Bearer ${SECRET}` } },
    });
    await manager.refreshConnection("remote");
    conn.health.error(`upstream said: bad token ${SECRET}`);
    conn.errors.push(`request failed with ${SECRET}`);

    const [sent] = mcpShownStatesForWebview(manager);
    expect(Object.keys(sent).sort()).toEqual([
      "errors",
      "health",
      "id",
      "infos",
      "status",
      "statusSince",
    ]);
    expect(sent.health.lastError).toContain("upstream said");
    expect(JSON.stringify(sent)).not.toContain(SECRET);
  });
});

describe("the sentence of a state", () => {
  const base = new McpHealthRecorder().snapshot();

  it("reconnecting inside the grace says how long ago and how long the tools stay", () => {
    expect(
      mcpStateSentence(
        "reconnecting",
        { ...base, lastDisconnectedAt: 92_000, toolsHeldUntil: 122_000 },
        100_000,
      ),
    ).toBe(
      "Disconnected 8 s ago. Connecting again; its tools stay offered for 22 s more.",
    );
  });

  it("reconnecting past the grace says the tools are not offered", () => {
    expect(
      mcpStateSentence(
        "reconnecting",
        { ...base, lastDisconnectedAt: 10_000 },
        100_000,
      ),
    ).toBe(
      "Disconnected 2 min ago. Connecting again; its tools are not offered until it is back.",
    );
  });

  it("a stopped server says what starts it again", () => {
    expect(
      mcpStateSentence(
        "error",
        { ...base, since: 95_000, lastDisconnectedAt: 95_000 },
        100_000,
      ),
    ).toBe(
      "Disconnected 5 s ago. Reload starts it again; its tools are not offered until then.",
    );
  });

  it("a server that never connected says so, and never tells the person to wait", () => {
    const text = mcpStateSentence("error", { ...base, since: 40_000 }, 100_000);
    expect(text).toBe(
      "Could not connect 1 min ago. Its tools are not offered. Reload tries again.",
    );
  });

  it("a connected server needs no sentence", () => {
    expect(mcpStateSentence("connected", base, 1)).toBeUndefined();
  });
});

describe("what a long error, a reconnect and a busy server show", () => {
  const SECRET = "sk-live-0123456789abcdef0123";

  it("a secret across the cut of a long error is not shown in part", () => {
    const health = new McpHealthRecorder();
    health.error(`${"x ".repeat(295)}${SECRET} and more`);
    const out = mcpStatusForWebview({
      errors: [],
      infos: [],
      prompts: [],
      tools: [],
      resources: [],
      resourceTemplates: [],
      isProtectedResource: false,
      ...options("remote", { apiKey: SECRET }),
      status: "error",
      health: health.snapshot(),
    } as MCPServerStatus);
    expect(out.health?.lastError).not.toContain(SECRET.slice(0, 8));
    expect(out.health!.lastError!.length).toBeLessThanOrEqual(601);
  });

  it("reconnecting says the last error, its first line, and when it was", () => {
    expect(
      mcpStateSentence(
        "reconnecting",
        {
          ...new McpHealthRecorder().snapshot(),
          lastDisconnectedAt: 92_000,
          toolsHeldUntil: 122_000,
          lastError: "The server stopped.\nstderr tail",
          lastErrorAt: 92_000,
        },
        100_000,
      ),
    ).toBe(
      "Disconnected 8 s ago. Connecting again; its tools stay offered for 22 s more. Last error 8 s ago: The server stopped.",
    );
  });

  it("response time from five calls on, the longest wait, and the three tools called most", () => {
    const health = new McpHealthRecorder();
    for (const [tool, ms] of [
      ["list", 10],
      ["list", 900],
      ["list", 20],
      ["decompile", 30],
    ] as const) {
      health.call("ok", ms, tool);
    }
    expect(health.snapshot()).not.toHaveProperty("medianCallMs");
    expect(health.snapshot()).not.toHaveProperty("slowestCallMs");
    expect(health.snapshot()).not.toHaveProperty("longestWaitMs");
    health.call("ok", 40, "decompile");
    health.call("ok", 50, "rename");
    health.call("ok", 60, "xrefs");
    health.callWaited(2_000);
    health.callWaited(500);
    expect(health.snapshot()).toMatchObject({
      medianCallMs: 40,
      slowestCallMs: 900,
      callsWaited: 2,
      longestWaitMs: 2_000,
      topTools: [
        { name: "list", calls: 3 },
        { name: "decompile", calls: 2 },
        { name: "rename", calls: 1 },
      ],
    });
  });
});
