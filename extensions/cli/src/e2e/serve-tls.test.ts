// File name: serve-tls.test.ts
// © 2026 Schwarzemona All rights reserved.
import { X509Certificate } from "crypto";
import { execaNode, type Subprocess } from "execa";
import fs from "fs/promises";
import https from "https";
import path from "path";
import type { TLSSocket } from "tls";

import { API_KEY_ENV_VAR, DEFAULT_HOST } from "../commands/serve.auth.js";
import { TLS_CERT_ENV_VAR, TLS_KEY_ENV_VAR } from "../commands/serve.tls.js";
import {
  cleanupTestContext,
  createTestConfig,
  createTestContext,
  type CLITestContext,
} from "../test-helpers/cli-helpers.js";
import {
  createCertificate,
  createTlsFixtures,
  removeTlsFixtures,
  type TlsFixtureSet,
} from "../test-helpers/tls-fixtures.js";

/**
 * End-to-end checks for HTTPS in `cn serve`: a real process is started, spoken
 * to with a real TLS client, and the refusal paths are verified so a broken TLS
 * configuration can never silently degrade into plain HTTP.
 */

const TEST_API_KEY = "e2e-serve-tls-key-9f3ac2";

const CONFIG_YAML = `name: Serve TLS Test
version: 1.0.0
schema: v1
models:
  - name: serve-tls-test-model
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
      await new Promise((resolve) => setTimeout(resolve, 250));
      if (state.output.includes(pattern)) {
        return;
      }
      throw new Error(
        `serve exited with code ${state.proc.nodeChildProcess.exitCode} before "${pattern}" appeared:\n${state.output}`,
      );
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }

  throw new Error(
    `timed out waiting for "${pattern}". Captured output:\n${state.output}`,
  );
}

interface TlsRequestResult {
  status: number;
  body: string;
  peerFingerprint: string;
}

interface TlsRequestOptions extends https.RequestOptions {
  body?: string;
}

/**
 * One HTTPS request over a fresh connection. `agent: false` matters: a pooled
 * keep-alive socket would hide a rotated certificate behind the old handshake.
 */
function tlsRequest(
  port: number,
  requestOptions: TlsRequestOptions,
): Promise<TlsRequestResult> {
  return new Promise((resolve, reject) => {
    const req = https.request(
      { host: DEFAULT_HOST, port, agent: false, ...requestOptions },
      (res) => {
        const peer = (res.socket as TLSSocket | null)?.getPeerCertificate(true);
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (chunk: string) => {
          body += chunk;
        });
        res.on("end", () => {
          resolve({
            status: res.statusCode ?? 0,
            body,
            peerFingerprint: peer?.fingerprint256 ?? "",
          });
        });
      },
    );
    req.on("error", (error) => {
      reject(error);
    });
    if (requestOptions.body) {
      req.write(requestOptions.body);
    }
    req.end();
  });
}

async function stopServe(
  state: ServeProcess,
  port: number,
  fixtures: TlsFixtureSet,
): Promise<void> {
  try {
    await tlsRequest(port, {
      method: "POST",
      path: "/exit",
      ca: [fixtures.caCertPem],
      headers: { Authorization: `Bearer ${TEST_API_KEY}` },
    });
  } catch {
    // Already gone.
  }

  if (!state.proc.nodeChildProcess.killed) {
    state.proc.nodeChildProcess.kill("SIGKILL");
  }
}

test("cn serve answers over HTTPS and never over plain HTTP", async () => {
  const context = await createTestContext();
  const fixtures = await createTlsFixtures();
  const configPath = await createTestConfig(context, CONFIG_YAML);
  const port = pickPort();

  // The environment variable path is exercised here; the flags are covered below.
  const state = spawnServe(
    context,
    ["--port", String(port), "--config", configPath],
    {
      [API_KEY_ENV_VAR]: TEST_API_KEY,
      [TLS_CERT_ENV_VAR]: fixtures.serverCertPath,
      [TLS_KEY_ENV_VAR]: fixtures.serverKeyPath,
    },
  );

  try {
    await waitForOutput(
      state,
      `Server started on https://${DEFAULT_HOST}:${port}`,
    );
    expect(state.output).toContain("Transport: TLS");
    expect(state.output).toContain("Served leaf:");
    expect(state.output).toContain("no HTTP redirect listener");

    // The banner names the key file but never its contents.
    expect(state.output).toContain(fixtures.serverKeyPath);
    expect(state.output).not.toContain("BEGIN PRIVATE KEY");
    expect(state.output).not.toContain(fixtures.serverKeyPem.trim());
    expect(state.output).not.toContain(TEST_API_KEY);

    const health = await tlsRequest(port, {
      path: "/health",
      ca: [fixtures.caCertPem],
    });
    expect(health.status).toBe(200);
    expect(JSON.parse(health.body)).toEqual({ ok: true });

    const authorized = await tlsRequest(port, {
      path: "/state",
      ca: [fixtures.caCertPem],
      headers: { Authorization: `Bearer ${TEST_API_KEY}` },
    });
    expect(authorized.status).toBe(200);

    const unauthorized = await tlsRequest(port, {
      path: "/state",
      ca: [fixtures.caCertPem],
    });
    expect(unauthorized.status).toBe(401);

    // A client that does not trust the issuing CA is refused: trust is real here,
    // not a checkbox the server waves through.
    await expect(tlsRequest(port, { path: "/health" })).rejects.toThrow(
      /self[- ]signed|certificate|unknown ca/i,
    );

    // The very same port refuses a plaintext request.
    await expect(
      fetch(`http://${DEFAULT_HOST}:${port}/health`),
    ).rejects.toThrow();
  } finally {
    await stopServe(state, port, fixtures);
    await cleanupTestContext(context);
    await removeTlsFixtures(fixtures.dir);
  }
});

