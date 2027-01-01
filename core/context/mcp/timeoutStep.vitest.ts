import { tmpdir } from "node:os";

import { beforeEach, describe, expect, it, vi } from "vitest";

import type { InternalMcpOptions } from "../..";
import { getEnvPathFromUserShell } from "../../util/shellPath";
import MCPConnection from "./MCPConnection";

// The real one starts a login shell, which can take longer than these timeouts
vi.mock("../../util/shellPath", async (original) => ({
  ...(await original<object>()),
  getEnvPathFromUserShell: vi.fn(),
}));

const options = {
  id: "s",
  name: "stuck",
  command: "node",
  args: ["-e", "setInterval(() => {}, 1000)"],
  timeout: 400,
  // no node process is started to ask about the certificate flag
  requestOptions: { useSystemCa: false },
} as InternalMcpOptions;

const never = () => new Promise<never>(() => {});

/** An editor whose answers never come, except for the calls named in `answers`. */
function ide(answers: Record<string, unknown> = {}) {
  return new Proxy(
    {},
    {
      get: (_t, name: string) =>
        name in answers ? async () => answers[name] : never,
    },
  ) as never;
}

async function failure(conn: MCPConnection) {
  await conn.connectClient(true, new AbortController().signal);
  await conn.dispose();
  return conn.errors.join("\n");
}

describe("a timeout names the step it was stuck on", () => {
  beforeEach(() => {
    vi.mocked(getEnvPathFromUserShell).mockResolvedValue(undefined);
  });

  it("the login shell not giving its PATH", async () => {
    vi.mocked(getEnvPathFromUserShell).mockReturnValue(never());
    const conn = new MCPConnection(
      { ...options, cwd: tmpdir() } as InternalMcpOptions,
      // on Windows the shell is asked only for a WSL remote
      { ide: ide({ getIdeInfo: { remoteName: "wsl" } }) },
    );
    expect(await failure(conn)).toContain("your login shell to give its PATH");
  });

  it("the editor not answering for the working folder", async () => {
    const conn = new MCPConnection(options, { ide: ide() });
    const text = await failure(conn);
    expect(conn.status).toBe("error");
    expect(text).toContain("Connection timed out while waiting for");
    expect(text).toContain("the editor to resolve the working folder");
  });

  it("the editor not answering for its information", async () => {
    const conn = new MCPConnection(
      // absolute on every platform: the folder step must not need the editor
      { ...options, cwd: tmpdir() } as InternalMcpOptions,
      { ide: ide() },
    );
    const text = await failure(conn);
    expect(text).toContain("the editor to answer getIdeInfo");
  });

  it("a server that starts and never answers the handshake", async () => {
    const conn = new MCPConnection(options, {
      ide: ide({ getIdeInfo: { remoteName: "local" } }),
    });
    // an absolute folder and a ready editor: only the server is silent
    (conn as unknown as { resolveCwd: () => Promise<string> }).resolveCwd =
      async () => process.cwd();
    const text = await failure(conn);
    expect(text).toContain("the server to answer the MCP handshake");
  });

  it("keeps the plain message when nothing was being waited for", () => {
    const conn = new MCPConnection(options);
    expect(conn.status).toBe("not-connected");
    expect(conn.errors).toEqual([]);
  });
});
