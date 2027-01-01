import type { AssistantUnrolled as AssistantConfig } from "@continuedev/config-yaml";
import {
  MCP_CALL_RECONNECT_WAIT_MS,
  MCP_RECONNECT_GRACE_MS,
} from "core/context/mcp/mcpReconnect.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { handleSlashCommands } from "../slashCommands.js";
import { mcpDetailLines, mcpStatusText } from "../ui/mcpDetailsText.js";

import { MCPService } from "./MCPService.js";

import { services } from "./index.js";

/*
  A server that is restarted, reloaded with the config, or that goes away:
  what the next request is offered must not move for the grace, a call to
  its tool waits within a bound and never hangs, and its state and counts
  say what happened. Offline: the SDK client is a fake, one per connect.
*/

interface FakeClient {
  connect: ReturnType<typeof vi.fn>;
  getServerCapabilities: () => { tools: boolean };
  listTools: ReturnType<typeof vi.fn>;
  listPrompts: ReturnType<typeof vi.fn>;
  callTool: ReturnType<typeof vi.fn>;
  close: ReturnType<typeof vi.fn>;
  setNotificationHandler: ReturnType<typeof vi.fn>;
  setRequestHandler: ReturnType<typeof vi.fn>;
  registerCapabilities: ReturnType<typeof vi.fn>;
  onclose?: () => void;
}

const made = vi.hoisted(() => ({
  clients: [] as any[],
  /** Gates the next connects, in order; none: connects at once */
  gates: [] as Promise<void>[],
  tools: [] as unknown[],
}));

vi.mock("core/context/mcp/mcpModernConnect.js", () => ({
  connectModernIfSupported: vi.fn(async () => undefined),
}));
vi.mock("@modelcontextprotocol/sdk/client/index.js", () => ({
  Client: vi.fn(function () {
    const gate = made.gates.shift();
    const client: FakeClient = {
      connect: vi.fn(() => gate ?? Promise.resolve()),
      getServerCapabilities: () => ({ tools: true }),
      listTools: vi.fn(async () => ({ tools: structuredClone(made.tools) })),
      listPrompts: vi.fn(async () => ({ prompts: [] })),
      callTool: vi.fn(async () => ({
        content: [{ type: "text", text: "result-text-91bc" }],
      })),
      close: vi.fn(async () => undefined),
      setNotificationHandler: vi.fn(),
      setRequestHandler: vi.fn(),
      registerCapabilities: vi.fn(),
    };
    made.clients.push(client);
    return client;
  }),
}));
vi.mock("@modelcontextprotocol/sdk/client/stdio.js", () => ({
  StdioClientTransport: vi.fn(function () {
    return { stderr: null };
  }),
}));

const TOOLS = [
  {
    name: "decompile",
    description: "Decompile a function",
    inputSchema: { type: "object", properties: { at: { type: "string" } } },
  },
  { name: "list", inputSchema: { type: "object" } },
];

const assistant = {
  name: "Test",
  version: "1.0.0",
  mcpServers: [{ name: "ghidra", command: "ghidra-mcp" }],
} as unknown as AssistantConfig;

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => (resolve = r));
  return { promise, resolve };
}

/** What the next request's tool list is built from */
const offered = (service: MCPService) =>
  JSON.stringify(service.getState().tools);
const info = (service: MCPService) => service.getState().connections[0];

let service: MCPService;

async function started() {
  service = new MCPService();
  // The pin file is not what these tests are about
  (service as any).refreshPins = async () => {};
  (service as any).recordPins = async () => {};
  await service.initialize(assistant, true, false);
  expect(info(service).status).toBe("connected");
  return service;
}

beforeEach(() => {
  made.clients.length = 0;
  made.gates.length = 0;
  made.tools = TOOLS;
});
afterEach(async () => {
  vi.useRealTimers();
  await service?.shutdownConnections();
});