test("cn serve reloads a renewed certificate without a restart", async () => {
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
      "--tls-cert",
      fixtures.serverCertPath,
      "--tls-key",
      fixtures.serverKeyPath,
    ],
    { [API_KEY_ENV_VAR]: TEST_API_KEY },
  );

  try {
    await waitForOutput(state, `Server started on https://`);

    const before = await tlsRequest(port, {
      path: "/health",
      ca: [fixtures.caCertPem],
    });
    expect(before.status).toBe(200);

    // A renewal replaces the pair, as certbot-style tooling does.
    const renewed = createCertificate({
      commonName: "renewed.localhost",
      dnsNames: ["renewed.localhost"],
      ipAddresses: ["127.0.0.1"],
      validityDays: 5,
      issuer: fixtures.ca,
    });
    const renewedFingerprint = new X509Certificate(renewed.certPem)
      .fingerprint256;
    expect(renewedFingerprint).not.toBe(before.peerFingerprint);

    await fs.writeFile(fixtures.serverCertPath, renewed.certPem);
    await fs.writeFile(fixtures.serverKeyPath, renewed.keyPem);

    let served = before;
    const deadline = Date.now() + 15000;
    while (Date.now() < deadline) {
      served = await tlsRequest(port, {
        path: "/health",
        ca: [fixtures.caCertPem],
      });
      if (served.peerFingerprint === renewedFingerprint) {
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 250));
    }

    expect(served.status).toBe(200);
    expect(served.peerFingerprint).toBe(renewedFingerprint);
    expect(state.proc.nodeChildProcess.exitCode).toBeNull();
    expect(state.output).toContain("TLS certificate reloaded");
    expect(state.output).not.toContain("BEGIN PRIVATE KEY");

    // Endpoints keep working on the renewed context.
    const after = await tlsRequest(port, {
      path: "/state",
      ca: [fixtures.caCertPem],
      headers: { Authorization: `Bearer ${TEST_API_KEY}` },
    });
    expect(after.status).toBe(200);
  } finally {
    await stopServe(state, port, fixtures);
    await cleanupTestContext(context);
    await removeTlsFixtures(fixtures.dir);
  }
});

