// File name: serve-auth.test.ts
// © 2026 Schwarzemona All rights reserved.
import { execaNode, type Subprocess } from "execa";
import fs from "fs/promises";
import path from "path";

import { API_KEY_ENV_VAR, DEFAULT_HOST } from "../commands/serve.auth.js";
import {
  cleanupTestContext,
  createTestConfig,
  createTestContext,
  type CLITestContext,
} from "../test-helpers/cli-helpers.js";

/**
 * End-to-end checks against a real `cn serve` process, so the wiring of the
 * guard, the bind address and the startup output are verified together.
 */

const TEST_API_KEY = "e2e-serve-api-key-4b7d21";

const CONFIG_YAML = `name: Serve Auth Test
version: 1.0.0
schema: v1
models:
  - name: serve-auth-test-model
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
      // Let any buffered stdout/stderr chunks flush before declaring failure.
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

async function stopServe(state: ServeProcess, baseUrl: string): Promise<void> {
  try {
    await fetch(`${baseUrl}/exit`, {
      method: "POST",
      headers: { Authorization: `Bearer ${TEST_API_KEY}` },
    });
  } catch {
    // Already gone.
  }

  if (!state.proc.nodeChildProcess.killed) {
    state.proc.nodeChildProcess.kill("SIGKILL");
  }
}

test("cn serve enforces bearer authentication on every endpoint except /health", async () => {
  const context = await createTestContext();
  const configPath = await createTestConfig(context, CONFIG_YAML);
  const port = pickPort();
  const baseUrl = `http://${DEFAULT_HOST}:${port}`;

  const state = spawnServe(
    context,
    ["--port", String(port), "--config", configPath],
    { [API_KEY_ENV_VAR]: TEST_API_KEY },
  );

  try {
    // The startup banner must show the address actually bound, not a fixed name.
    await waitForOutput(
      state,
      `Server started on http://${DEFAULT_HOST}:${port}`,
    );
    expect(state.output).not.toContain(TEST_API_KEY);

    const health = await fetch(`${baseUrl}/health`);
    expect(health.status).toBe(200);
    expect(await health.json()).toEqual({ ok: true });

    const noKey = await fetch(`${baseUrl}/state`);
    expect(noKey.status).toBe(401);
    expect(noKey.headers.get("www-authenticate")).toBe("Bearer");
    expect(await noKey.json()).toEqual({ error: "unauthorized" });

    const wrongKey = await fetch(`${baseUrl}/state`, {
      headers: { Authorization: "Bearer wrong-key" },
    });
    expect(wrongKey.status).toBe(401);
    expect(await wrongKey.json()).toEqual({ error: "unauthorized" });

    const authorized = await fetch(`${baseUrl}/state`, {
      headers: { Authorization: `Bearer ${TEST_API_KEY}` },
    });
    expect(authorized.status).toBe(200);
    const snapshot = (await authorized.json()) as {
      session?: {
        history?: { message?: { role?: string; content?: string } }[];
      };
      isProcessing?: boolean;
      messageQueueLength?: number;
    };
    expect(typeof snapshot.isProcessing).toBe("boolean");
    expect(snapshot.session?.history).toBeDefined();

    // An unauthenticated POST /message must not queue anything: the state stays
    // free of the sentinel text and the queue length stays 0.
    const rejectedMessage = await fetch(`${baseUrl}/message`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: "SENTINEL-unauthorized-message" }),
    });
    expect(rejectedMessage.status).toBe(401);
    expect(await rejectedMessage.json()).toEqual({ error: "unauthorized" });

    const afterRejection = await fetch(`${baseUrl}/state`, {
      headers: { Authorization: `Bearer ${TEST_API_KEY}` },
    });
    const afterSnapshot = (await afterRejection.json()) as {
      session?: {
        history?: { message?: { role?: string; content?: string } }[];
      };
      messageQueueLength?: number;
    };
    expect(afterSnapshot.messageQueueLength).toBe(0);
    const queued = (afterSnapshot.session?.history ?? []).some(
      (item) =>
        item.message?.role === "user" &&
        item.message?.content === "SENTINEL-unauthorized-message",
    );
    expect(queued).toBe(false);

    // The process never echoes the key value; the only "Bearer" mention in the
    // banner is the documented placeholder, never a real token.
    expect(state.output).not.toContain(TEST_API_KEY);
    const bearerTokens = Array.from(
      state.output.toLowerCase().matchAll(/bearer\s+(\S+)/g),
    ).map((match) => match[1] ?? "");
    expect(bearerTokens.every((token) => token.startsWith("<"))).toBe(true);

    // The on-disk log stays free of the key as well.
    const logPath = path.join(context.testDir, ".continue", "logs", "cn.log");
    try {
      const logContents = await fs.readFile(logPath, "utf8");
      expect(logContents).not.toContain(TEST_API_KEY);
    } catch {
      // No log file written for this run.
    }
  } finally {
    await stopServe(state, baseUrl);
    await cleanupTestContext(context);
  }
});

test("cn serve starts unauthenticated on loopback when no API key is set", async () => {
  const context = await createTestContext();
  const configPath = await createTestConfig(context, CONFIG_YAML);
  const port = pickPort();
  const baseUrl = `http://${DEFAULT_HOST}:${port}`;

  const state = spawnServe(context, [
    "--port",
    String(port),
    "--config",
    configPath,
  ]);

  try {
    await waitForOutput(state, "Server started on");
    expect(state.output).toContain("Authentication: not required");
    expect(state.output).toContain(API_KEY_ENV_VAR);

    const health = await fetch(`${baseUrl}/health`);
    expect(health.status).toBe(200);

    const stateWithoutKey = await fetch(`${baseUrl}/state`);
    expect(stateWithoutKey.status).toBe(200);
  } finally {
    await stopServe(state, baseUrl);
    await cleanupTestContext(context);
  }
});

test("cn serve refuses a non-loopback bind when no API key is set", async () => {
  const context = await createTestContext();
  const configPath = await createTestConfig(context, CONFIG_YAML);
  const port = pickPort();

  const state = spawnServe(context, [
    "--port",
    String(port),
    "--host",
    "0.0.0.0",
    "--config",
    configPath,
  ]);

  try {
    await waitForOutput(state, API_KEY_ENV_VAR, 20000);

    expect(state.proc.nodeChildProcess.exitCode).not.toBe(0);
    expect(state.output).toContain("Refusing to start");
    expect(state.output).toContain("0.0.0.0");
    expect(state.output).toContain(DEFAULT_HOST);
    expect(state.output).not.toContain("Server started on");

    // Nothing is listening on that port.
    await expect(fetch(`http://127.0.0.1:${port}/health`)).rejects.toThrow();
  } finally {
    if (!state.proc.nodeChildProcess.killed) {
      state.proc.nodeChildProcess.kill("SIGKILL");
    }
    await cleanupTestContext(context);
  }
});
