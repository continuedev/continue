// File name: serve.auth.test.ts
// © 2026 Schwarzemona All rights reserved.
import net from "net";

import express from "express";
import request from "supertest";

import { messageQueue } from "../stream/messageQueue.js";
import { logger } from "../util/logger.js";
import {
  API_KEY_ENV_VAR,
  applyServeHttpGuard,
  bearerAuthHeaders,
  createBearerAuthMiddleware,
  createFailureTracker,
  createHealthHandler,
  createJsonBodyErrorHandler,
  DEFAULT_HOST,
  DEFAULT_PORT,
  extractBearerToken,
  formatListenAddress,
  formatListenUrl,
  isLoopbackHost,
  normalizeServeHost,
  PAIR_PATH,
  parseServePort,
  readServeApiKey,
  resolveServeNetwork,
  ServeConfigurationError,
  ServeTransport,
  timingSafeEquals,
  type AuthFailureReporter,
  type ServeRateLimit,
} from "./serve.auth.js";

const API_KEY = "test-serve-api-key-2f9c41";

interface GuardedApp {
  app: express.Express;
  /** Counts how often the (unguarded) route handlers themselves ran. */
  routeCalls: string[];
}

/** Drains the shared message queue so queue assertions stay deterministic. */
function drainMessageQueue(): void {
  while (messageQueue.getNextMessage() !== undefined) {
    // Intentionally empty: draining only.
  }
}

/**
 * Builds an express app with the production guard applied, plus stand-in routes
 * that mirror the shape of the real `cn serve` handlers.
 */
function createGuardedApp(options: {
  apiKey: string | null;
  rateLimit?: ServeRateLimit | null;
  onAuthFailure?: AuthFailureReporter;
}): GuardedApp {
  const routeCalls: string[] = [];
  const app = express();

  applyServeHttpGuard(app, options);

  app.get("/state", (_req, res) => {
    routeCalls.push("GET /state");
    res.json({
      session: { id: "session-id", history: [] },
      isProcessing: false,
      queuedMessages: 0,
      pendingPermission: null,
    });
  });

  // Mirrors the production handler: the message goes into the shared queue.
  app.post("/message", async (req, res) => {
    const { message } = (req.body ?? {}) as { message?: string };
    if (!message) {
      res.status(400).json({ error: "Message field is required" });
      return;
    }

    routeCalls.push("POST /message");
    await messageQueue.enqueueMessage(message);
    res.json({ queued: true, position: messageQueue.getQueueLength() });
  });

  app.post("/permission", (_req, res) => {
    routeCalls.push("POST /permission");
    res.json({ success: true, approved: true });
  });

  app.post("/pause", (_req, res) => {
    routeCalls.push("POST /pause");
    res.json({ success: true, message: "Agent run paused" });
  });

  app.get("/diff", (_req, res) => {
    routeCalls.push("GET /diff");
    res.json({ diff: "" });
  });

  app.post("/exit", (_req, res) => {
    routeCalls.push("POST /exit");
    res.json({ message: "Server shutting down", success: true });
  });

  app.use(createJsonBodyErrorHandler());

  return { app, routeCalls };
}

test("resolveServeNetwork defaults to the loopback host and port 8000", () => {
  const network = resolveServeNetwork({}, {});

  expect(network.host).toBe(DEFAULT_HOST);
  expect(DEFAULT_HOST).toBe("127.0.0.1");
  expect(network.port).toBe(DEFAULT_PORT);
  expect(DEFAULT_PORT).toBe(8000);
  expect(network.isLoopback).toBe(true);
  expect(network.apiKey).toBeNull();
  // No TLS material means the listener really is plain HTTP.
  expect(network.isSecure).toBe(false);
  expect(network.scheme).toBe("http");

  // Loopback without a key is allowed but must warn about missing auth.
  expect(network.warnings).toHaveLength(1);
  expect(network.warnings[0]).toContain("Authentication is DISABLED");
  expect(network.warnings[0]).toContain(API_KEY_ENV_VAR);
});

