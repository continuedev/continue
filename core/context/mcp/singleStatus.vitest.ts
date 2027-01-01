import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { InternalMcpOptions } from "../..";
import MCPConnection, {
  MCP_AUTO_RECONNECT_DELAYS_MS,
  MCP_RECONNECT_GRACE_MS,
} from "./MCPConnection";
import { McpEventKind } from "./lifecycleEvents";
import { mcpStateSentence } from "./mcpStateWords";

const options = {
  id: "datadog",
  name: "Datadog",
  type: "stdio",
  command: "datadog-mcp",
} as InternalMcpOptions;

function connected() {
  const conn = new MCPConnection(options);
  conn.status = "connected";
  const connect = vi
    .spyOn(conn, "connectClient")
    .mockImplementation(async () => {
      // What connectClient does first, then the server answers
      (conn as any).health.attemptStarted();
      conn.status = "reconnecting";
      conn.status = "connected";
    });
  return { conn, connect };
}

function stop(conn: MCPConnection) {
  (conn as any).reportServerStopped();
  (conn as any).scheduleReconnect(false);
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-23T12:00:00Z"));
});
afterEach(() => vi.useRealTimers());

describe("a server core is starting again by itself reads Reconnecting, with the try", () => {
  it("from the moment it stopped until the try runs: state, try N of 3, when", () => {
    const { conn } = connected();
    stop(conn);
    const shown = conn.shownState();
    expect(shown.status).toBe("reconnecting");
    expect(shown.health.reconnect).toEqual({
      attempt: 1,
      of: MCP_AUTO_RECONNECT_DELAYS_MS.length,
      at: Date.now() + MCP_AUTO_RECONNECT_DELAYS_MS[0],
    });
    vi.advanceTimersByTime(400);
    expect(
      mcpStateSentence("reconnecting", shown.health, Date.now()),
    ).toContain("Starting it again, try 1 of 3 in 1 s");
  });

  it("names the next try after one that did not hold", async () => {
    const { conn, connect } = connected();
    connect.mockImplementation(async () => {
      conn.status = "connected";
      stop(conn);
    });
    stop(conn);
    await vi.advanceTimersByTimeAsync(MCP_AUTO_RECONNECT_DELAYS_MS[0] + 1);
    expect(conn.shownState().health.reconnect).toMatchObject({ attempt: 2 });
  });

  it("is not Reconnecting once the tries are used up or it is connected again", async () => {
    const { conn } = connected();
    stop(conn);
    await vi.advanceTimersByTimeAsync(MCP_AUTO_RECONNECT_DELAYS_MS[0] + 1);
    expect(conn.status).toBe("connected");
    expect(conn.shownState().health.reconnect).toBeUndefined();

    const failing = connected();
    failing.connect.mockImplementation(async () => {
      failing.conn.status = "error";
    });
    stop(failing.conn);
    await vi.advanceTimersByTimeAsync(MCP_AUTO_RECONNECT_DELAYS_MS[0] + 1);
    expect(failing.conn.status).toBe("error");
    expect(failing.conn.shownState().health.reconnect).toBeUndefined();
  });

  it("says the try is running once it started", async () => {
    const { conn, connect } = connected();
    let finish!: () => void;
    connect.mockImplementation(async () => {
      conn.status = "reconnecting";
      (conn as any).reconnectPlan.running = true;
      await new Promise<void>((r) => (finish = r));
      conn.status = "connected";
    });
    stop(conn);
    await vi.advanceTimersByTimeAsync(MCP_AUTO_RECONNECT_DELAYS_MS[0] + 1);
    const plan = conn.shownState().health.reconnect;
    expect(plan).toMatchObject({ attempt: 1 });
    expect(plan?.at).toBeUndefined();
    expect(
      mcpStateSentence("reconnecting", conn.shownState().health, Date.now()),
    ).toContain("try 1 of 3, now");
    finish();
  });
});

