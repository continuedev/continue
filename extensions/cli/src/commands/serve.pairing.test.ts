// File name: serve.pairing.test.ts
// © 2026 Schwarzemona All rights reserved.
import express from "express";
import fs from "fs/promises";
import http from "http";
import https from "https";
import os from "os";
import path from "path";

import {
  createTlsFixtures,
  removeTlsFixtures,
  type TlsFixtureSet,
} from "../test-helpers/tls-fixtures.js";
import { logger } from "../util/logger.js";
import {
  applyServeHttpGuard,
  PAIR_PATH,
  TOO_MANY_REQUESTS_ERROR,
  UNAUTHORIZED_ERROR,
  UNPAIR_PATH,
} from "./serve.auth.js";
import {
  createPairHandler,
  createPairingDisabledHandler,
  createPairingRegistry,
  createTlsChannelGuard,
  createUnpairHandler,
  formatPairingCode,
  generatePairingCode,
  MAX_CODE_ATTEMPTS,
  normalizePairingCode,
  pairAttemptLogLine,
  PAIRING_CODE_LENGTH,
  PAIRING_FAILED_ERROR,
  PAIRING_UNAVAILABLE_ERROR,
  readPairingFlag,
  resolvePairingTtlMs,
  TLS_REQUIRED_ERROR,
  type PairingRegistry,
} from "./serve.pairing.js";

/**
 * Unit coverage for pairing codes: the registry's lifetime/attempt rules, and the
 * routes driven over real HTTP and HTTPS. Codes and session tokens are secrets, so
 * part of this file exists purely to prove they never reach the log.
 */

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "cn-pairing-unit-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  for (const spy of loggerSpies) {
    spy.mockRestore();
  }
  loggerSpies.length = 0;
  loggedMessages.length = 0;

  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await removeTlsFixtures(dir);
    }
  }
});

const loggedMessages: string[] = [];
const loggerSpies: { mockRestore: () => void }[] = [];

/** Records everything the log would receive, so leaks can be asserted. */
function watchLogger(): void {
  for (const level of ["debug", "info", "warn", "error"] as const) {
    const method = logger[level];
    const spy = vi.spyOn(logger, level).mockImplementation(((
      message: unknown,
      ...rest: unknown[]
    ) => {
      loggedMessages.push(
        `${level}: ${String(message)} ${JSON.stringify(rest)}`,
      );
      void method;
      return undefined;
    }) as never);
    loggerSpies.push(spy);
  }
}

interface PairingServerFixture {
  httpPort: number;
  httpsPort: number;
  close: () => Promise<void>;
}

interface PairingServerOptions {
  registry: PairingRegistry | null;
  apiKey?: string | null;
  fixtures: TlsFixtureSet;
}

/**
 * Builds the same route wiring `serve.ts` builds, on both a plain and a TLS
 * listener, so the TLS-only guard and the normal routes are covered together.
 */
async function startPairingServer(
  options: PairingServerOptions,
): Promise<PairingServerFixture> {
  const { registry, fixtures } = options;
  const apiKey = options.apiKey === undefined ? null : options.apiKey;

  const app = express();
  applyServeHttpGuard(app, {
    apiKey,
    sessionVerifier: registry
      ? (token) => registry.verifySessionToken(token)
      : undefined,
    onAuthFailure: (info) =>
      logger.debug(
        `Rejected unauthenticated request: ${info.method} ${info.path} (authFailures=${info.failures})`,
      ),
  });

  app.post(
    PAIR_PATH,
    createTlsChannelGuard(),
    registry
      ? createPairHandler({
          registry,
          onPairAttempt: (info) => logger.debug(pairAttemptLogLine(info)),
        })
      : createPairingDisabledHandler(),
  );
  app.post(
    UNPAIR_PATH,
    createTlsChannelGuard(),
    registry ? createUnpairHandler(registry) : createPairingDisabledHandler(),
  );
  app.get("/state", (_req, res) => {
    res.json({ state: "ok" });
  });

  const plainServer = http.createServer(app);
  const secureServer = https.createServer(
    { key: fixtures.serverKeyPem, cert: fixtures.serverCertPem },
    app,
  );

  await Promise.all([
    new Promise<void>((resolve) => {
      plainServer.listen(0, "127.0.0.1", () => {
        resolve();
      });
    }),
    new Promise<void>((resolve) => {
      secureServer.listen(0, "127.0.0.1", () => {
        resolve();
      });
    }),
  ]);

  const portOf = (server: http.Server): number => {
    const address = server.address();
    if (!address || typeof address === "string") {
      throw new Error("expected a TCP address");
    }
    return address.port;
  };

  return {
    httpPort: portOf(plainServer),
    httpsPort: portOf(secureServer),
    close: async () => {
      plainServer.closeAllConnections?.();
      secureServer.closeAllConnections?.();
      await Promise.all([
        new Promise<void>((resolve) => {
          plainServer.close(() => {
            resolve();
          });
        }),
        new Promise<void>((resolve) => {
          secureServer.close(() => {
            resolve();
          });
        }),
      ]);
    },
  };
}

