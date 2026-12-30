// File name: serve.starttls.keepalive.test.ts
// © 2026 Schwarzemona All rights reserved.
import express from "express";
import fs from "fs/promises";
import http from "http";
import net from "net";
import os from "os";
import path from "path";
import type { Duplex } from "stream";
import type { TLSSocket } from "tls";

import {
  connectWithStartTls,
  type StartTlsRequest,
  type StartTlsResponse,
} from "../test-helpers/starttls-client.js";
import {
  createTlsFixtures,
  removeTlsFixtures,
  type TlsFixtureSet,
} from "../test-helpers/tls-fixtures.js";
import { applyServeHttpGuard } from "./serve.auth.js";
import {
  attachStartTlsUpgrade,
  createStartTlsGateHandler,
  createStartTlsListenerOptions,
  createTlsSideServerOptions,
  DEFAULT_PRE_UPGRADE_IDLE_TIMEOUT_MS,
  DEFAULT_TLS_SIDE_KEEP_ALIVE_TIMEOUT_MS,
  type StartTlsRejectionReason,
  type TlsSideTimeouts,
} from "./serve.starttls.js";

/**
 * Keep-alive regression coverage for the STARTTLS path.
 *
 * The reported failure read as "the connection is up, I sent a request, nothing
 * came back". Three separate things are involved, and each is pinned here:
 *
 * 1. The parser-side `http.Server` arms the idle timer of the socket it is given,
 *    and re-arms it after every response. With the stdlib 5s keep-alive, an
 *    upgraded connection is torn down a few seconds into a run - shorter than the
 *    gap between two requests.
 * 2. A `timeout` listener left on the plaintext socket by the pre-upgrade idle
 *    budget is reachable from any later arming of that socket's timer, and would
 *    then report a finished handshake as a timed-out one and destroy the socket.
 * 3. A handshake-stage `error` listener that outlives the handshake turns an
 *    ordinary client hang-up into a "handshake failed" diagnostic.
 */

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "cn-starttls-alive-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await removeTlsFixtures(dir);
    }
  }
});

interface Rejection {
  reason: StartTlsRejectionReason;
  detail?: string;
}

interface Fixture {
  port: number;
  rejections: Rejection[];
  establishedErrors: string[];
  /** TCP sockets the plain listener accepted, in arrival order. */
  accepted: net.Socket[];
  /** Sockets handed to the parser-side server, in arrival order. */
  upgraded: Duplex[];
  close: () => Promise<void>;
}

interface FixtureOptions {
  fixtures: TlsFixtureSet;
  preUpgradeIdleTimeoutMs?: number;
  tlsSideTimeouts?: TlsSideTimeouts;
}

/** Mirrors the production wiring in `serve.ts`, including the server options. */
async function startServer(options: FixtureOptions): Promise<Fixture> {
  const rejections: Rejection[] = [];
  const establishedErrors: string[] = [];
  const accepted: net.Socket[] = [];
  const upgraded: Duplex[] = [];

  const app = express();
  applyServeHttpGuard(app, { apiKey: null });
  app.get("/state", (_req, res) => {
    res.json({ handled: true });
  });
  app.get("/health", (_req, res) => {
    res.json({ ok: true });
  });

  const tlsSideServer = http.createServer(
    createTlsSideServerOptions(options.tlsSideTimeouts),
    app,
  );
  tlsSideServer.on("connection", (socket: Duplex) => {
    upgraded.push(socket);
  });

  const plainServer = http.createServer(
    createStartTlsListenerOptions(options.preUpgradeIdleTimeoutMs),
    createStartTlsGateHandler(),
  );
  plainServer.on("connection", (socket: net.Socket) => {
    accepted.push(socket);
  });

  const handle = attachStartTlsUpgrade({
    plainServer,
    tlsSideServer,
    getServerOptions: () => ({
      key: options.fixtures.serverKeyPem,
      cert: options.fixtures.serverCertPem,
    }),
    preUpgradeIdleTimeoutMs: options.preUpgradeIdleTimeoutMs,
    onRejected: ({ reason, detail }) => {
      rejections.push({ reason, detail });
    },
    onEstablishedError: ({ code }) => {
      establishedErrors.push(code);
    },
  });

  await new Promise<void>((resolve) => {
    plainServer.listen(0, "127.0.0.1", () => {
      resolve();
    });
  });

  const address = plainServer.address();
  if (!address || typeof address === "string") {
    throw new Error("expected a TCP address");
  }

  return {
    port: address.port,
    rejections,
    establishedErrors,
    accepted,
    upgraded,
    close: async () => {
      // Same calls as the shutdown paths in `serve.ts`. Releasing the upgraded
      // connections is what lets the plain listener close promptly: it keeps their
      // underlying TCP sockets, and would otherwise wait out the TLS idle window.
      handle.close();
      handle.releaseConnections();
      await new Promise<void>((resolve) => {
        plainServer.close(() => {
          tlsSideServer.close(() => {
            resolve();
          });
        });
      });
    },
  };
}