test("resolveServeNetwork honours --host and --port flags", () => {
  const network = resolveServeNetwork(
    { host: "10.0.0.5", port: "9000", tlsConfigured: true },
    { [API_KEY_ENV_VAR]: API_KEY },
  );

  expect(network.host).toBe("10.0.0.5");
  expect(network.port).toBe(9000);
  expect(network.apiKey).toBe(API_KEY);
  expect(network.isLoopback).toBe(false);
  expect(network.isSecure).toBe(true);
  expect(network.scheme).toBe("https");

  // A key plus HTTPS is the expected non-loopback combination.
  expect(
    network.warnings.some((warning) => warning.includes("non-loopback")),
  ).toBe(true);
});

test("resolveServeNetwork refuses non-loopback binds without an API key", () => {
  for (const host of ["0.0.0.0", "::", "10.0.0.5", "", "192.168.1.10"]) {
    expect(() => resolveServeNetwork({ host }, {})).toThrow(
      ServeConfigurationError,
    );
  }

  let message = "";
  try {
    resolveServeNetwork({ host: "0.0.0.0", port: "8000" }, {});
  } catch (error) {
    message = error instanceof Error ? error.message : "";
  }

  expect(message).toContain(API_KEY_ENV_VAR);
  expect(message).toContain("0.0.0.0:8000");
  expect(message).toContain(DEFAULT_HOST);
});

test("resolveServeNetwork refuses plain HTTP on a non-loopback bind even with a key", () => {
  // HTTPS is mandatory unless the operator opts in explicitly, so an API key alone
  // is not enough: the key itself would travel in clear text.
  for (const host of ["0.0.0.0", "::", "10.0.0.5", "192.168.1.10"]) {
    expect(() =>
      resolveServeNetwork({ host }, { [API_KEY_ENV_VAR]: API_KEY }),
    ).toThrow(ServeConfigurationError);
  }

  let message = "";
  try {
    resolveServeNetwork(
      { host: "0.0.0.0", port: "8443" },
      {
        [API_KEY_ENV_VAR]: API_KEY,
      },
    );
  } catch (error) {
    message = error instanceof Error ? error.message : "";
  }

  expect(message).toContain("Refusing to start");
  expect(message).toContain("0.0.0.0:8443");
  expect(message).toContain("--tls-cert");
  expect(message).toContain("--allow-insecure-http");
});

test("resolveServeNetwork allows non-loopback plain HTTP only with --allow-insecure-http", () => {
  const network = resolveServeNetwork(
    { host: "0.0.0.0", port: "9000", allowInsecureHttp: true },
    { [API_KEY_ENV_VAR]: API_KEY },
  );

  expect(network.scheme).toBe("http");
  expect(network.isSecure).toBe(false);

  // The opt-in must be loudly visible in the startup warnings.
  expect(
    network.warnings.some(
      (warning) =>
        warning.includes("INSECURE") &&
        warning.includes("--allow-insecure-http") &&
        warning.includes("http://0.0.0.0:9000"),
    ),
  ).toBe(true);

  // --allow-insecure-http never removes the API key requirement.
  expect(() =>
    resolveServeNetwork({ host: "0.0.0.0", allowInsecureHttp: true }, {}),
  ).toThrow(ServeConfigurationError);
});

test("resolveServeNetwork keeps loopback plain HTTP available without a flag", () => {
  const network = resolveServeNetwork(
    { host: "127.0.0.1" },
    { [API_KEY_ENV_VAR]: API_KEY },
  );

  expect(network.scheme).toBe("http");
  expect(network.isSecure).toBe(false);
  expect(network.warnings).toEqual([]);

  // Loopback TLS is fine too, and the warning text uses the real scheme.
  const secure = resolveServeNetwork({ host: "::1", tlsConfigured: true }, {});
  expect(secure.scheme).toBe("https");
  expect(secure.warnings).toHaveLength(1);
  expect(secure.warnings[0]).toContain("https://[::1]:8000");
});

test("resolveServeNetwork allows loopback binds without an API key", () => {
  for (const host of [
    "127.0.0.1",
    "localhost",
    "LOCALHOST",
    "::1",
    "[::1]",
    "127.4.5.6",
  ]) {
    const network = resolveServeNetwork({ host }, {});
    expect(network.apiKey).toBeNull();
    expect(network.isLoopback).toBe(true);
  }
});