describe("one clock, one error, one count", () => {
  it("the card's and the indicator's 'since' is the one clock, and does not move for a try that begins", async () => {
    const { conn } = connected();
    stop(conn);
    const since = conn.shownState().statusSince;
    expect(since).toBe(Date.now());
    expect(conn.shownState().health.since).toBe(since);
    expect(conn.getStatus().statusSince).toBe(since);
    // The try begins: still the same state, so the same time
    vi.advanceTimersByTime(MCP_AUTO_RECONNECT_DELAYS_MS[0] - 1);
    (conn as any).health.attemptStarted();
    expect(conn.shownState().statusSince).toBe(since);
  });

  it("is not given while connected", () => {
    const { conn } = connected();
    expect(conn.shownState().statusSince).toBeUndefined();
  });

  it("a stop and its restart count one drop, one disconnect, two connects, and one history line each", async () => {
    const { conn } = connected();
    stop(conn);
    await vi.advanceTimersByTimeAsync(MCP_AUTO_RECONNECT_DELAYS_MS[0] + 1);
    const h = conn.shownState().health;
    expect(h).toMatchObject({ drops: 1, disconnects: 1, connects: 2 });
    const kinds = conn.events.list().map((e) => e.kind);
    expect(kinds.filter((k) => k === McpEventKind.Stopped)).toHaveLength(1);
    expect(
      kinds.filter((k) => k === McpEventKind.ReconnectScheduled),
    ).toHaveLength(1);
    expect(kinds.filter((k) => k === McpEventKind.Connected)).toHaveLength(2);
  });

  it("the last error and the history's reason are the one text of one failure", () => {
    const { conn } = connected();
    stop(conn);
    const stopped = conn.events
      .list()
      .find((e) => e.kind === McpEventKind.Stopped);
    expect(stopped?.detail).toBe("The server stopped.");
    expect(conn.shownState().health.lastError).toBe(
      "MCP server Datadog: The server stopped.",
    );
    expect(conn.errors.at(-1)).toContain(
      conn.shownState().health.lastError as string,
    );
  });

  it("the time to connect is the try's, not the wait before it", async () => {
    const { conn, connect } = connected();
    connect.mockImplementation(async () => {
      (conn as any).health.attemptStarted();
      conn.status = "reconnecting";
      vi.advanceTimersByTime(250);
      conn.status = "connected";
    });
    stop(conn);
    await vi.advanceTimersByTimeAsync(MCP_AUTO_RECONNECT_DELAYS_MS[0] + 1);
    expect(conn.shownState().health.lastConnectMs).toBe(250);
  });
});

describe("the tool list and a call hold through the restart", () => {
  it("offers the last tool list unchanged while it restarts, and no longer after the hold", () => {
    const { conn, connect } = connected();
    // The restart gets no answer
    connect.mockImplementation(() => new Promise(() => {}));
    const before = JSON.stringify(conn.offeredView()?.status);
    stop(conn);
    expect(conn.offeredView()?.held).toBe(true);
    expect(JSON.stringify(conn.offeredView()?.status)).toBe(before);
    vi.advanceTimersByTime(MCP_RECONNECT_GRACE_MS + 1);
    expect(conn.offeredView()).toBeUndefined();
  });

  it("a call waits through the wait for the try, and goes when it is connected", async () => {
    const { conn } = connected();
    stop(conn);
    const ready = conn.waitUntilConnected(15_000);
    await vi.advanceTimersByTimeAsync(MCP_AUTO_RECONNECT_DELAYS_MS[0] + 400);
    await expect(ready).resolves.toBe(true);
  });

  it("a call does not wait past its bound for a try that starts later", async () => {
    const { conn } = connected();
    (conn as any).reconnectTries = 2; // the 20 s wait
    stop(conn);
    const ready = conn.waitUntilConnected(15_000);
    await vi.advanceTimersByTimeAsync(15_400);
    await expect(ready).resolves.toBe(false);
  });
});

describe("a call's wait for the restart ends when the person stops it", () => {
  it("the wait ends at once and the call is answered as stopped, not as unavailable", async () => {
    const { mcpCallReady } = await import("./mcpCallReady");
    const { conn, connect } = connected();
    connect.mockImplementation(() => new Promise(() => {}));
    stop(conn);
    const stopIt = new AbortController();
    const result = mcpCallReady(conn, "decompile", 15_000, stopIt.signal).catch(
      (e) => e as Error,
    );
    await vi.advanceTimersByTimeAsync(300);
    stopIt.abort();
    await vi.advanceTimersByTimeAsync(1);
    const error = (await result) as Error;
    expect(error.name).toBe("AbortError");
    expect(error.message).toContain('"Datadog"');
    expect(conn.shownState().health.callsNotSent).toBe(0);
  });
});