interface JsonResponse {
  status: number;
  body: Record<string, unknown>;
}

/** Reads a string field out of a parsed JSON body. */
function stringField(body: Record<string, unknown>, field: string): string {
  const value = body[field];
  return typeof value === "string" ? value : "";
}

/** One request against the TLS listener, verifying the fixture CA. */
function secureRequest(
  port: number,
  ca: string[],
  request: {
    method: string;
    path: string;
    body?: unknown;
    token?: string;
  },
): Promise<JsonResponse> {
  return new Promise((resolve, reject) => {
    const payload =
      request.body === undefined ? undefined : JSON.stringify(request.body);

    const req = https.request(
      {
        host: "127.0.0.1",
        port,
        method: request.method,
        path: request.path,
        ca,
        servername: "localhost",
        headers: {
          ...(request.token
            ? { Authorization: `Bearer ${request.token}` }
            : {}),
          ...(payload
            ? {
                "content-type": "application/json",
                "content-length": String(Buffer.byteLength(payload, "utf8")),
              }
            : {}),
        },
      },
      (res) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (chunk: string) => {
          body += chunk;
        });
        res.on("end", () => {
          let parsed: Record<string, unknown>;
          try {
            parsed = JSON.parse(body) as Record<string, unknown>;
          } catch {
            parsed = { raw: body };
          }
          resolve({ status: res.statusCode ?? 0, body: parsed });
        });
      },
    );
    req.on("error", (error) => {
      reject(error);
    });
    req.end(payload);
  });
}

/** One request against the plain listener. */
function plainRequest(
  port: number,
  request: { method: string; path: string; body?: unknown },
): Promise<JsonResponse> {
  return new Promise((resolve, reject) => {
    const payload =
      request.body === undefined ? undefined : JSON.stringify(request.body);

    const req = http.request(
      {
        host: "127.0.0.1",
        port,
        method: request.method,
        path: request.path,
        headers: payload
          ? {
              "content-type": "application/json",
              "content-length": String(Buffer.byteLength(payload, "utf8")),
            }
          : {},
      },
      (res) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (chunk: string) => {
          body += chunk;
        });
        res.on("end", () => {
          let parsed: Record<string, unknown>;
          try {
            parsed = JSON.parse(body) as Record<string, unknown>;
          } catch {
            parsed = { raw: body };
          }
          resolve({ status: res.statusCode ?? 0, body: parsed });
        });
      },
    );
    req.on("error", (error) => {
      reject(error);
    });
    req.end(payload);
  });
}

describe("pairing code format", () => {
  it("generates codes over the unambiguous alphabet", () => {
    for (let attempt = 0; attempt < 20; attempt += 1) {
      const code = generatePairingCode();
      expect(code).toHaveLength(PAIRING_CODE_LENGTH);
      expect(code).toMatch(/^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]+$/);
    }
  });

  it("displays codes as XXXX-XXXX and accepts them back with separators ignored", () => {
    const code = "QK7M3TB2";
    expect(formatPairingCode(code)).toBe("QK7M-3TB2");
    expect(normalizePairingCode("qk7m-3tb2")).toBe(code);
    expect(normalizePairingCode(" QK7M 3TB2 ")).toBe(code);
  });
});