describe("a server that is restarted keeps its tools offered while it comes back", () => {
  it("the tool list is the same before, during and after a restart, and the state says reconnecting", async () => {
    await started();
    const before = offered(service);
    expect(JSON.parse(before).map((t: any) => t.name)).toEqual([
      "decompile",
      "list",
    ]);

    const gate = deferred();
    made.gates.push(gate.promise);
    const restart = service.restartServer("ghidra");
    await vi.waitFor(() => expect(made.clients).toHaveLength(2));

    expect(info(service).status).toBe("reconnecting");
    expect(info(service).health?.toolsHeldUntil).toBeGreaterThan(Date.now());
    expect(offered(service)).toBe(before);

    gate.resolve();
    await restart;
    expect(info(service).status).toBe("connected");
    expect(info(service).health?.toolsHeldUntil).toBeUndefined();
    expect(offered(service)).toBe(before);
    expect(info(service).health).toMatchObject({ connects: 2, disconnects: 1 });
  });

  it("the same when the config is loaded again", async () => {
    await started();
    const before = offered(service);
    const gate = deferred();
    made.gates.push(gate.promise);

    const reload = service.initialize(assistant, true, false);
    await vi.waitFor(() => expect(made.clients).toHaveLength(2));
    expect(info(service).status).toBe("reconnecting");
    expect(offered(service)).toBe(before);

    gate.resolve();
    await reload;
    expect(offered(service)).toBe(before);
  });

  it("a server the person stops is not held", async () => {
    await started();
    await service.stopServer("ghidra");
    expect(info(service).status).toBe("idle");
    expect(service.getState().tools).toEqual([]);
    expect(info(service).health?.toolsHeldUntil).toBeUndefined();
  });

  it("a tool waiting for approval stays marked while its server reconnects", async () => {
    await started();
    (service as any).connections.get("ghidra").pendingTools = new Map([
      ["list", "new"],
    ]);
    const gate = deferred();
    made.gates.push(gate.promise);
    const restart = service.restartServer("ghidra");
    await vi.waitFor(() => expect(made.clients).toHaveLength(2));

    expect(service.getPendingApproval("ghidra", "list")).toBe("new");
    expect(service.getPendingApproval("ghidra", "decompile")).toBeUndefined();
    gate.resolve();
    await restart;
  });
});

describe("a server that goes away", () => {
  it("reads stopped at once, keeps its tools for the grace, and then they leave", async () => {
    await started();
    const before = offered(service);
    vi.useFakeTimers();

    made.clients[0].onclose?.();

    expect(info(service).status).toBe("error");
    expect(info(service).error).toBe("The server stopped.");
    expect(info(service).health).toMatchObject({
      drops: 1,
      disconnects: 1,
      lastError: "The server stopped.",
    });
    expect(offered(service)).toBe(before);

    await vi.advanceTimersByTimeAsync(MCP_RECONNECT_GRACE_MS + 100);
    expect(service.getState().tools).toEqual([]);
    expect(info(service).health?.toolsHeldUntil).toBeUndefined();
  });

  it("a close we asked for is not a server that went away", async () => {
    await started();
    const client = made.clients[0];
    client.close.mockImplementation(async () => client.onclose?.());
    await service.stopServer("ghidra");
    expect(info(service).status).toBe("idle");
    expect(info(service).health?.drops).toBe(0);
  });

  it("a call to its tool is answered at once with its name and state, and what to do", async () => {
    await started();
    made.clients[0].onclose?.();
    const failed = await service.runTool("list", {}, "ghidra").catch((e) => e);
    expect(failed.message).toContain(
      'list did not run: the MCP server "ghidra" stopped with an error. Its last error: The server stopped.',
    );
    expect(failed.message).toMatch(/Use another tool/);
    expect(failed.message).not.toMatch(/try again|same call/i);
    expect(made.clients[0].callTool).not.toHaveBeenCalled();
    expect(info(service).health).toMatchObject({ callsNotSent: 1, calls: 0 });
  });
});