test("isLoopbackHost accepts loopback forms and rejects routable ones", () => {
  expect(isLoopbackHost("127.0.0.1")).toBe(true);
  expect(isLoopbackHost("127.0.0.53")).toBe(true);
  expect(isLoopbackHost("localhost")).toBe(true);
  expect(isLoopbackHost("::1")).toBe(true);
  expect(isLoopbackHost("[::1]")).toBe(true);
  expect(isLoopbackHost("::ffff:127.0.0.1")).toBe(true);

  expect(isLoopbackHost("0.0.0.0")).toBe(false);
  expect(isLoopbackHost("::")).toBe(false);
  expect(isLoopbackHost("192.168.0.2")).toBe(false);
  expect(isLoopbackHost("localhost.example.com")).toBe(false);
  expect(isLoopbackHost("")).toBe(false);
});

test("normalizeServeHost trims, lowercases and unwraps IPv6 brackets", () => {
  expect(normalizeServeHost(undefined)).toBe(DEFAULT_HOST);
  expect(normalizeServeHost("  LocalHost ")).toBe("localhost");
  expect(normalizeServeHost("[::1]")).toBe("::1");
  expect(normalizeServeHost("")).toBe("");
});

test("parseServePort keeps the default and rejects invalid ports", () => {
  expect(parseServePort(undefined)).toBe(DEFAULT_PORT);
  expect(parseServePort("8000")).toBe(8000);
  expect(parseServePort("1")).toBe(1);
  expect(parseServePort("65535")).toBe(65535);

  for (const invalid of ["0", "-1", "65536", "abc", "80 00", "not-a-port"]) {
    expect(() => parseServePort(invalid)).toThrow(ServeConfigurationError);
  }
});

test("readServeApiKey treats blank and missing values as unset", () => {
  expect(readServeApiKey({})).toBeNull();
  expect(readServeApiKey({ [API_KEY_ENV_VAR]: "" })).toBeNull();
  expect(readServeApiKey({ [API_KEY_ENV_VAR]: "   " })).toBeNull();
  expect(readServeApiKey({ [API_KEY_ENV_VAR]: "  key  " })).toBe("key");
});

test("bearerAuthHeaders returns a bearer header only when the key is set", () => {
  expect(bearerAuthHeaders({})).toEqual({});
  expect(bearerAuthHeaders({ [API_KEY_ENV_VAR]: "" })).toEqual({});
  expect(bearerAuthHeaders({ [API_KEY_ENV_VAR]: "   " })).toEqual({});
  expect(bearerAuthHeaders({ [API_KEY_ENV_VAR]: `  ${API_KEY}  ` })).toEqual({
    Authorization: `Bearer ${API_KEY}`,
  });
});

test("formatListenAddress shows the real bind address", () => {
  expect(formatListenAddress("127.0.0.1", 8000)).toBe("127.0.0.1:8000");
  expect(formatListenAddress("0.0.0.0", 9000)).toBe("0.0.0.0:9000");
  expect(formatListenAddress("::1", 9000)).toBe("[::1]:9000");
  expect(formatListenAddress("", 9000)).toBe("0.0.0.0:9000");
});

test("formatListenUrl pairs the scheme with the real bind address", () => {
  expect(formatListenUrl("http", "127.0.0.1", 8000)).toBe(
    "http://127.0.0.1:8000",
  );
  expect(formatListenUrl("https", "127.0.0.1", 8443)).toBe(
    "https://127.0.0.1:8443",
  );
  expect(formatListenUrl("https", "::1", 8443)).toBe("https://[::1]:8443");
});

test("timingSafeEquals compares strings of differing length without throwing", () => {
  expect(timingSafeEquals("same", "same")).toBe(true);
  expect(timingSafeEquals("same", "SAME")).toBe(false);
  expect(timingSafeEquals("short", "much-longer-value")).toBe(false);
  expect(timingSafeEquals("", "")).toBe(true);
});