/**
 * Writes one request with `connection: close` and reads until the server hangs
 * up: how a client that does not pool connections behaves.
 */
function closedRequest(
  socket: TLSSocket,
  request: StartTlsRequest,
): Promise<StartTlsResponse> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    socket.on("data", (chunk: Buffer) => {
      chunks.push(chunk);
    });
    socket.once("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      const [head = ""] = raw.split("\r\n\r\n");
      resolve({
        status: Number(head.split(" ")[1] ?? "0"),
        headers: {},
        body: raw,
      });
    });
    socket.once("error", reject);
    socket.write(
      `${request.method ?? "GET"} ${request.path} HTTP/1.1\r\n` +
        "host: 127.0.0.1\r\nconnection: close\r\ncontent-length: 0\r\n\r\n",
    );
  });
}

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

/** Resolves true when `closing` finished within `ms`, false when it is still pending. */
function closedWithin(closing: Promise<void>, ms: number): Promise<boolean> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      resolve(false);
    }, ms);
    void closing.then(() => {
      clearTimeout(timer);
      resolve(true);
    });
  });
}

describe("createTlsSideServerOptions", () => {
  it("states every timeout instead of inheriting the stdlib keep-alive", () => {
    const options = createTlsSideServerOptions();
    expect(options.keepAliveTimeout).toBe(
      DEFAULT_TLS_SIDE_KEEP_ALIVE_TIMEOUT_MS,
    );
    // The idle window of an upgraded connection has to outlast the budget the
    // plaintext stage allows for reaching the upgrade in the first place.
    expect(DEFAULT_TLS_SIDE_KEEP_ALIVE_TIMEOUT_MS).toBeGreaterThan(
      DEFAULT_PRE_UPGRADE_IDLE_TIMEOUT_MS,
    );
    // The header budget must not be the shorter of the two, or a client that is
    // merely slow to start a request is dropped before the idle window ends.
    expect(options.headersTimeout!).toBeGreaterThanOrEqual(
      options.keepAliveTimeout!,
    );
    expect(options.requestTimeout).toBeGreaterThan(0);
  });

  it("keeps the idle window above one second when asked for less", () => {
    const options = createTlsSideServerOptions({ keepAliveTimeoutMs: 1 });
    expect(options.keepAliveTimeout).toBe(1_000);
    expect(options.headersTimeout!).toBeGreaterThanOrEqual(
      options.keepAliveTimeout!,
    );
  });
});

