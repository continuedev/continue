// File name: serve.starttls.test.ts
// © 2026 Schwarzemona All rights reserved.
import express from "express";
import fs from "fs/promises";
import http from "http";
import net from "net";
import os from "os";
import path from "path";
import type { SecureContextOptions, TLSSocket } from "tls";
import tls from "tls";

import {
  connectWithStartTls,
  rawPlaintextRequest,
  type StartTlsRequest,
  type StartTlsResponse,
} from "../test-helpers/starttls-client.js";
import {
  createTlsFixtures,
  removeTlsFixtures,
  type TlsFixtureSet,
} from "../test-helpers/tls-fixtures.js";
import { applyServeHttpGuard, ServeConfigurationError } from "./serve.auth.js";
import {
  attachStartTlsUpgrade,
  createStartTlsGateHandler,
  createStartTlsListenerOptions,
  isTlsUpgradeRequest,
  readStartTlsFlag,
  requireStartTlsPaths,
  STARTTLS_UPGRADE_TOKEN,
  UPGRADE_REQUIRED_ERROR,
  type StartTlsRejectionReason,
} from "./serve.starttls.js";

/**
 * Unit coverage for the STARTTLS path, driven through the production wiring:
 * a plain listener that only grants the upgrade, a server-side `tls.TLSSocket`
 * wrap, and the dedicated parser-side `http.Server`. A real client performs the
 * 101 handshake, the TLS handshake and then ordinary HTTP/1.1.
 */

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "cn-starttls-unit-"));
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

interface StartTlsServerFixture {
  port: number;
  /** Requests the application actually handled (path per request). */
  handled: string[];
  rejections: StartTlsRejectionReason[];
  close: () => Promise<void>;
}

interface StartTlsServerOptions {
  fixtures: TlsFixtureSet;
  apiKey?: string | null;
  handshakeTimeoutMs?: number;
  preUpgradeIdleTimeoutMs?: number;
  /** Swappable so a certificate reload can be observed without a restart. */
  getServerOptions?: () => SecureContextOptions;
}

/**
 * Builds the same two-server shape `serve.ts` builds: a plain listener with the
 * gate handler, plus a never-listening parser-side server holding the app.
 */