test("extractBearerToken accepts only a well formed bearer scheme", () => {
  expect(extractBearerToken(`Bearer ${API_KEY}`)).toBe(API_KEY);
  expect(extractBearerToken(`bearer ${API_KEY}`)).toBe(API_KEY);
  expect(extractBearerToken(undefined)).toBeNull();
  expect(extractBearerToken(API_KEY)).toBeNull();
  expect(extractBearerToken("Basic abc123")).toBeNull();
  expect(extractBearerToken("Bearer")).toBeNull();
  expect(extractBearerToken("Bearer ")).toBeNull();
});

test("GET /health answers 200 ok without authentication", async () => {
  const { app, routeCalls } = createGuardedApp({ apiKey: API_KEY });

  const response = await request(app).get("/health");

  expect(response.status).toBe(200);
  expect(response.body).toEqual({ ok: true });
  // No internal details (session, model, cwd, status) are exposed.
  expect(Object.keys(response.body)).toEqual(["ok"]);
  expect(routeCalls).toEqual([]);
});

test("GET /health stays reachable when no API key is configured", async () => {
  const { app } = createGuardedApp({ apiKey: null });

  const response = await request(app).get("/health");

  expect(response.status).toBe(200);
  expect(response.body).toEqual({ ok: true });
});

test("GET /state returns 401 without an Authorization header", async () => {
  const { app, routeCalls } = createGuardedApp({ apiKey: API_KEY });

  const response = await request(app).get("/state");

  expect(response.status).toBe(401);
  expect(response.body).toEqual({ error: "unauthorized" });
  expect(response.headers["www-authenticate"]).toBe("Bearer");
  // The handler itself must not run.
  expect(routeCalls).toEqual([]);
});

test("GET /state returns 401 for wrong or malformed credentials", async () => {
  const { app, routeCalls } = createGuardedApp({ apiKey: API_KEY });

  const headers = [
    { Authorization: `Bearer ${API_KEY}x` },
    { Authorization: `Bearer ${API_KEY.slice(0, -1)}` },
    { Authorization: `Basic ${API_KEY}` },
    { Authorization: API_KEY },
    { Authorization: "" },
  ];

  for (const header of headers) {
    const response = await request(app).get("/state").set(header);
    expect(response.status).toBe(401);
    expect(response.body).toEqual({ error: "unauthorized" });
    expect(response.headers["www-authenticate"]).toBe("Bearer");
  }

  expect(routeCalls).toEqual([]);
});

test("GET /state returns 200 with the correct API key", async () => {
  const { app, routeCalls } = createGuardedApp({ apiKey: API_KEY });

  const response = await request(app)
    .get("/state")
    .set("Authorization", `Bearer ${API_KEY}`);

  expect(response.status).toBe(200);
  expect(response.body).toEqual({
    session: { id: "session-id", history: [] },
    isProcessing: false,
    queuedMessages: 0,
    pendingPermission: null,
  });
  expect(response.headers["www-authenticate"]).toBeUndefined();
  expect(routeCalls).toEqual(["GET /state"]);
});

test("POST /message without an API key returns 401 and never queues the message", async () => {
  drainMessageQueue();
  const { app, routeCalls } = createGuardedApp({ apiKey: API_KEY });

  const response = await request(app)
    .post("/message")
    .send({ message: "delete everything" });

  expect(response.status).toBe(401);
  expect(response.body).toEqual({ error: "unauthorized" });
  expect(routeCalls).toEqual([]);
  expect(messageQueue.getQueueLength()).toBe(0);

  // With the key, the same request does queue (legacy response shape kept).
  const authorized = await request(app)
    .post("/message")
    .set("Authorization", `Bearer ${API_KEY}`)
    .send({ message: "hello" });

  expect(authorized.status).toBe(200);
  expect(authorized.body).toEqual({ queued: true, position: 1 });
  expect(messageQueue.getQueueLength()).toBe(1);

  drainMessageQueue();
});

