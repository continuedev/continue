import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { InternalMcpOptions } from "../..";
import MCPConnection, {
  MCP_AUTO_RECONNECT_DELAYS_MS,
  MCP_STABLE_AFTER_MS,
} from "./MCPConnection";

const options = {
  id: "datadog",
  name: "Datadog",
  type: "stdio",
  command: "datadog-mcp",
} as InternalMcpOptions;

/** A connected server whose reconnect attempts are counted, not made. */
function connected() {
  const conn = new MCPConnection(options);
  conn.status = "connected";
  const connect = vi
    .spyOn(conn, "connectClient")
    .mockImplementation(async () => {
      conn.status = "connected";
    });
  return { conn, connect };
}

/** The server stops: what the SDK's close handler does for a live attempt. */
function stop(conn: MCPConnection, stable = false) {
  (conn as any).reportServerStopped();
  (conn as any).scheduleReconnect(stable);
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("a server that stopped is started again", () => {
  it("after the first wait, and says so", async () => {
    const { conn, connect } = connected();
    stop(conn);
    expect(conn.status).toBe("reconnecting");
    expect(connect).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(MCP_AUTO_RECONNECT_DELAYS_MS[0] - 1);
    expect(connect).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2);
    expect(connect).toHaveBeenCalledTimes(1);
    expect(connect.mock.calls[0][0]).toBe(true);
    expect(conn.status).toBe("connected");
    expect(conn.infos.join("\n")).toContain("stopped and was started again");
  });

  it("keeps trying with growing waits, then leaves it to the person", async () => {
    const { conn, connect } = connected();
    // every try fails: the server is still down
    connect.mockImplementation(async () => {
      conn.status = "error";
      (conn as any).scheduleReconnect(false);
    });
    stop(conn);
    for (const delay of MCP_AUTO_RECONNECT_DELAYS_MS) {
      await vi.advanceTimersByTimeAsync(delay + 1);
    }
    expect(connect).toHaveBeenCalledTimes(MCP_AUTO_RECONNECT_DELAYS_MS.length);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(connect).toHaveBeenCalledTimes(MCP_AUTO_RECONNECT_DELAYS_MS.length);
    expect(conn.infos.join("\n")).toContain("Use Refresh to start it");
  });

  it("does not loop on a server that connects and drops at once", async () => {
    const { conn, connect } = connected();
    connect.mockImplementation(async () => {
      conn.status = "connected";
      // it stops again straight away, long before it counts as stable
      stop(conn);
    });
    stop(conn);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(connect.mock.calls.length).toBeLessThanOrEqual(
      MCP_AUTO_RECONNECT_DELAYS_MS.length,
    );
  });

  it("starts the tries again once it had been connected for a while", async () => {
    const { conn, connect } = connected();
    stop(conn);
    await vi.advanceTimersByTimeAsync(MCP_AUTO_RECONNECT_DELAYS_MS[0] + 1);
    expect(connect).toHaveBeenCalledTimes(1);
    vi.setSystemTime(Date.now() + MCP_STABLE_AFTER_MS + 1);
    stop(conn, true);
    // the first wait again, not the second
    await vi.advanceTimersByTimeAsync(MCP_AUTO_RECONNECT_DELAYS_MS[0] + 1);
    expect(connect).toHaveBeenCalledTimes(2);
  });

  it("does not, when the person refreshed or turned it off meanwhile", async () => {
    const refreshed = connected();
    stop(refreshed.conn);
    (refreshed.conn as any).attemptId++;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(refreshed.connect).not.toHaveBeenCalled();

    const off = connected();
    stop(off.conn);
    off.conn.status = "disabled";
    await vi.advanceTimersByTimeAsync(60_000);
    expect(off.connect).not.toHaveBeenCalled();
  });

  it("does not, for a folder's server that is not trusted", async () => {
    const { conn, connect } = connected();
    conn.options = { ...options, projectTrust: "required" } as never;
    stop(conn);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(connect).not.toHaveBeenCalled();
  });
});