describe("a call made while its server reconnects", () => {
  it("waits for the reconnect and runs on the new connection", async () => {
    await started();
    const gate = deferred();
    made.gates.push(gate.promise);
    const restart = service.restartServer("ghidra");
    await vi.waitFor(() => expect(made.clients).toHaveLength(2));

    let done = false;
    const call = service.runTool("list", {}, "ghidra").then((r) => {
      done = true;
      return r;
    });
    await new Promise((r) => setTimeout(r, 300));
    expect(done).toBe(false);

    gate.resolve();
    await restart;
    await call;
    expect(made.clients[0].callTool).not.toHaveBeenCalled();
    expect(made.clients[1].callTool).toHaveBeenCalledTimes(1);
    expect(info(service).health).toMatchObject({ callsWaited: 1, calls: 1 });
  });

  it("is answered at the bound when the server does not come back: it never hangs", async () => {
    await started();
    made.gates.push(new Promise<void>(() => {}));
    void service.restartServer("ghidra");
    await vi.waitFor(() => expect(made.clients).toHaveLength(2));
    vi.useFakeTimers();

    let error: Error | undefined;
    void service.runTool("list", {}, "ghidra").catch((e) => (error = e));
    await vi.advanceTimersByTimeAsync(MCP_CALL_RECONNECT_WAIT_MS - 1000);
    expect(error).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1500);
    expect(error?.message).toContain(
      'the MCP server "ghidra" is still reconnecting after 15 s',
    );
    expect(error?.message).not.toMatch(/try again|same call/i);
  });
});