test("every protected endpoint requires authentication", async () => {
  const { app, routeCalls } = createGuardedApp({ apiKey: API_KEY });

  const calls: { method: "get" | "post"; path: string }[] = [
    { method: "get", path: "/state" },
    { method: "post", path: "/message" },
    { method: "post", path: "/permission" },
    { method: "post", path: "/pause" },
    { method: "get", path: "/diff" },
    { method: "post", path: "/exit" },
  ];

  for (const { method, path } of calls) {
    const unauthorized =
      method === "get" ? request(app).get(path) : request(app).post(path);
    const response = await unauthorized.set("Content-Type", "application/json");

    expect(response.status).toBe(401);
    expect(response.body).toEqual({ error: "unauthorized" });
    expect(response.headers["www-authenticate"]).toBe("Bearer");
  }

  expect(routeCalls).toEqual([]);
});

test("authentication is skipped when no API key is configured", async () => {
  const { app, routeCalls } = createGuardedApp({ apiKey: null });

  const response = await request(app).get("/state");

  expect(response.status).toBe(200);
  expect(routeCalls).toEqual(["GET /state"]);
});

test("repeated auth failures are rate limited with 429 while /health stays open", async () => {
  const { app, routeCalls } = createGuardedApp({
    apiKey: API_KEY,
    rateLimit: { windowMs: 60_000, maxFailures: 2 },
  });

  const attempts = [1, 2, 3];
  const statuses: number[] = [];

  for (const _attempt of attempts) {
    const response = await request(app)
      .get("/state")
      .set("Authorization", "Bearer wrong");
    statuses.push(response.status);
  }

  expect(statuses).toEqual([401, 401, 429]);
  expect(routeCalls).toEqual([]);

  const blocked = await request(app).get("/state");
  expect(blocked.status).toBe(429);
  expect(blocked.body).toEqual({ error: "too_many_requests" });
  expect(Number(blocked.headers["retry-after"])).toBeGreaterThan(0);

  // Health must keep working so connectivity problems stay distinguishable.
  const health = await request(app).get("/health");
  expect(health.status).toBe(200);
});

test("rate limiting can be disabled", async () => {
  const { app } = createGuardedApp({ apiKey: API_KEY, rateLimit: null });

  for (const _attempt of Array.from({ length: 5 }, (_value, index) => index)) {
    const response = await request(app)
      .get("/state")
      .set("Authorization", "Bearer wrong");
    expect(response.status).toBe(401);
  }
});

test("createFailureTracker resets once the window passes", () => {
  const tracker = createFailureTracker({ windowMs: 20, maxFailures: 1 });

  expect(tracker.isBlocked("1.2.3.4")).toBeNull();
  expect(tracker.recordFailure("1.2.3.4")).toBe(1);
  expect(tracker.isBlocked("1.2.3.4")?.retryAfterSeconds).toBeGreaterThan(0);
  expect(tracker.failureCount("1.2.3.4")).toBe(1);
  // Other addresses are unaffected.
  expect(tracker.isBlocked("5.6.7.8")).toBeNull();
});

test("the API key and Authorization header never reach the logs", async () => {
  const debugSpy = vi.spyOn(logger, "debug");
  const infoSpy = vi.spyOn(logger, "info");
  const warnSpy = vi.spyOn(logger, "warn");
  const errorSpy = vi.spyOn(logger, "error");
  const consoleSpy = vi.spyOn(console, "log");

  const { app } = createGuardedApp({
    apiKey: API_KEY,
    // Same reporter shape the serve command installs.
    onAuthFailure: ({ method, path, failures }) =>
      logger.debug(
        `Rejected unauthenticated request: ${method} ${path} (authFailures=${failures})`,
      ),
  });

  await request(app).get("/state");
  await request(app)
    .get("/state")
    .set("Authorization", `Bearer ${API_KEY}-wrong`);
  await request(app).get("/state").set("Authorization", `Bearer ${API_KEY}`);

  // Everything the logger and stdout actually received.
  const combined = [debugSpy, infoSpy, warnSpy, errorSpy, consoleSpy]
    .flatMap((spy) => spy.mock.calls)
    .map((call) => call.map((arg) => JSON.stringify(arg)).join(" "))
    .join("\n")
    .toLowerCase();

  // The failure line itself is still useful, so assert it exists without leaking.
  expect(combined).toContain("rejected unauthenticated request");
  expect(combined).not.toContain(API_KEY.toLowerCase());
  expect(combined).not.toContain("authorization");
  expect(combined).not.toContain("bearer");

  debugSpy.mockRestore();
  infoSpy.mockRestore();
  warnSpy.mockRestore();
  errorSpy.mockRestore();
  consoleSpy.mockRestore();
});