describe("STARTTLS keep-alive", () => {
  it("serves a request that arrives after an idle gap longer than the stdlib keep-alive", async () => {
    const dir = await makeTempDir();
    const fixtures = await createTlsFixtures({ dir });
    const server = await startServer({ fixtures });

    const connection = await connectWithStartTls({
      port: server.port,
      ca: [fixtures.caCertPem],
    });

    const first = await connection.client.request({ path: "/state" });
    expect(first.status).toBe(200);

    // Longer than Node's 5s default: this is the gap between two agent turns,
    // and the connection has to survive it.
    await sleep(6_000);

    const second = await connection.client.request({ path: "/state" });
    expect(second.status).toBe(200);
    expect(JSON.parse(second.body)).toEqual({ handled: true });

    // Nothing on this connection was mistaken for a refused upgrade.
    expect(server.rejections).toEqual([]);

    connection.close();
    await server.close();
  }, 30_000);

  it("detaches the plaintext idle handler so a later timer cannot blame the upgrade", async () => {
    const dir = await makeTempDir();
    const fixtures = await createTlsFixtures({ dir });
    const server = await startServer({
      fixtures,
      preUpgradeIdleTimeoutMs: 300,
    });

    const connection = await connectWithStartTls({
      port: server.port,
      ca: [fixtures.caCertPem],
    });
    const first = await connection.client.request({ path: "/state" });
    expect(first.status).toBe(200);

    const [baseSocket] = server.accepted;
    expect(baseSocket).toBeDefined();
    // `socket.setTimeout(0)` only stops the timer. What has to be gone is the
    // listener, because a later phase arms this same idle timer again, and a
    // handler left behind would then destroy a connection that is already
    // serving traffic and log a finished handshake as a timed-out one.
    expect(baseSocket.listeners("timeout")).toEqual([]);

    // The upgraded connection keeps working on its own idle budget.
    const followUp = await connection.client.request({ path: "/state" });
    expect(followUp.status).toBe(200);
    expect(
      server.rejections.filter(
        (rejection) => rejection.detail === "idle-before-upgrade",
      ),
    ).toEqual([]);

    connection.close();
    await server.close();
  }, 20_000);

  it("reports an error on an established connection without blaming the handshake", async () => {
    const dir = await makeTempDir();
    const fixtures = await createTlsFixtures({ dir });
    const server = await startServer({ fixtures });

    const connection = await connectWithStartTls({
      port: server.port,
      ca: [fixtures.caCertPem],
    });
    const served = await connection.client.request({ path: "/state" });
    expect(served.status).toBe(200);

    const [upgradedSocket] = server.upgraded;
    expect(upgradedSocket).toBeDefined();
    // A peer that hangs up surfaces as an `error` on the socket the parser side
    // owns. That is a disconnect, not a failed upgrade.
    upgradedSocket.emit(
      "error",
      Object.assign(new Error("peer reset"), { code: "ECONNRESET" }),
    );
    await sleep(50);

    expect(server.rejections).toEqual([]);
    // The exact number of reports depends on how the teardown cascades; the
    // point is that the disconnect is recorded as a connection error and never
    // as a refused upgrade.
    expect(server.establishedErrors).toContain("ECONNRESET");

    connection.close();
    await server.close();
  }, 20_000);

  it("closes its listeners without waiting for the idle window", async () => {
    const dir = await makeTempDir();
    const fixtures = await createTlsFixtures({ dir });
    const server = await startServer({ fixtures });

    const connection = await connectWithStartTls({
      port: server.port,
      ca: [fixtures.caCertPem],
    });
    const served = await connection.client.request({ path: "/state" });
    expect(served.status).toBe(200);

    // The connection is left open and idle, exactly like an agent between two
    // turns. A shutdown must not wait for that window to pass.
    const closing = server.close();
    const closed = await closedWithin(closing, 2_000);
    connection.close();
    await closing;
    expect(closed).toBe(true);
  }, 20_000);

  it("serves 50 requests on 50 fresh connections closed by the client", async () => {
    const dir = await makeTempDir();
    const fixtures = await createTlsFixtures({ dir });
    const server = await startServer({ fixtures });

    for (let index = 0; index < 50; index += 1) {
      const connection = await connectWithStartTls({
        port: server.port,
        ca: [fixtures.caCertPem],
      });
      try {
        const response = await closedRequest(connection.tlsSocket, {
          path: "/state",
        });
        expect(response.status).toBe(200);
      } finally {
        connection.close();
      }
    }

    expect(server.rejections).toEqual([]);
    await server.close();
  }, 60_000);
});