describe("a call waiting for a reconnect ends at once when the person stops it", () => {
  it("rejects within the tick the stop is made, names what it waited for, and sends nothing", async () => {
    await started();
    made.gates.push(new Promise<void>(() => {}));
    void service.restartServer("ghidra");
    await vi.waitFor(() => expect(made.clients).toHaveLength(2));

    const stop = new AbortController();
    const started_at = Date.now();
    let error: Error | undefined;
    const call = service
      .runTool("list", {}, "ghidra", stop.signal)
      .catch((e) => (error = e));
    await new Promise((r) => setTimeout(r, 300));
    expect(error).toBeUndefined();

    stop.abort();
    await call;
    // Not after the 15 s bound: within the poll of the wait
    expect(Date.now() - started_at).toBeLessThan(2000);
    expect(error?.name).toBe("AbortError");
    expect(error?.message).toContain('"ghidra"');
    expect(error?.message).toContain("stopped");
    expect(made.clients[1].callTool).not.toHaveBeenCalled();
    expect(info(service).health).toMatchObject({ calls: 0, callsNotSent: 0 });
  });

  it("does not wait at all when it was already stopped", async () => {
    await started();
    made.gates.push(new Promise<void>(() => {}));
    void service.restartServer("ghidra");
    await vi.waitFor(() => expect(made.clients).toHaveLength(2));
    const stop = new AbortController();
    stop.abort();
    const t = Date.now();
    await expect(
      service.runTool("list", {}, "ghidra", stop.signal),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(Date.now() - t).toBeLessThan(500);
  });
});

describe("the counts", () => {
  it("count calls by how they ended, and keep no argument and no result", async () => {
    await started();
    const client = made.clients[0];
    await service.runTool("list", { secret: "argument-value-7f3a" }, "ghidra");
    client.callTool.mockResolvedValueOnce({ isError: true, content: [] });
    await service.runTool("list", {}, "ghidra");
    client.callTool.mockRejectedValueOnce(
      Object.assign(new Error("Request timed out"), { code: -32001 }),
    );
    await expect(service.runTool("list", {}, "ghidra")).rejects.toThrow();

    const health = info(service).health!;
    expect(health).toMatchObject({
      calls: 3,
      callsFailed: 2,
      callsTimedOut: 1,
    });
    expect(health.lastCallMs).toBeTypeOf("number");
    const text = JSON.stringify(health);
    expect(text).not.toContain("argument-value-7f3a");
    expect(text).not.toContain("result-text-91bc");
  });

  it("read as plain text in /mcp, with none yet for what has not happened", async () => {
    await started();
    const lines = mcpDetailLines(info(service));
    expect(lines[0]).toMatch(/^State: connected for \d+ s$/);
    expect(lines).toContain("Connects: 1, disconnects: 0");
    expect(lines).toContain("Last error: none yet");
    expect(lines).toContain(
      "Calls: 0, failed: 0, timed out: 0, waited for the server: 0, not sent: 0",
    );
    expect(lines).toContain("Call time: none yet");

    made.clients[0].onclose?.();
    const text = mcpStatusText(service.getState().connections);
    expect(text).toMatch(
      /^ghidra\n {2}Disconnected \d s ago\. Restart server starts it again; its tools stay offered for \d+ s more\./,
    );
    expect(text).toContain("disconnects: 1 (1 by itself)");
    expect(text).toMatch(/Last error: The server stopped\. \(\d s ago\)/);
  });

  it("/mcp status prints them, with the counts of now", async () => {
    await started();
    await service.runTool("list", {}, "ghidra");
    const original = services.mcp;
    (services as any).mcp = service;
    try {
      const out = await handleSlashCommands("/mcp status", {} as never);
      expect(out?.output).toMatch(/^ghidra\n {2}State: connected for \d+ s\n/);
      expect(out?.output).toContain("Calls: 1, failed: 0");
      const unknown = await handleSlashCommands("/mcp nope", {} as never);
      expect(unknown?.output).toContain("/mcp status");
    } finally {
      (services as any).mcp = original;
    }
  });
});

describe("what a reconnect publishes and runs", () => {
  it("the published connection keeps its tools, so an agent file's exclusions still name them", async () => {
    await started();
    made.gates.push(new Promise<void>(() => {}));
    void service.restartServer("ghidra");
    await vi.waitFor(() => expect(made.clients).toHaveLength(2));
    expect(info(service).status).toBe("reconnecting");
    expect(info(service).tools.map((t) => t.name)).toEqual([
      "decompile",
      "list",
    ]);
  });

  it("a server whose entry changed in the config is not held, as in the editor", async () => {
    await started();
    made.gates.push(new Promise<void>(() => {}));
    void service.initialize(
      {
        ...assistant,
        mcpServers: [{ name: "ghidra", command: "other-mcp" }],
      } as unknown as AssistantConfig,
      true,
      false,
    );
    await vi.waitFor(() => expect(made.clients).toHaveLength(2));
    expect(service.getState().tools).toEqual([]);
  });

  it("a waiting call runs only once the new tool list has been read", async () => {
    await started();
    const pins = deferred();
    (service as any).refreshPins = () => pins.promise;
    const restart = service.restartServer("ghidra");
    await vi.waitFor(() => expect(made.clients).toHaveLength(2));
    const call = service.runTool("list", {}, "ghidra");
    await new Promise((r) => setTimeout(r, 400));
    expect(made.clients[1].callTool).not.toHaveBeenCalled();
    pins.resolve();
    await restart;
    await call;
    expect(made.clients[1].callTool).toHaveBeenCalledTimes(1);
  });

  it("the last error is published with the server's own secrets hidden", async () => {
    const secret = "sk-live-0123456789abcdef0123";
    made.gates.push(Promise.reject(new Error(`401 for token ${secret}`)));
    service = new MCPService();
    (service as any).refreshPins = async () => {};
    (service as any).recordPins = async () => {};
    await service.initialize(
      {
        ...assistant,
        mcpServers: [
          { name: "ghidra", command: "ghidra-mcp", env: { TOKEN: secret } },
        ],
      } as unknown as AssistantConfig,
      true,
      false,
    );
    expect(info(service).health?.lastError).toContain("401 for token");
    expect(mcpStatusText(service.getState().connections)).not.toContain(secret);
    expect(JSON.stringify(info(service).health)).not.toContain(secret);
  });
});