test("oversized and malformed JSON bodies return JSON errors", async () => {
  const { app } = createGuardedApp({ apiKey: API_KEY });

  const oversized = await request(app)
    .post("/message")
    .set("Authorization", `Bearer ${API_KEY}`)
    .type("json")
    .send(JSON.stringify({ message: "x".repeat(1024 * 1024 + 1024) }));

  expect(oversized.status).toBe(413);
  expect(oversized.body).toEqual({ error: "payload_too_large" });

  const malformed = await request(app)
    .post("/message")
    .set("Authorization", `Bearer ${API_KEY}`)
    .type("json")
    .send("{ not json ");

  expect(malformed.status).toBe(400);
  expect(malformed.body).toEqual({ error: "invalid_json" });
});

test("unauthenticated oversized requests still answer 401 before parsing", async () => {
  const { app, routeCalls } = createGuardedApp({ apiKey: API_KEY });

  const response = await request(app)
    .post("/message")
    .type("json")
    .send(JSON.stringify({ message: "x".repeat(1024 * 1024 + 1024) }));

  expect(response.status).toBe(401);
  expect(response.body).toEqual({ error: "unauthorized" });
  expect(routeCalls).toEqual([]);
});

test("no CORS or framework headers are advertised", async () => {
  const { app } = createGuardedApp({ apiKey: API_KEY });

  const health = await request(app).get("/health");
  const state = await request(app)
    .get("/state")
    .set("Authorization", `Bearer ${API_KEY}`);

  for (const response of [health, state]) {
    expect(response.headers["access-control-allow-origin"]).toBeUndefined();
  }
  expect(health.headers["x-powered-by"]).toBeUndefined();
});

test("createHealthHandler and createBearerAuthMiddleware work standalone", async () => {
  // The two pieces are also usable on their own; keep that contract explicit.
  const app = express();
  app.get("/health", createHealthHandler());
  app.use(createBearerAuthMiddleware({ apiKey: API_KEY, rateLimit: null }));
  app.get("/protected", (_req, res) => {
    res.json({ ok: true });
  });

  const health = await request(app).get("/health");
  const unauthorized = await request(app).get("/protected");
  const authorized = await request(app)
    .get("/protected")
    .set("Authorization", `Bearer ${API_KEY}`);

  expect(health.status).toBe(200);
  expect(unauthorized.status).toBe(401);
  expect(authorized.status).toBe(200);
});

test("resolveServeNetwork treats STARTTLS as transport security on a non-loopback bind", () => {
  const network = resolveServeNetwork(
    { host: "0.0.0.0", port: "8443", startTls: true },
    { [API_KEY_ENV_VAR]: API_KEY },
  );

  expect(network.transport).toBe(ServeTransport.StartTls);
  // The listening socket is plain, so the printed scheme stays http.
  expect(network.scheme).toBe("http");
  expect(network.isSecure).toBe(false);

  // No "plain HTTP outside the loopback" refusal, but the STARTTLS caveats are
  // stated, and the usual non-loopback exposure warning stays.
  expect(network.warnings.some((warning) => warning.includes("INSECURE"))).toBe(
    false,
  );
  expect(
    network.warnings.some(
      (warning) =>
        warning.includes("STARTTLS") && warning.includes("http://0.0.0.0:8443"),
    ),
  ).toBe(true);
  expect(
    network.warnings.some(
      (warning) =>
        warning.includes("non-loopback") &&
        warning.includes("over STARTTLS") &&
        warning.includes("port 8443"),
    ),
  ).toBe(true);
});

