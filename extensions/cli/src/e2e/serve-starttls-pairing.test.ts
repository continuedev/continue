// File name: serve-starttls-pairing.test.ts
// © 2026 Schwarzemona All rights reserved.
import { execaNode, type Subprocess } from "execa";
import fs from "fs/promises";
import http from "http";
import https from "https";
import path from "path";

import { API_KEY_ENV_VAR, DEFAULT_HOST } from "../commands/serve.auth.js";
import { PAIRING_ENV_VAR } from "../commands/serve.pairing.js";
import {
  cleanupTestContext,
  createTestConfig,
  createTestContext,
  type CLITestContext,
} from "../test-helpers/cli-helpers.js";
import {
  connectWithStartTls,
  plainHttpRequest,
  rawPlaintextRequest,
} from "../test-helpers/starttls-client.js";
import {
  createTlsFixtures,
  removeTlsFixtures,
  type TlsFixtureSet,
} from "../test-helpers/tls-fixtures.js";

/**
 * End-to-end checks for STARTTLS and pairing codes in `cn serve`: a real process,
 * a real upgrade handshake, a real TLS session on the same socket, and a real
 * pairing exchange. The refusal paths are covered too, because a half-configured
 * STARTTLS or a leaked credential is the failure mode that matters.
 */

const TEST_API_KEY = "e2e-starttls-pairing-key-6b17d4";

const CONFIG_YAML = `name: Serve STARTTLS Test
version: 1.0.0
schema: v1
models:
  - name: serve-starttls-test-model
    model: gpt-4o-mini
    provider: openai
    apiKey: not-a-real-key
    roles:
      - chat
`;

interface ServeProcess {
  proc: Subprocess;
  output: string;
}

function pickPort(): number {
  return 20000 + Math.floor(Math.random() * 10000);
}

function spawnServe(
  context: CLITestContext,
  args: string[],
  env: Record<string, string> = {},
): ServeProcess {
  const proc = execaNode(context.cliPath, ["serve", ...args], {
    cwd: context.testDir,
    reject: false,
    env: {
      ...process.env,
      CONTINUE_CLI_TEST: "true",
      HOME: context.testDir,
      USERPROFILE: context.testDir,
      FORCE_NO_TTY: "true",
      ...env,
    },
  });

  const state: ServeProcess = { proc, output: "" };
  proc.stdout?.setEncoding("utf8");
  proc.stderr?.setEncoding("utf8");
  proc.stdout?.on("data", (chunk: string) => {
    state.output += chunk;
  });
  proc.stderr?.on("data", (chunk: string) => {
    state.output += chunk;
  });

  return state;
}

async function waitForOutput(
  state: ServeProcess,
  pattern: string,
  timeoutMs = 30000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    if (state.output.includes(pattern)) {
      return;
    }
    if (state.proc.nodeChildProcess.exitCode !== null) {
      await new Promise((resolve) => {
        setTimeout(resolve, 250);
      });
      if (state.output.includes(pattern)) {
        return;
      }
      throw new Error(
        `serve exited with code ${state.proc.nodeChildProcess.exitCode} before "${pattern}" appeared:\n${state.output}`,
      );
    }
    await new Promise((resolve) => {
      setTimeout(resolve, 100);
    });
  }

  throw new Error(
    `timed out waiting for "${pattern}". Captured output:\n${state.output}`,
  );
}

/** Waits for the process to finish and returns its exit code plus output. */
async function waitForExit(
  state: ServeProcess,
  timeoutMs = 15000,
): Promise<{ exitCode: number | null; output: string }> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const code = state.proc.nodeChildProcess.exitCode;
    if (code !== null) {
      // Give the stdout handlers a final tick to flush the last lines.
      await new Promise((resolve) => {
        setTimeout(resolve, 200);
      });
      return { exitCode: code, output: state.output };
    }
    await new Promise((resolve) => {
      setTimeout(resolve, 100);
    });
  }
  state.proc.nodeChildProcess.kill("SIGKILL");
  throw new Error(`serve did not exit in time. Output:\n${state.output}`);
}

function killServe(state: ServeProcess): void {
  if (!state.proc.nodeChildProcess.killed) {
    state.proc.nodeChildProcess.kill("SIGKILL");
  }
}

/** Reads the pairing code out of the console banner. */
function readPairingCode(output: string): string {
  const match = /Pairing code:\s*([A-Z0-9]{4}-[A-Z0-9]{4})/.exec(output);
  if (!match) {
    throw new Error(`no pairing code in output:\n${output}`);
  }
  return match[1];
}

/** Concatenates every file under a directory, to search the retained log. */
async function collectTextUnder(dir: string): Promise<string> {
  const chunks: string[] = [];

  async function walk(current: string): Promise<void> {
    const entries = await fs.readdir(current, { withFileTypes: true });
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        await walk(full);
        continue;
      }
      try {
        const stats = await fs.stat(full);
        if (stats.size > 4 * 1024 * 1024) {
          continue;
        }
        chunks.push(await fs.readFile(full, "utf8"));
      } catch {
        // Unreadable or replaced mid-test: not part of the assertion.
      }
    }
  }

  try {
    await walk(dir);
  } catch {
    // No directory yet.
  }
  return chunks.join("\n");
}

