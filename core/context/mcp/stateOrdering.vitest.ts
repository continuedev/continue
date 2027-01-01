import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { InternalMcpOptions } from "../..";
import MCPConnection, {
  MCP_AUTO_RECONNECT_DELAYS_MS,
  MCP_RECONNECT_GRACE_MS,
} from "./MCPConnection";
import { MCPManagerSingleton } from "./MCPManagerSingleton";
import { mcpStateSentence } from "./mcpStateWords";

const options = {
  id: "datadog",
  name: "Datadog",
  type: "stdio",
  command: "datadog-mcp",
} as InternalMcpOptions;

const TOOLS = [{ name: "list", inputSchema: { type: "object" } }];

/** The server stops: what the SDK's close handler does for a live attempt. */
function stop(conn: MCPConnection) {
  (conn as any).reportServerStopped();
  (conn as any).scheduleReconnect(false);
}

/** What the page is sent: a copy of the state at each change. */
function pushes(conn: MCPConnection) {
  const sent: ReturnType<MCPConnection["shownState"]>[] = [];
  conn.onStateChanged = () =>
    sent.push(structuredClone(conn.shownState(Date.now())));
  return sent;
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("what a state push carries", () => {
  it("has the reason already when it says the try failed", async () => {
    const conn = new MCPConnection(options);
    vi.spyOn(conn as any, "prepare").mockRejectedValue(new Error("no binary"));
    const sent = pushes(conn);
    await conn.connectClient(true, new AbortController().signal);
    const failed = sent.filter((s) => s.status === "error");
    expect(failed).toHaveLength(1);
    expect(failed[0].errors.join("\n")).toContain("no binary");
  });

  it("is sent when an automatic try starts, which then reads 'now'", async () => {
    const conn = new MCPConnection(options);
    conn.status = "connected";
    vi.spyOn(conn as any, "prepare").mockReturnValue(new Promise(() => {}));
    const sent = pushes(conn);
    stop(conn);
    await vi.advanceTimersByTimeAsync(MCP_AUTO_RECONNECT_DELAYS_MS[0] + 1);
    const last = sent.at(-1)!;
    expect(last.status).toBe("reconnecting");
    expect(last.health.reconnect).toMatchObject({ attempt: 1 });
    expect(last.health.reconnect?.at).toBeUndefined();
    expect(mcpStateSentence("reconnecting", last.health, Date.now())).toContain(
      "try 1 of 3, now",
    );
  });

  it("has the give-up notice once the tries are used", () => {
    const conn = new MCPConnection(options);
    conn.status = "connected";
    (conn as any).reconnectTries = MCP_AUTO_RECONNECT_DELAYS_MS.length;
    const sent = pushes(conn);
    stop(conn);
    expect(sent.at(-1)!.infos.join("\n")).toContain("Use Refresh to start it");
    expect(sent.at(-1)!.errors).not.toEqual([]);
  });
});

describe("an automatic restart and the tool list", () => {
  let manager: MCPManagerSingleton;
  let reloads: ReturnType<typeof vi.fn<() => void>>;

  beforeEach(() => {
    (MCPManagerSingleton as any).instance = undefined;
    manager = MCPManagerSingleton.getInstance();
    reloads = vi.fn<() => void>();
    manager.onConnectionsRefreshed = reloads;
  });
  afterEach(() => {
    manager.connections.clear();
    manager.onConnectionsRefreshed = undefined;
  });

  /** A connected server whose next connect takes `takes` ms and succeeds. */
  function restarting(takes: number) {
    const conn = manager.createConnection("datadog", options);
    conn.tools = structuredClone(TOOLS) as never;
    conn.status = "connected";
    manager.notifyIfChanged();
    vi.spyOn(conn, "connectClient").mockImplementation(async () => {
      conn.status = "reconnecting";
      conn.tools = [];
      conn.errors = [];
      conn.infos = [];
      await new Promise((resolve) => setTimeout(resolve, takes));
      conn.tools = structuredClone(TOOLS) as never;
      conn.status = "connected";
    });
    return conn;
  }

  const offeredTools = () => manager.getStatuses()[0].tools;

  it("reloads again when the server is back after the hold ended", async () => {
    stop(restarting(MCP_RECONNECT_GRACE_MS + 10_000));
    await vi.advanceTimersByTimeAsync(MCP_RECONNECT_GRACE_MS + 100);
    expect(reloads).toHaveBeenCalledTimes(2);
    expect(offeredTools()).toEqual([]);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(offeredTools()).toEqual(TOOLS);
    expect(reloads).toHaveBeenCalledTimes(3);
  });

  it("reloads nothing when the server is back inside the hold", async () => {
    const conn = restarting(2_000);
    stop(conn);
    await vi.advanceTimersByTimeAsync(MCP_RECONNECT_GRACE_MS * 2);
    expect(conn.status).toBe("connected");
    expect(conn.infos.join("\n")).toContain("stopped and was started again");
    expect(reloads).toHaveBeenCalledTimes(1);
  });

  it("reloads nothing on the next such restart either", async () => {
    const conn = restarting(2_000);
    stop(conn);
    await vi.advanceTimersByTimeAsync(10_000);
    // Something else asks (another server's refresh) with the notice there
    manager.notifyIfChanged();
    stop(conn);
    await vi.advanceTimersByTimeAsync(MCP_RECONNECT_GRACE_MS * 2);
    expect(reloads).toHaveBeenCalledTimes(1);
  });
});