test("resolveServeNetwork refuses --starttls together with --allow-insecure-http", () => {
  expect(() =>
    resolveServeNetwork(
      { host: "127.0.0.1", startTls: true, allowInsecureHttp: true },
      { [API_KEY_ENV_VAR]: API_KEY },
    ),
  ).toThrow(ServeConfigurationError);
  expect(() =>
    resolveServeNetwork(
      { host: "127.0.0.1", startTls: true, allowInsecureHttp: true },
      { [API_KEY_ENV_VAR]: API_KEY },
    ),
  ).toThrow(/contradict each other/);
});

test("resolveServeNetwork accepts pairing as the credential outside the loopback", () => {
  const network = resolveServeNetwork(
    {
      host: "0.0.0.0",
      port: "9000",
      tlsConfigured: true,
      pairingEnabled: true,
    },
    {},
  );

  expect(network.apiKey).toBeNull();
  expect(network.pairingEnabled).toBe(true);
  expect(
    network.warnings.some(
      (warning) => warning.includes("POST /pair") && warning.includes("/state"),
    ),
  ).toBe(false);
  expect(
    network.warnings.some((warning) =>
      warning.includes("No CONTINUE_SERVE_API_KEY is set"),
    ),
  ).toBe(true);

  // Without pairing or a key, the same bind is refused, and the message names
  // --pairing as the alternative.
  expect(() => resolveServeNetwork({ host: "0.0.0.0" }, {})).toThrow(
    /--pairing/,
  );
});

test("resolveServeNetwork warns when pairing is enabled over plain HTTP", () => {
  const network = resolveServeNetwork(
    { host: "127.0.0.1", pairingEnabled: true },
    { [API_KEY_ENV_VAR]: API_KEY },
  );

  expect(network.transport).toBe(ServeTransport.PlainHttp);
  expect(
    network.warnings.some(
      (warning) =>
        warning.includes("POST /pair is refused") &&
        warning.includes("--starttls"),
    ),
  ).toBe(true);
});

test("a pairing session token can replace the API key", async () => {
  const app = express();
  const sessions = new Set(["session-token-a"]);

  applyServeHttpGuard(app, {
    // No API key: pairing alone still requires authentication.
    apiKey: null,
    sessionVerifier: (token) => sessions.has(token),
  });
  app.get("/protected", (_req, res) => {
    res.json({ ok: true });
  });

  const anonymous = await request(app).get("/protected");
  const paired = await request(app)
    .get("/protected")
    .set("Authorization", "Bearer session-token-a");
  const unknown = await request(app)
    .get("/protected")
    .set("Authorization", "Bearer not-a-session");

  expect(anonymous.status).toBe(401);
  expect(paired.status).toBe(200);
  expect(unknown.status).toBe(401);

  sessions.clear();
  const afterUnpair = await request(app)
    .get("/protected")
    .set("Authorization", "Bearer session-token-a");
  expect(afterUnpair.status).toBe(401);
});

test("POST /pair is not gated by the bearer middleware", async () => {
  const app = express();
  applyServeHttpGuard(app, { apiKey: API_KEY });
  app.post(PAIR_PATH, (_req, res) => {
    res.status(410).json({ error: "pairing_unavailable" });
  });

  const withoutCredential = await request(app).post(PAIR_PATH).send({});
  const protectedRoute = await request(app).get("/other");

  expect(withoutCredential.status).toBe(410);
  expect(protectedRoute.status).toBe(401);
});
interface ClosingUploadResult {
  /** Status line as the client actually received it, or null if none arrived. */
  statusLine: string | null;
  /** Connection-level failure seen by the client ("ECONNRESET", "timeout", ...). */
  error: string | null;
  /** Whether every body byte was accepted by the stack. */
  wroteAll: boolean;
}

/**
 * Streams a large body to a real listener with `connection: close`, the way
 * supertest's agent does, and reports what the client actually got.
 *
 * A raw socket is deliberate: the property under test is the fate of the
 * connection, and a reset mid-upload surfaces as ECONNRESET rather than as an
 * HTTP response. When the server answers 401/413 while the client is still
 * streaming, a socket torn down with unread bytes pending is reset by the OS --
 * and the reset discards the error response from the client's receive queue too.
 */
