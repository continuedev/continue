import fs from "node:fs";
import path from "node:path";

import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { env } from "../env.js";

import { constructStdioTransport } from "./mcpTransports.js";
import type { MCPConnectionInfo } from "./types.js";

vi.mock("@modelcontextprotocol/sdk/client/stdio.js", () => ({
  StdioClientTransport: vi.fn(function StdioClientTransport(this: {
    stderr: null;
  }) {
    this.stderr = null;
  }),
}));

const CONFIG = path.join(env.continueHome, "config.yaml");

const HOST: Record<string, string> = {
  HTTP_PROXY: "http://proxy.example:3128",
  HTTPS_PROXY: "http://someone:pw@proxy.example:3128",
  SSL_CERT_FILE: "/etc/ca.pem",
  SSL_CERT_DIR: "/etc/ssl/certs",
  UV_CACHE_DIR: "/cache/uv",
  MY_PLAIN_VAR: "plain",
};

function started(extra: Record<string, unknown> = {}) {
  vi.mocked(StdioClientTransport).mockClear();
  constructStdioTransport(
    { name: "server", command: "node", args: ["s.js"], ...extra },
    { warnings: [] } as unknown as MCPConnectionInfo,
  );
  return (
    vi.mocked(StdioClientTransport).mock.calls[0]?.[0] as {
      env: Record<string, string>;
    }
  ).env;
}

function ownConfig(lines: string[]) {
  fs.mkdirSync(env.continueHome, { recursive: true });
  fs.writeFileSync(
    CONFIG,
    ["name: Mine", "version: 0.0.1", "schema: v1", ...lines, ""].join("\n"),
  );
}

describe("the standard variables of a local server in cn", () => {
  let before: NodeJS.ProcessEnv;
  let configBefore: string | undefined;

  beforeEach(() => {
    before = { ...process.env };
    Object.assign(process.env, HOST);
    configBefore = fs.existsSync(CONFIG)
      ? fs.readFileSync(CONFIG, "utf8")
      : undefined;
    fs.rmSync(CONFIG, { force: true });
  });

  afterEach(() => {
    for (const name of Object.keys(HOST)) {
      if (before[name] === undefined) delete process.env[name];
      else process.env[name] = before[name];
    }
    if (configBefore === undefined) fs.rmSync(CONFIG, { force: true });
    else fs.writeFileSync(CONFIG, configBefore);
  });

  it("are inherited when nothing is set", () => {
    const got = started();
    expect(got.HTTP_PROXY).toBe(HOST.HTTP_PROXY);
    expect(got.UV_CACHE_DIR).toBe(HOST.UV_CACHE_DIR);
    expect(got.MY_PLAIN_VAR).toBe("plain");
  });

  it("are kept from a server with envDefaults: false", () => {
    const got = started({ envDefaults: false });
    expect(got.HTTP_PROXY).toBeUndefined();
    expect(got.SSL_CERT_FILE).toBeUndefined();
    expect(got.UV_CACHE_DIR).toBeUndefined();
    // Not a standard name: cn hands its environment on as before
    expect(got.MY_PLAIN_VAR).toBe("plain");
  });

  it("still reach such a server when it names them itself", () => {
    const got = started({
      envDefaults: false,
      envPassthrough: ["HTTP_PROXY"],
      env: { UV_CACHE_DIR: "/mine" },
    });
    expect(got.HTTP_PROXY).toBe(HOST.HTTP_PROXY);
    expect(got.UV_CACHE_DIR).toBe("/mine");
    expect(got.SSL_CERT_FILE).toBeUndefined();
  });

  it("are the ones in the person's mcpEnvPassthrough, where set", () => {
    ownConfig(["mcpEnvPassthrough: [SSL_CERT_FILE]"]);
    const got = started();
    expect(got.SSL_CERT_FILE).toBe(HOST.SSL_CERT_FILE);
    expect(got.HTTP_PROXY).toBeUndefined();
    expect(got.UV_CACHE_DIR).toBeUndefined();
    expect(got.MY_PLAIN_VAR).toBe("plain");
  });

  it("are none with mcpEnvPassthrough: []", () => {
    ownConfig(["mcpEnvPassthrough: []"]);
    const got = started();
    expect(got.HTTP_PROXY).toBeUndefined();
    expect(got.SSL_CERT_FILE).toBeUndefined();
  });

  it("leave out SSL_CERT_DIR beside the server's own CA bundle, unless it names it", () => {
    const bundle = path.resolve("corp.pem");
    const requestOptions = { caBundlePath: bundle };
    expect(started().SSL_CERT_DIR).toBe(HOST.SSL_CERT_DIR);
    const got = started({ requestOptions });
    expect(got.SSL_CERT_FILE).toBe(bundle);
    expect(got.SSL_CERT_DIR).toBeUndefined();
    expect(
      started({ requestOptions, envPassthrough: ["SSL_CERT_DIR"] })
        .SSL_CERT_DIR,
    ).toBe(HOST.SSL_CERT_DIR);
    ownConfig(["mcpEnvPassthrough: [SSL_CERT_DIR]"]);
    expect(started({ requestOptions }).SSL_CERT_DIR).toBeUndefined();
  });

  it("include a listed name cn would withhold, for a server of your own config only", () => {
    ownConfig([
      "mcpEnvPassthrough: [HTTPS_PROXY]",
      "mcpServers:",
      "  - name: server",
      "    command: node",
    ]);
    expect(started().HTTPS_PROXY).toBe(HOST.HTTPS_PROXY);
    expect(started({ name: "from-elsewhere" }).HTTPS_PROXY).toBeUndefined();
  });

  it.runIf(process.platform === "win32")(
    "keep a listed name whatever its case, where names ignore it",
    () => {
      ownConfig(["mcpEnvPassthrough: [HTTP_PROXY]"]);
      const got = started({ name: "from-elsewhere" });
      expect(got.HTTP_PROXY).toBe(HOST.HTTP_PROXY);
      expect(got.SSL_CERT_FILE).toBeUndefined();
    },
  );
});