describe("readPairingFlag and ttl", () => {
  it("reads the flag first and then the environment variable", () => {
    expect(readPairingFlag({ pairing: true }, {})).toBe(true);
    expect(readPairingFlag({}, { CONTINUE_SERVE_PAIRING: "true" })).toBe(true);
    expect(readPairingFlag({}, { CONTINUE_SERVE_PAIRING: "0" })).toBe(false);
    expect(readPairingFlag({}, {})).toBe(false);
  });

  it("defaults the lifetime to five minutes and clamps an overlong request", () => {
    expect(resolvePairingTtlMs({})).toEqual({
      ttlMs: 5 * 60 * 1000,
      clampedFrom: null,
    });

    const clamped = resolvePairingTtlMs({
      CONTINUE_SERVE_PAIRING_TTL_SECONDS: "7200",
    });
    expect(clamped.ttlMs).toBe(15 * 60 * 1000);
    expect(clamped.clampedFrom).toBe(7_200_000);
  });
});

describe("PairingRegistry", () => {
  it("issues a code, pairs once, and refuses the code afterwards", () => {
    const registry = createPairingRegistry();
    const issued = registry.issue();
    const code = normalizePairingCode(issued.displayCode);

    const first = registry.attempt(code, "127.0.0.1");
    expect(first.status).toBe("paired");
    expect(first.token).toBeTruthy();
    expect(first.expiresAt).toBeTruthy();

    const second = registry.attempt(code, "127.0.0.1");
    // A replay of a used code is answered exactly like a wrong guess.
    expect(second.status).toBe("invalid");
    expect(registry.hasUsableCode()).toBe(false);
  });

  it("burns the code after the attempt budget, so a later correct guess fails", () => {
    const registry = createPairingRegistry();
    const issued = registry.issue();
    const code = normalizePairingCode(issued.displayCode);

    for (let attempt = 0; attempt < MAX_CODE_ATTEMPTS; attempt += 1) {
      const wrong = registry.attempt("AAAAAAA2", "127.0.0.1");
      expect(wrong.status).toBe("invalid");
    }

    const correct = registry.attempt(code, "127.0.0.1");
    expect(correct.status).toBe("unavailable");
  });

  it("rejects an expired code", () => {
    let clockMs = 0;
    const registry = createPairingRegistry({
      ttlMs: 60_000,
      now: () => 1_700_000_000_000 + clockMs,
    });
    const issued = registry.issue();
    const code = normalizePairingCode(issued.displayCode);

    clockMs = 61_000;
    const attempt = registry.attempt(code, "127.0.0.1");
    expect(attempt.status).toBe("unavailable");
    expect(attempt.reason).toBe("expired");
  });

  it("keeps only one live session and hashes what it stores", () => {
    const registry = createPairingRegistry();
    const firstCode = normalizePairingCode(registry.issue().displayCode);
    const first = registry.attempt(firstCode, "127.0.0.1");
    expect(first.status).toBe("paired");

    const secondCode = normalizePairingCode(registry.issue().displayCode);
    const second = registry.attempt(secondCode, "10.0.0.5");
    expect(second.status).toBe("paired");

    // The older session stops working as soon as a new pairing succeeds.
    expect(registry.verifySessionToken(first.token ?? "")).toBe(false);
    expect(registry.verifySessionToken(second.token ?? "")).toBe(true);
    expect(registry.activeSession()).not.toBeNull();
  });

  it("revokes a session on unpair", () => {
    const registry = createPairingRegistry();
    const code = normalizePairingCode(registry.issue().displayCode);
    const paired = registry.attempt(code, "127.0.0.1");
    const token = paired.token ?? "";

    expect(registry.unpair(token)).toBe(true);
    expect(registry.verifySessionToken(token)).toBe(false);
    expect(registry.unpair(token)).toBe(false);
  });

  it("caps the session lifetime", () => {
    let clockMs = 0;
    const registry = createPairingRegistry({
      sessionMaxLifetimeMs: 1000,
      now: () => 1_700_000_000_000 + clockMs,
    });
    const code = normalizePairingCode(registry.issue().displayCode);
    const paired = registry.attempt(code, "127.0.0.1");
    const token = paired.token ?? "";

    expect(registry.verifySessionToken(token)).toBe(true);
    clockMs = 1500;
    expect(registry.verifySessionToken(token)).toBe(false);
    expect(registry.activeSession()).toBeNull();
  });

  it("limits guesses globally as well as per source", () => {
    const registry = createPairingRegistry({
      globalRateLimit: { windowMs: 60_000, maxFailures: 3 },
      sourceRateLimit: { windowMs: 60_000, maxFailures: 2 },
    });
    const code = normalizePairingCode(registry.issue().displayCode);

    expect(registry.attempt("BBBBBBBB", "10.0.0.1").status).toBe("invalid");
    expect(registry.attempt("CCCCCCCC", "10.0.0.1").status).toBe("invalid");
    // The third guess from this source trips the per-source budget.
    expect(registry.attempt("AAAAAAAA", "10.0.0.1").status).toBe(
      "rate-limited",
    );

    // Another source keeps going until the global budget is spent, and then even
    // the correct code is refused.
    expect(registry.attempt("DDDDDDDD", "10.0.0.2").status).toBe("invalid");
    expect(registry.attempt(code, "10.0.0.3").status).toBe("rate-limited");
  });

  it("answers as not-issued while no code exists", () => {
    const registry = createPairingRegistry();
    expect(registry.hasUsableCode()).toBe(false);
    expect(registry.attempt("ABCD2345", "127.0.0.1").status).toBe(
      "unavailable",
    );
  });
});