function httpsJsonRequest(
  port: number,
  fixtures: TlsFixtureSet,
  request: {
    method: string;
    path: string;
    body?: unknown;
    bearer?: string;
  },
): Promise<{ status: number; body: Record<string, unknown> }> {
  return new Promise((resolve, reject) => {
    const payload =
      request.body === undefined ? undefined : JSON.stringify(request.body);

    const req = https.request(
      {
        host: DEFAULT_HOST,
        port,
        method: request.method,
        path: request.path,
        ca: [fixtures.caCertPem],
        servername: "localhost",
        agent: false,
        headers: {
          ...(request.bearer
            ? { Authorization: `Bearer ${request.bearer}` }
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

test("STARTTLS serves the API over an upgraded socket and pairs a session", async () => {
  const context = await createTestContext();
  const fixtures = await createTlsFixtures();
  const configPath = await createTestConfig(context, CONFIG_YAML);
  const port = pickPort();

  const state = spawnServe(
    context,
    [
      "--port",
      String(port),
      "--config",
      configPath,
      "--starttls",
      "--tls-cert",
      fixtures.serverCertPath,
      "--tls-key",
      fixtures.serverKeyPath,
      "--pairing",
    ],
    { [API_KEY_ENV_VAR]: TEST_API_KEY },
  );

  let connection: Awaited<ReturnType<typeof connectWithStartTls>> | null = null;

  try {
    await waitForOutput(
      state,
      `STARTTLS server listening on http://${DEFAULT_HOST}:${port} (plain HTTP upgrade required)`,
    );
    expect(state.output).toContain("Transport: STARTTLS");
    expect(state.output).toContain("Upgrade:");

    const code = readPairingCode(state.output);

    // The plaintext stage answers nothing but the refusal.
    const refusedState = await plainHttpRequest({
      port,
      path: "/state",
    });
    expect(refusedState.status).toBe(426);
    expect(JSON.parse(refusedState.body)).toEqual({
      error: "upgrade_required",
    });

    const refusedMessage = await plainHttpRequest({
      port,
      method: "POST",
      path: "/message",
      body: JSON.stringify({ message: "plaintext attempt" }),
    });
    expect(refusedMessage.status).toBe(426);

    // A pairing attempt over plaintext never reaches the handler either.
    const refusedPair = await rawPlaintextRequest({
      port,
      payload: `POST /pair HTTP/1.1\r\nHost: 127.0.0.1\r\ncontent-type: application/json\r\ncontent-length: ${Buffer.byteLength(`{"code":"${code}"}`)}\r\n\r\n{"code":"${code}"}`,
    });
    expect(refusedPair).toContain("426 Upgrade Required");

    // Now the real upgrade: 101, TLS handshake, then ordinary HTTP/1.1.
    connection = await connectWithStartTls({ port, ca: [fixtures.caCertPem] });
    expect(connection.upgradeResponse.statusCode).toBe(101);
    expect(String(connection.upgradeResponse.headers.upgrade)).toBe("TLS/1.2");
    // Header values are matched case-insensitively, as clients must do.
    expect(
      String(connection.upgradeResponse.headers.connection).toLowerCase(),
    ).toBe("upgrade");
    expect(connection.tlsSocket.getProtocol()).toMatch(/^TLSv1\.[23]$/);
    expect(connection.tlsSocket.alpnProtocol).toBe("http/1.1");
    expect(connection.tlsSocket.authorized).toBe(true);

    const health = await connection.client.request({ path: "/health" });
    expect(health.status).toBe(200);
    expect(JSON.parse(health.body)).toEqual({ ok: true });

    const anonymousState = await connection.client.request({ path: "/state" });
    expect(anonymousState.status).toBe(401);

    const keyedState = await connection.client.request({
      path: "/state",
      headers: { Authorization: `Bearer ${TEST_API_KEY}` },
    });
    expect(keyedState.status).toBe(200);

    // Pairing runs over the upgraded connection only.
    const paired = await connection.client.request({
      method: "POST",
      path: "/pair",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code }),
    });
    expect(paired.status).toBe(200);
    const token = String(
      (JSON.parse(paired.body) as { token?: string }).token ?? "",
    );
    expect(token.length).toBeGreaterThanOrEqual(43);

    const sessionState = await connection.client.request({
      path: "/state",
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(sessionState.status).toBe(200);

    // The code is spent: a replay looks like an ordinary wrong guess.
    const replay = await connection.client.request({
      method: "POST",
      path: "/pair",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code }),
    });
    expect(replay.status).toBe(401);
    expect(JSON.parse(replay.body)).toEqual({ error: "pairing_failed" });

    // Neither the code nor the token may reach the retained log file.
    const logged = await collectTextUnder(
      path.join(context.testDir, ".continue"),
    );
    expect(logged).not.toContain(code);
    expect(logged).not.toContain(token);

    // Unpair revokes the session, and /exit shuts the process down.
    const unpaired = await connection.client.request({
      method: "POST",
      path: "/unpair",
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(unpaired.status).toBe(200);

    const afterUnpair = await connection.client.request({
      path: "/state",
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(afterUnpair.status).toBe(401);

    const exit = await connection.client.request({
      method: "POST",
      path: "/exit",
      headers: { Authorization: `Bearer ${TEST_API_KEY}` },
    });
    expect(exit.status).toBe(200);
    await waitForExit(state);
  } finally {
    connection?.close();
    killServe(state);
    await removeTlsFixtures(fixtures.dir);
    await cleanupTestContext(context);
  }
});

test("STARTTLS refuses to start without a certificate and key", async () => {
  const context = await createTestContext();
  const configPath = await createTestConfig(context, CONFIG_YAML);
  const port = pickPort();

  const state = spawnServe(
    context,
    ["--port", String(port), "--config", configPath, "--starttls"],
    { [API_KEY_ENV_VAR]: TEST_API_KEY },
  );

  try {
    const result = await waitForExit(state);
    expect(result.exitCode).not.toBe(0);
    expect(result.output).toContain("--tls-cert");
    expect(result.output).toContain("STARTTLS");
    // No listener was left behind to answer as plain HTTP.
    await expect(
      plainHttpRequest({ port, path: "/health" }),
    ).rejects.toBeTruthy();
  } finally {
    killServe(state);
    await cleanupTestContext(context);
  }
});

test("--starttls and --allow-insecure-http are refused together", async () => {
  const context = await createTestContext();
  const fixtures = await createTlsFixtures();
  const configPath = await createTestConfig(context, CONFIG_YAML);
  const port = pickPort();

  const state = spawnServe(
    context,
    [
      "--port",
      String(port),
      "--config",
      configPath,
      "--starttls",
      "--allow-insecure-http",
      "--tls-cert",
      fixtures.serverCertPath,
      "--tls-key",
      fixtures.serverKeyPath,
    ],
    { [API_KEY_ENV_VAR]: TEST_API_KEY },
  );

  try {
    const result = await waitForExit(state);
    expect(result.exitCode).not.toBe(0);
    expect(result.output).toContain("contradict each other");
  } finally {
    killServe(state);
    await removeTlsFixtures(fixtures.dir);
    await cleanupTestContext(context);
  }
});

test("pairing over direct HTTPS replaces the API key while health stays open", async () => {
  const context = await createTestContext();
  const fixtures = await createTlsFixtures();
  const configPath = await createTestConfig(context, CONFIG_YAML);
  const port = pickPort();

  // No API key in the environment: pairing is the only credential.
  const state = spawnServe(
    context,
    [
      "--port",
      String(port),
      "--config",
      configPath,
      "--tls-cert",
      fixtures.serverCertPath,
      "--tls-key",
      fixtures.serverKeyPath,
    ],
    { [PAIRING_ENV_VAR]: "1" },
  );

  try {
    await waitForOutput(state, "Server started on https://");
    const code = readPairingCode(state.output);

    const anonymous = await httpsJsonRequest(port, fixtures, {
      method: "GET",
      path: "/state",
    });
    expect(anonymous.status).toBe(401);

    const health = await httpsJsonRequest(port, fixtures, {
      method: "GET",
      path: "/health",
    });
    expect(health.status).toBe(200);

    const paired = await httpsJsonRequest(port, fixtures, {
      method: "POST",
      path: "/pair",
      body: { code },
    });
    expect(paired.status).toBe(200);
    const token =
      typeof paired.body.token === "string" ? paired.body.token : "";
    expect(token.length).toBeGreaterThanOrEqual(43);

    const pairedState = await httpsJsonRequest(port, fixtures, {
      method: "GET",
      path: "/state",
      bearer: token,
    });
    expect(pairedState.status).toBe(200);

    // A plaintext request against the TLS listener cannot even be parsed.
    await expect(
      new Promise<{ status: number }>((resolve, reject) => {
        const req = http.request(
          {
            host: DEFAULT_HOST,
            port,
            path: "/pair",
            method: "POST",
            agent: false,
          },
          (res) => {
            res.resume();
            resolve({ status: res.statusCode ?? 0 });
          },
        );
        req.on("error", (error) => {
          reject(error);
        });
        req.end();
      }),
    ).rejects.toBeTruthy();

    const logged = await collectTextUnder(
      path.join(context.testDir, ".continue"),
    );
    expect(logged).not.toContain(code);
    expect(logged).not.toContain(token);

    const exit = await httpsJsonRequest(port, fixtures, {
      method: "POST",
      path: "/exit",
      bearer: token,
    });
    expect(exit.status).toBe(200);
    await waitForExit(state);
  } finally {
    killServe(state);
    await removeTlsFixtures(fixtures.dir);
    await cleanupTestContext(context);
  }
});