async function startStartTlsServer(
  options: StartTlsServerOptions,
): Promise<StartTlsServerFixture> {
  const handled: string[] = [];
  const rejections: StartTlsRejectionReason[] = [];

  const app = express();
  applyServeHttpGuard(app, {
    apiKey: options.apiKey === undefined ? null : options.apiKey,
  });
  app.get("/state", (_req, res) => {
    res.json({ handled: true });
  });
  app.post("/message", (_req, res) => {
    res.json({ queued: true });
  });
  app.get("/health", (_req, res) => {
    res.json({ ok: true });
  });

  const tlsSideServer = http.createServer(app);
  const plainServer = http.createServer(
    createStartTlsListenerOptions(options.preUpgradeIdleTimeoutMs),
    createStartTlsGateHandler(({ method, path: requestPath }) =>
      handled.push(`refused ${method} ${requestPath}`),
    ),
  );

  const handle = attachStartTlsUpgrade({
    plainServer,
    tlsSideServer,
    getServerOptions:
      options.getServerOptions ??
      (() => ({
        key: options.fixtures.serverKeyPem,
        cert: options.fixtures.serverCertPem,
      })),
    handshakeTimeoutMs: options.handshakeTimeoutMs,
    preUpgradeIdleTimeoutMs: options.preUpgradeIdleTimeoutMs,
    onRejected: ({ reason }) => {
      rejections.push(reason);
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
    handled,
    rejections,
    close: async () => {
      handle.close();
      plainServer.closeAllConnections?.();
      tlsSideServer.closeAllConnections?.();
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

interface UpgradedConnection {
  tlsSocket: TLSSocket;
  request: (options: StartTlsRequest) => Promise<StartTlsResponse>;
  close: () => void;
}

/**
 * Wrappers around the shared STARTTLS client (`src/test-helpers/starttls-client.ts`)
 * so the unit and e2e suites drive the handshake the same way. The stdlib client
 * cannot be pointed at a socket whose TLS handshake already happened, so the
 * client drives HTTP/1.1 framing by hand - which also proves the server really
 * speaks HTTP/1.1 after the upgrade.
 */
async function upgradeConnection(
  port: number,
  ca: string[],
  upgradeToken?: string,
): Promise<UpgradedConnection> {
  const upgraded = await connectWithStartTls({ port, ca, upgradeToken });
  return {
    tlsSocket: upgraded.tlsSocket,
    request: (options) => upgraded.client.request(options),
    close: upgraded.close,
  };
}

/** Sends a raw plaintext request and returns the first bytes of the response. */
function rawRequest(port: number, payload: string): Promise<string> {
  return rawPlaintextRequest({ port, payload });
}

describe("readStartTlsFlag", () => {
  it("reads the flag first and then the environment variable", () => {
    expect(readStartTlsFlag({ starttls: true }, {})).toBe(true);
    expect(readStartTlsFlag({}, { CONTINUE_SERVE_STARTTLS: "1" })).toBe(true);
    expect(readStartTlsFlag({}, { CONTINUE_SERVE_STARTTLS: "false" })).toBe(
      false,
    );
    expect(
      readStartTlsFlag({ starttls: false }, { CONTINUE_SERVE_STARTTLS: "1" }),
    ).toBe(true);
    expect(readStartTlsFlag({}, {})).toBe(false);
  });
});

describe("requireStartTlsPaths", () => {
  it("refuses to start without a certificate and key pair", () => {
    expect(() => requireStartTlsPaths(null)).toThrow(ServeConfigurationError);
    expect(() => requireStartTlsPaths(null)).toThrow(/--tls-cert/);
    expect(() => requireStartTlsPaths(null)).toThrow(
      /does not fall back to serving plain HTTP/,
    );
  });

  it("passes a configured pair through", () => {
    const paths = { certPath: "server.crt", keyPath: "server.key" };
    expect(requireStartTlsPaths(paths)).toEqual(paths);
  });
});

describe("isTlsUpgradeRequest", () => {
  it("accepts only the TLS upgrade token", () => {
    const make = (upgrade?: string) =>
      ({ headers: upgrade === undefined ? {} : { upgrade } }) as never;

    expect(isTlsUpgradeRequest(make("TLS/1.2"))).toBe(true);
    expect(isTlsUpgradeRequest(make("tls/1.2"))).toBe(true);
    expect(isTlsUpgradeRequest(make(" TLS/1.2 "))).toBe(true);
    expect(isTlsUpgradeRequest(make("websocket"))).toBe(false);
    expect(isTlsUpgradeRequest(make("TLS/1.1"))).toBe(false);
    expect(isTlsUpgradeRequest(make())).toBe(false);
  });
});

describe("STARTTLS upgrade", () => {
  it("answers 101, completes TLS on the same socket and serves GET /health", async () => {
    const dir = await makeTempDir();
    const fixtures = await createTlsFixtures({ dir });
    const server = await startStartTlsServer({ fixtures });

    const connection = await upgradeConnection(server.port, [
      fixtures.caCertPem,
    ]);
    expect(connection.tlsSocket.getProtocol()).toMatch(/^TLSv1\.[23]$/);
    expect(connection.tlsSocket.alpnProtocol).toBe("http/1.1");
    expect(connection.tlsSocket.authorized).toBe(true);

    const health = await connection.request({ path: "/health" });
    expect(health.status).toBe(200);
    expect(JSON.parse(health.body)).toEqual({ ok: true });
    connection.close();

    await server.close();
  });

  it("refuses a plaintext request with 426 and never runs the application", async () => {
    const dir = await makeTempDir();
    const fixtures = await createTlsFixtures({ dir });
    const server = await startStartTlsServer({ fixtures });

    const response = await rawRequest(
      server.port,
      "GET /state HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n",
    );
    expect(response).toContain("426 Upgrade Required");
    expect(
      JSON.parse(response.slice(response.indexOf("\r\n\r\n") + 4)),
    ).toEqual({
      error: UPGRADE_REQUIRED_ERROR,
    });
    // The gate counts refusals; the application itself was never reached.
    expect(server.handled).toEqual(["refused GET /state"]);

    await server.close();
  });

  it("does not queue a plaintext POST /message", async () => {
    const dir = await makeTempDir();
    const fixtures = await createTlsFixtures({ dir });
    const server = await startStartTlsServer({ fixtures });

    const response = await rawRequest(
      server.port,
      'POST /message HTTP/1.1\r\nHost: 127.0.0.1\r\ncontent-type: application/json\r\ncontent-length: 21\r\n\r\n{"message":"plaintext"}',
    );
    expect(response).toContain("426 Upgrade Required");
    expect(response).not.toContain("queued");
    expect(server.handled).toEqual(["refused POST /message"]);

    await server.close();
  });

  it("rejects an upgrade that is not the TLS token, and keeps no TLS session", async () => {
    const dir = await makeTempDir();
    const fixtures = await createTlsFixtures({ dir });
    const server = await startStartTlsServer({ fixtures });

    await expect(
      upgradeConnection(server.port, [fixtures.caCertPem], "websocket"),
    ).rejects.toThrow(/expected an upgrade, got status 426/);
    expect(server.rejections).toEqual(["not-tls-upgrade"]);

    await server.close();
  });

  it("keeps the bearer gate in force after the upgrade", async () => {
    const dir = await makeTempDir();
    const fixtures = await createTlsFixtures({ dir });
    const server = await startStartTlsServer({
      fixtures,
      apiKey: "unit-key-123",
    });

    const connection = await upgradeConnection(server.port, [
      fixtures.caCertPem,
    ]);

    const anonymous = await connection.request({ path: "/state" });
    expect(anonymous.status).toBe(401);

    const authorized = await connection.request({
      path: "/state",
      headers: { Authorization: "Bearer unit-key-123" },
    });
    expect(authorized.status).toBe(200);
    expect(JSON.parse(authorized.body)).toEqual({ handled: true });

    connection.close();
    await server.close();
  });

  it("serves several keep-alive requests over one upgraded connection", async () => {
    const dir = await makeTempDir();
    const fixtures = await createTlsFixtures({ dir });
    const server = await startStartTlsServer({ fixtures });

    const connection = await upgradeConnection(server.port, [
      fixtures.caCertPem,
    ]);
    const first = await connection.request({ path: "/health" });
    const second = await connection.request({ path: "/health" });
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    // One TLS session for both requests: the socket is still the upgraded one.
    expect(first.headers.connection ?? "keep-alive").not.toBe("close");

    connection.close();
    await server.close();
  });

  it("closes a handshake that never completes", async () => {
    const dir = await makeTempDir();
    const fixtures = await createTlsFixtures({ dir });
    const server = await startStartTlsServer({
      fixtures,
      handshakeTimeoutMs: 300,
    });

    // The client asks for the upgrade and then says nothing, so the server's own
    // handshake timer has to clean the socket up.
    const closedEarly = await new Promise<boolean>((resolve, reject) => {
      const req = http.request(
        {
          host: "127.0.0.1",
          port: server.port,
          path: "/health",
          headers: { Connection: "Upgrade", Upgrade: STARTTLS_UPGRADE_TOKEN },
        },
        (res) => {
          res.resume();
          reject(new Error(`expected an upgrade, got ${res.statusCode}`));
        },
      );
      req.on("upgrade", (res, socket) => {
        expect(res.statusCode).toBe(101);
        socket.resume();
        socket.on("close", () => {
          resolve(true);
        });
        setTimeout(() => {
          socket.destroy();
          resolve(false);
        }, 3000);
      });
      req.on("error", () => {
        resolve(true);
      });
      req.end();
    });

    expect(closedEarly).toBe(true);
    expect(server.rejections).toContain("handshake-timeout");

    await server.close();
  });

  it("drops a plain connection that never sends an upgrade request", async () => {
    const dir = await makeTempDir();
    const fixtures = await createTlsFixtures({ dir });
    const server = await startStartTlsServer({
      fixtures,
      preUpgradeIdleTimeoutMs: 200,
    });

    const closed = await new Promise<boolean>((resolve) => {
      const socket = net.connect(server.port, "127.0.0.1", () => {
        socket.on("close", () => {
          resolve(true);
        });
        setTimeout(() => {
          resolve(false);
        }, 3000);
      });
      socket.on("error", () => {
        // A destroyed socket can surface ECONNRESET before close.
      });
    });

    expect(closed).toBe(true);
    expect(server.rejections).toContain("handshake-timeout");

    await server.close();
  });

  it("refuses a TLS version below the floor", async () => {
    const dir = await makeTempDir();
    const fixtures = await createTlsFixtures({ dir });
    const server = await startStartTlsServer({ fixtures });

    const rejected = await new Promise<boolean>((resolve) => {
      const req = http.request(
        {
          host: "127.0.0.1",
          port: server.port,
          path: "/health",
          headers: { Connection: "Upgrade", Upgrade: STARTTLS_UPGRADE_TOKEN },
        },
        (res) => {
          res.resume();
          resolve(false);
        },
      );
      req.on("upgrade", (res, socket) => {
        expect(res.statusCode).toBe(101);
        const client = tls.connect(
          {
            socket,
            ca: [fixtures.caCertPem],
            servername: "localhost",
            minVersion: "TLSv1.1",
            maxVersion: "TLSv1.1",
          },
          () => {
            client.destroy();
            resolve(false);
          },
        );
        client.on("error", () => {
          resolve(true);
        });
      });
      req.on("error", () => {
        resolve(true);
      });
      req.end();
    });

    expect(rejected).toBe(true);

    await server.close();
  });

  it("uses the reloaded certificate for the next handshake", async () => {
    const dir = await makeTempDir();
    const fixtures = await createTlsFixtures({ dir });
    const replacement = await createTlsFixtures({ dir: await makeTempDir() });

    let current: SecureContextOptions = {
      key: fixtures.serverKeyPem,
      cert: fixtures.serverCertPem,
    };
    const server = await startStartTlsServer({
      fixtures,
      getServerOptions: () => current,
    });

    const before = await upgradeConnection(server.port, [fixtures.caCertPem]);
    const beforeFingerprint =
      before.tlsSocket.getPeerCertificate(true).fingerprint256 ?? "";
    before.close();

    // Swap the options the way the certificate watcher does, then reconnect.
    current = {
      key: replacement.serverKeyPem,
      cert: replacement.serverCertPem,
    };

    const after = await upgradeConnection(server.port, [replacement.caCertPem]);
    const afterFingerprint =
      after.tlsSocket.getPeerCertificate(true).fingerprint256 ?? "";
    after.close();

    expect(beforeFingerprint).not.toBe("");
    expect(afterFingerprint).not.toBe(beforeFingerprint);

    await server.close();
  });
});