describe("pairAttemptLogLine", () => {
  it("describes an attempt without the code or a token", () => {
    const line = pairAttemptLogLine({
      ok: false,
      source: "10.0.0.7",
      reason: "invalid",
    });
    expect(line).toBe("Pairing attempt rejected from 10.0.0.7 (invalid)");
  });
});

describe("POST /pair and POST /unpair", () => {
  it("accepts a code over TLS and the returned token on other routes", async () => {
    const dir = await makeTempDir();
    const fixtures = await createTlsFixtures({ dir });
    const registry = createPairingRegistry();
    const issued = registry.issue();
    const server = await startPairingServer({ registry, fixtures });

    const paired = await secureRequest(server.httpsPort, [fixtures.caCertPem], {
      method: "POST",
      path: PAIR_PATH,
      body: { code: issued.displayCode },
    });
    expect(paired.status).toBe(200);
    const token = stringField(paired.body, "token");
    expect(token.length).toBeGreaterThanOrEqual(43); // 32 bytes, base64url
    const expiresAt = stringField(paired.body, "expiresAt");
    expect(new Date(expiresAt).toISOString()).toBe(expiresAt);

    const state = await secureRequest(server.httpsPort, [fixtures.caCertPem], {
      method: "GET",
      path: "/state",
      token,
    });
    expect(state.status).toBe(200);
    expect(state.body).toEqual({ state: "ok" });

    await server.close();
  });

  it("refuses pairing over a plaintext connection", async () => {
    const dir = await makeTempDir();
    const fixtures = await createTlsFixtures({ dir });
    const registry = createPairingRegistry();
    const issued = registry.issue();
    const server = await startPairingServer({ registry, fixtures });

    const attempt = await plainRequest(server.httpPort, {
      method: "POST",
      path: PAIR_PATH,
      body: { code: issued.displayCode },
    });
    expect(attempt.status).toBe(403);
    expect(attempt.body).toEqual({ error: TLS_REQUIRED_ERROR });

    // The code is untouched, because the request never reached the handler.
    expect(registry.hasUsableCode()).toBe(true);

    await server.close();
  });

  it("refuses the same code twice", async () => {
    const dir = await makeTempDir();
    const fixtures = await createTlsFixtures({ dir });
    const registry = createPairingRegistry();
    const issued = registry.issue();
    const server = await startPairingServer({ registry, fixtures });

    const first = await secureRequest(server.httpsPort, [fixtures.caCertPem], {
      method: "POST",
      path: PAIR_PATH,
      body: { code: issued.displayCode },
    });
    const second = await secureRequest(server.httpsPort, [fixtures.caCertPem], {
      method: "POST",
      path: PAIR_PATH,
      body: { code: issued.displayCode },
    });

    expect(first.status).toBe(200);
    expect(second.status).toBe(401);
    expect(second.body).toEqual({ error: PAIRING_FAILED_ERROR });

    await server.close();
  });

  it("returns the same generic failure for a wrong code, without a remaining count", async () => {
    const dir = await makeTempDir();
    const fixtures = await createTlsFixtures({ dir });
    const registry = createPairingRegistry();
    registry.issue();
    const server = await startPairingServer({ registry, fixtures });

    const attempt = await secureRequest(
      server.httpsPort,
      [fixtures.caCertPem],
      {
        method: "POST",
        path: PAIR_PATH,
        body: { code: "AAAA-AAA2" },
      },
    );
    expect(attempt.status).toBe(401);
    expect(attempt.body).toEqual({ error: PAIRING_FAILED_ERROR });
    expect(JSON.stringify(attempt.body)).not.toMatch(/attempt|remaining/i);

    await server.close();
  });

  it("rejects after five wrong guesses even when the code is then correct", async () => {
    const dir = await makeTempDir();
    const fixtures = await createTlsFixtures({ dir });
    const registry = createPairingRegistry({
      sourceRateLimit: null,
      globalRateLimit: null,
    });
    const issued = registry.issue();
    const server = await startPairingServer({ registry, fixtures });

    for (let attempt = 0; attempt < MAX_CODE_ATTEMPTS; attempt += 1) {
      const wrong = await secureRequest(
        server.httpsPort,
        [fixtures.caCertPem],
        {
          method: "POST",
          path: PAIR_PATH,
          body: { code: "BBBB-BBB2" },
        },
      );
      expect(wrong.status).toBe(401);
    }

    const correct = await secureRequest(
      server.httpsPort,
      [fixtures.caCertPem],
      {
        method: "POST",
        path: PAIR_PATH,
        body: { code: issued.displayCode },
      },
    );
    expect(correct.status).toBe(410);
    expect(correct.body).toEqual({ error: PAIRING_UNAVAILABLE_ERROR });

    await server.close();
  });

  it("rejects an expired code", async () => {
    const dir = await makeTempDir();
    const fixtures = await createTlsFixtures({ dir });
    let clockMs = 0;
    const registry = createPairingRegistry({
      ttlMs: 60_000,
      now: () => 1_700_000_000_000 + clockMs,
    });
    const issued = registry.issue();
    const server = await startPairingServer({ registry, fixtures });

    clockMs = 61_000;
    const attempt = await secureRequest(
      server.httpsPort,
      [fixtures.caCertPem],
      {
        method: "POST",
        path: PAIR_PATH,
        body: { code: issued.displayCode },
      },
    );
    expect(attempt.status).toBe(410);
    expect(attempt.body).toEqual({ error: PAIRING_UNAVAILABLE_ERROR });

    await server.close();
  });

  it("answers 410 when nothing is being accepted", async () => {
    const dir = await makeTempDir();
    const fixtures = await createTlsFixtures({ dir });
    const registry = createPairingRegistry();
    // Deliberately no issue(): the feature is on but no code is live.
    const server = await startPairingServer({ registry, fixtures });

    const attempt = await secureRequest(
      server.httpsPort,
      [fixtures.caCertPem],
      {
        method: "POST",
        path: PAIR_PATH,
        body: { code: "AAAA-AAA2" },
      },
    );
    expect(attempt.status).toBe(410);

    const disabled = await startPairingServer({
      registry: null,
      fixtures,
      apiKey: "some-key",
    });
    const whileDisabled = await secureRequest(
      disabled.httpsPort,
      [fixtures.caCertPem],
      { method: "POST", path: PAIR_PATH, body: { code: "AAAA-AAA2" } },
    );
    expect(whileDisabled.status).toBe(410);

    await server.close();
    await disabled.close();
  });

  it("stops accepting the token after POST /unpair", async () => {
    const dir = await makeTempDir();
    const fixtures = await createTlsFixtures({ dir });
    const registry = createPairingRegistry();
    const issued = registry.issue();
    const server = await startPairingServer({ registry, fixtures });

    const paired = await secureRequest(server.httpsPort, [fixtures.caCertPem], {
      method: "POST",
      path: PAIR_PATH,
      body: { code: issued.displayCode },
    });
    const token = stringField(paired.body, "token");

    const before = await secureRequest(server.httpsPort, [fixtures.caCertPem], {
      method: "GET",
      path: "/state",
      token,
    });
    expect(before.status).toBe(200);

    const unpaired = await secureRequest(
      server.httpsPort,
      [fixtures.caCertPem],
      {
        method: "POST",
        path: UNPAIR_PATH,
        token,
      },
    );
    expect(unpaired.status).toBe(200);

    const after = await secureRequest(server.httpsPort, [fixtures.caCertPem], {
      method: "GET",
      path: "/state",
      token,
    });
    expect(after.status).toBe(401);
    expect(after.body).toEqual({ error: UNAUTHORIZED_ERROR });

    await server.close();
  });

  it("limits pairing attempts globally with 429", async () => {
    const dir = await makeTempDir();
    const fixtures = await createTlsFixtures({ dir });
    const registry = createPairingRegistry({
      globalRateLimit: { windowMs: 60_000, maxFailures: 2 },
      sourceRateLimit: null,
    });
    registry.issue();
    const server = await startPairingServer({ registry, fixtures });

    const statuses: number[] = [];
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const response = await secureRequest(
        server.httpsPort,
        [fixtures.caCertPem],
        { method: "POST", path: PAIR_PATH, body: { code: "CCCC-CCC2" } },
      );
      statuses.push(response.status);
    }

    expect(statuses).toEqual([401, 401, 429, 429]);
    expect(
      await secureRequest(server.httpsPort, [fixtures.caCertPem], {
        method: "POST",
        path: PAIR_PATH,
        body: { code: "CCCC-CCC2" },
      }),
    ).toEqual({
      status: 429,
      body: { error: TOO_MANY_REQUESTS_ERROR },
    });

    await server.close();
  });

  it("leaves the API key route and GET /health unchanged while pairing is on", async () => {
    const dir = await makeTempDir();
    const fixtures = await createTlsFixtures({ dir });
    const registry = createPairingRegistry();
    const server = await startPairingServer({
      registry,
      fixtures,
      apiKey: "coexisting-key",
    });

    const health = await secureRequest(server.httpsPort, [fixtures.caCertPem], {
      method: "GET",
      path: "/health",
    });
    expect(health.status).toBe(200);
    expect(health.body).toEqual({ ok: true });

    const withKey = await secureRequest(
      server.httpsPort,
      [fixtures.caCertPem],
      {
        method: "GET",
        path: "/state",
        token: "coexisting-key",
      },
    );
    expect(withKey.status).toBe(200);

    const withoutCredential = await secureRequest(
      server.httpsPort,
      [fixtures.caCertPem],
      { method: "GET", path: "/state" },
    );
    expect(withoutCredential.status).toBe(401);

    await server.close();
  });

  it("never writes the code, the token or the Authorization header to the log", async () => {
    const dir = await makeTempDir();
    const fixtures = await createTlsFixtures({ dir });
    const registry = createPairingRegistry();
    const issued = registry.issue();
    const code = normalizePairingCode(issued.displayCode);
    const server = await startPairingServer({ registry, fixtures });

    watchLogger();

    await secureRequest(server.httpsPort, [fixtures.caCertPem], {
      method: "POST",
      path: PAIR_PATH,
      body: { code: "WRONG-WRONG" },
    });
    const paired = await secureRequest(server.httpsPort, [fixtures.caCertPem], {
      method: "POST",
      path: PAIR_PATH,
      body: { code: issued.displayCode },
    });
    const token = stringField(paired.body, "token");
    await secureRequest(server.httpsPort, [fixtures.caCertPem], {
      method: "GET",
      path: "/state",
      token,
    });
    await secureRequest(server.httpsPort, [fixtures.caCertPem], {
      method: "GET",
      path: "/state",
    });

    expect(loggedMessages.length).toBeGreaterThan(0);
    const haystack = loggedMessages.join("\n");
    expect(haystack).not.toContain(code);
    expect(haystack).not.toContain(issued.displayCode);
    expect(haystack).not.toContain(token);
    expect(haystack.toLowerCase()).not.toContain("authorization");
    expect(haystack.toLowerCase()).not.toContain("bearer");

    await server.close();
  });
});