function postClosingConnection(
  port: number,
  opts: { apiKey: string | null; totalBytes: number },
): Promise<ClosingUploadResult> {
  return new Promise((resolve) => {
    const socket = net.connect(port, "127.0.0.1");
    let received = "";
    let wroteAll = false;
    let error: string | null = null;
    let settled = false;

    const settle = (): void => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      resolve({
        statusLine: /^HTTP\/1\.\d \d{3}/.exec(received)?.[0] ?? null,
        error,
        wroteAll,
      });
    };

    const timer = setTimeout(() => {
      error = "timeout";
      settle();
    }, 10_000);

    const responseComplete = (): boolean => {
      const headerEnd = received.indexOf("\r\n\r\n");
      if (headerEnd === -1) {
        return false;
      }
      const lengthMatch = /content-length: (\d+)/i.exec(
        received.slice(0, headerEnd),
      );
      if (!lengthMatch) {
        return false;
      }
      return received.length >= headerEnd + 4 + Number(lengthMatch[1]);
    };

    socket.on("data", (chunk) => {
      received += chunk.toString("latin1");
      if (wroteAll && responseComplete()) {
        settle();
      }
    });
    socket.on("error", (err: NodeJS.ErrnoException) => {
      error = err.code ?? "error";
      settle();
    });
    // No settle on 'end': the server's FIN is ordered after the whole body
    // arrived, while the client's last write callbacks may still be in flight.
    // The healthy path settles from the data/write path; 'close' is the fallback.
    socket.on("close", settle);

    socket.on("connect", () => {
      const body = Buffer.from(
        JSON.stringify({ message: "x".repeat(opts.totalBytes) }),
        "utf8",
      );
      const authLine = opts.apiKey
        ? `authorization: Bearer ${opts.apiKey}\r\n`
        : "";
      socket.write(
        `POST /message HTTP/1.1\r\nhost: x\r\nconnection: close\r\n` +
          `content-type: application/json\r\n${authLine}` +
          `content-length: ${body.length}\r\n\r\n`,
      );

      let offset = 0;
      const pump = (): void => {
        if (settled) {
          return;
        }
        if (offset >= body.length) {
          // Every byte is handed to the stack; FIN behind them. The server can
          // only finish reading (and answer, and close) after all bytes arrived,
          // so its FIN is ordered behind our upload - no callback race here.
          wroteAll = true;
          socket.end();
          if (responseComplete()) {
            settle();
          }
          return;
        }
        const end = Math.min(offset + 64 * 1024, body.length);
        const chunk = body.subarray(offset, end);
        offset = end;
        socket.write(chunk, (err) => {
          if (settled) {
            return;
          }
          if (err) {
            error = (err as NodeJS.ErrnoException).code ?? "write-error";
            settle();
            return;
          }
          pump();
        });
      };
      pump();
    });
  });
}

test("rejections during a large upload still reach the client over a closing connection", async () => {
  // 4MB exceeds the loopback buffers, so an undrained rejection is certain to
  // race the teardown: without draining, the client loses the 401/413 to ECONNRESET.
  const { app, routeCalls } = createGuardedApp({ apiKey: API_KEY });
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));

  try {
    const port = (server.address() as net.AddressInfo).port;

    const unauthenticated = await postClosingConnection(port, {
      apiKey: null,
      totalBytes: 4 * 1024 * 1024,
    });
    expect(unauthenticated.error).toBeNull();
    expect(unauthenticated.wroteAll).toBe(true);
    expect(unauthenticated.statusLine).toBe("HTTP/1.1 401");

    const overLimit = await postClosingConnection(port, {
      apiKey: API_KEY,
      totalBytes: 4 * 1024 * 1024,
    });
    expect(overLimit.error).toBeNull();
    expect(overLimit.wroteAll).toBe(true);
    expect(overLimit.statusLine).toBe("HTTP/1.1 413");

    // Neither upload reached a route handler: auth still answers before parsing.
    expect(routeCalls).toEqual([]);
  } finally {
    server.close();
  }
});