test("cn serve refuses a certificate given without its private key", async () => {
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
      "--tls-cert",
      fixtures.serverCertPath,
    ],
    { [API_KEY_ENV_VAR]: TEST_API_KEY },
  );

  try {
    await waitForOutput(state, "Refusing to start", 20000);
    expect(state.proc.nodeChildProcess.exitCode).not.toBe(0);
    expect(state.output).toContain("--tls-key");
    expect(state.output).toContain(TLS_KEY_ENV_VAR);
    expect(state.output).not.toContain("Server started on");
    await expect(
      fetch(`http://${DEFAULT_HOST}:${port}/health`),
    ).rejects.toThrow();
  } finally {
    if (!state.proc.nodeChildProcess.killed) {
      state.proc.nodeChildProcess.kill("SIGKILL");
    }
    await cleanupTestContext(context);
    await removeTlsFixtures(fixtures.dir);
  }
});

test("cn serve refuses a missing certificate file instead of falling back to HTTP", async () => {
  const context = await createTestContext();
  const fixtures = await createTlsFixtures();
  const configPath = await createTestConfig(context, CONFIG_YAML);
  const port = pickPort();
  const missingCert = path.join(fixtures.dir, "absent.crt");

  const state = spawnServe(
    context,
    [
      "--port",
      String(port),
      "--config",
      configPath,
      "--tls-cert",
      missingCert,
      "--tls-key",
      fixtures.serverKeyPath,
    ],
    { [API_KEY_ENV_VAR]: TEST_API_KEY },
  );

  try {
    await waitForOutput(state, "Refusing to start", 20000);
    expect(state.proc.nodeChildProcess.exitCode).not.toBe(0);
    expect(state.output).toContain("absent.crt");
    expect(state.output).toContain("does not exist");
    expect(state.output).toContain("does not fall back to plain HTTP");
    expect(state.output).not.toContain("BEGIN PRIVATE KEY");
    await expect(
      fetch(`http://${DEFAULT_HOST}:${port}/health`),
    ).rejects.toThrow();
  } finally {
    if (!state.proc.nodeChildProcess.killed) {
      state.proc.nodeChildProcess.kill("SIGKILL");
    }
    await cleanupTestContext(context);
    await removeTlsFixtures(fixtures.dir);
  }
});

test("cn serve refuses a certificate/key mismatch before binding the port", async () => {
  const context = await createTestContext();
  const fixtures = await createTlsFixtures();
  const other = await createTlsFixtures();
  const configPath = await createTestConfig(context, CONFIG_YAML);
  const port = pickPort();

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
      other.serverKeyPath,
    ],
    { [API_KEY_ENV_VAR]: TEST_API_KEY },
  );

  try {
    await waitForOutput(state, "does not match", 20000);
    expect(state.proc.nodeChildProcess.exitCode).not.toBe(0);
    expect(state.output).toContain("Refusing to start");
    expect(state.output).not.toContain(fixtures.serverKeyPem.trim());
    expect(state.output).not.toContain(other.serverKeyPem.trim());
    await expect(
      fetch(`http://${DEFAULT_HOST}:${port}/health`),
    ).rejects.toThrow();
  } finally {
    if (!state.proc.nodeChildProcess.killed) {
      state.proc.nodeChildProcess.kill("SIGKILL");
    }
    await cleanupTestContext(context);
    await removeTlsFixtures(fixtures.dir);
    await removeTlsFixtures(other.dir);
  }
});

test("cn serve refuses a non-loopback bind over plain HTTP even with an API key", async () => {
  const context = await createTestContext();
  const configPath = await createTestConfig(context, CONFIG_YAML);
  const port = pickPort();

  const state = spawnServe(
    context,
    ["--port", String(port), "--host", "0.0.0.0", "--config", configPath],
    { [API_KEY_ENV_VAR]: TEST_API_KEY },
  );

  try {
    await waitForOutput(state, "Refusing to start", 20000);
    expect(state.proc.nodeChildProcess.exitCode).not.toBe(0);
    expect(state.output).toContain("plain HTTP");
    expect(state.output).toContain("--allow-insecure-http");
    expect(state.output).not.toContain("Server started on");
    await expect(fetch(`http://127.0.0.1:${port}/health`)).rejects.toThrow();
  } finally {
    if (!state.proc.nodeChildProcess.killed) {
      state.proc.nodeChildProcess.kill("SIGKILL");
    }
    await cleanupTestContext(context);
  }
});
