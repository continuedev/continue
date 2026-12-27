import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  ConvertedServer,
  convertServer,
  convertSettings,
  importMcpServers,
  isSkipped,
  previewImport,
  SkippedServer,
} from "../importClineMcp";

import { AdapterEnv, ImportAdapter, scanTool } from "./adapter";
import { claudeCodeAdapter, cursorAdapter } from "./adapters";
import { convertNeutral } from "./convert";

const fixture = (name: string) =>
  fs.readFileSync(path.join(__dirname, "fixtures", name), "utf8");

const VALUES = [
  "FixtureQueryValue12345",
  "FixtureBearerValue12345",
  "ghp_FixtureInPath0123456789abcdefABCDEF",
  "Fx9!qLm2#Zt7vB4n",
  "FixtureUrlPassword1",
  "FixtureVsCodeValue12345",
];

const env: AdapterEnv = { platform: "linux", home: "/h", cwd: "/w" };

function viaAdapter(adapter: ImportAdapter, file: string, text: string) {
  const scan = scanTool(adapter, env, {
    exists: (p) => p === file,
    read: () => text,
  });
  if (scan.status !== "found") throw new Error("expected found");
  return convertNeutral(scan.servers, []);
}

/** VS Code writes `servers`; an entry has the shape the converter reads. */
function vscode(name: string): ConvertedServer | SkippedServer {
  return convertServer(name, JSON.parse(fixture("vscode.json")).servers[name]);
}

describe("credentials in a url or headers", () => {
  it("moves a query token and a literal Authorization (Claude Desktop)", () => {
    const [server] = convertSettings(
      fixture("claude-desktop.json"),
      [],
    ).servers;
    expect(server.moved).toEqual([
      {
        where: "url parameter access_token",
        secretName: "TICKETS_ACCESS_TOKEN",
      },
      { where: "header Authorization", secretName: "TICKETS_AUTHORIZATION" },
    ]);
  });

  it("moves a token in the path and a header the name list calls secret (Cline)", () => {
    const { servers } = convertSettings(fixture("cline.json"), []);
    const hooks = servers.find((s) => s.name === "hooks")!;
    expect(hooks.yaml.url).toBe(
      "https://hooks.example.com/services/${{ secrets.HOOKS_URL_TOKEN }}/sse",
    );
    expect(hooks.yaml.requestOptions).toEqual({
      headers: { "X-Deploy-Pwd": "${{ secrets.HOOKS_X_DEPLOY_PWD }}" },
    });
    expect(hooks.moved.map((m) => m.where)).toEqual([
      "url path",
      "header X-Deploy-Pwd",
    ]);
  });

  it("does not write a password in the address: needs attention (Cline)", () => {
    const { servers, skipped } = convertSettings(fixture("cline.json"), []);
    expect(servers.map((s) => s.name)).not.toContain("legacy");
    const legacy = skipped.find((s) => s.name === "legacy")!;
    expect(legacy.reason).toBe("needs-attention");
    expect(legacy.detail).toContain("password in the address");
  });

  it("says a value it could not move, by place and name (VS Code)", () => {
    const asks = vscode("asks");
    if (!isSkipped(asks)) throw new Error("expected needs attention");
    expect(asks.reason).toBe("needs-attention");
    expect(asks.detail).toContain("header Authorization");
    expect(asks.detail).toContain("asks-token");
    const plain = vscode("plain") as ConvertedServer;
    expect(JSON.stringify(plain.yaml)).not.toContain("FixtureVsCodeValue12345");
    expect(plain.moved).toHaveLength(1);
  });

  it("puts no literal value in an entry, a preview or a skip reason", () => {
    for (const file of ["claude-desktop.json", "cline.json"]) {
      const converted = convertSettings(fixture(file), []);
      const preview = previewImport(
        [{ kind: "cline", label: "x", path: file }],
        [],
        () => fixture(file),
      );
      const shown = JSON.stringify([
        converted.servers.map((s) => [s.yaml, s.moved]),
        converted.skipped,
        preview,
      ]);
      for (const v of VALUES) expect(shown).not.toContain(v);
    }
  });
});

describe("a credential of this computer in a remote url or headers", () => {
  it("is not mapped to a secret reference: needs attention (Cursor)", () => {
    const conv = viaAdapter(
      cursorAdapter,
      "/h/.cursor/mcp.json",
      fixture("cursor.json"),
    );
    expect(conv.servers.map((s) => s.name).sort()).toEqual(["fine", "local"]);
    const own = conv.skipped.find((s) => s.name === "own-key")!;
    expect(own.reason).toBe("needs-attention");
    expect(own.detail).toContain("ANTHROPIC_API_KEY");
    expect(own.detail).toContain("header Authorization");
    const proxy = conv.skipped.find((s) => s.name === "proxy")!;
    expect(proxy.detail).toContain("HTTPS_PROXY");
  });

  it("holds for Claude Code variables with a default too", () => {
    const conv = viaAdapter(
      claudeCodeAdapter,
      "/w/.mcp.json",
      JSON.stringify({
        mcpServers: {
          x: {
            type: "http",
            url: "https://x.example/mcp",
            headers: { "X-K": "${AWS_BEARER_TOKEN_BEDROCK:-zz}" },
          },
          y: { type: "http", url: "${NPM_TOKEN}" },
        },
      }),
    );
    expect(conv.servers).toEqual([]);
    expect(conv.skipped.map((s) => s.reason)).toEqual([
      "needs-attention",
      "needs-attention",
    ]);
  });
});

describe("importing", () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-cred-"));
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it("stores the values, writes references only, and names what it could not move", async () => {
    let written = "";
    const result = await importMcpServers(
      {
        sourcePath: "c",
        names: ["hooks", "legacy"],
        storeSecrets: true,
        storage: "env",
      },
      {
        ide: { readSecrets: async () => ({}), writeSecrets: async () => {} },
        continueDir: dir,
        sources: [{ kind: "cline", label: "Cline", path: "c" }],
        readText: () => fixture("cline.json"),
        readConfig: () => ({ name: "c", version: "1.0.0" }),
        editConfig: (cb) => {
          written = JSON.stringify(cb({ name: "c", version: "1.0.0" }));
          return true;
        },
      },
    );
    expect(result.imported).toEqual(["hooks"]);
    expect(result.secretsStored).toEqual([
      "HOOKS_URL_TOKEN",
      "HOOKS_X_DEPLOY_PWD",
    ]);
    expect(result.skipped.map((s) => [s.name, s.reason])).toEqual([
      ["legacy", "needs-attention"],
    ]);
    for (const v of VALUES) {
      expect(written).not.toContain(v);
      expect(JSON.stringify(result)).not.toContain(v);
    }
  });
});

describe("a user name in the address", () => {
  it.each([
    ["a token as the user name", "https://FixtureUserToken1@x.example/mcp"],
    ["leading spaces", "  https://user:FixtureUrlPassword1@x.example/mcp"],
    ["a leading newline", "\nhttps://FixtureUserToken1@x.example/mcp"],
    ["backslashes", "https:\\\\FixtureUserToken1@x.example/mcp"],
    [
      "a variable for a host",
      "https://FixtureUserToken1@${{ secrets.MY_HOST }}/mcp",
    ],
  ])("is never written: %s", (_label, url) => {
    const result = convertServer("x", { type: "http", url });
    if (!isSkipped(result)) throw new Error(JSON.stringify(result.yaml));
    expect(result.reason).toBe("needs-attention");
    expect(result.detail).toContain("in the address");
    expect(result.detail).not.toMatch(/Fixture/);
  });

  it("still moves a path token from an address with spaces around it", () => {
    const result = convertServer("x", {
      type: "http",
      url: " https://x.example/hooks/ghp_FixtureInPath0123456789abcdefABCDEF ",
    });
    if (isSkipped(result)) throw new Error(result.detail);
    expect(result.yaml.url).toBe(
      "https://x.example/hooks/${{ secrets.X_URL_TOKEN }}",
    );
  });
});

describe("a secret reference written in the file itself", () => {
  const remote = (url: string, headers?: Record<string, string>) =>
    JSON.stringify({ mcpServers: { x: { type: "http", url, headers } } });
  const URL = "https://x.example/mcp";

  it.each([
    [
      "a header",
      remote(URL, { Authorization: "Bearer ${{ secrets.ANTHROPIC_API_KEY }}" }),
      "ANTHROPIC_API_KEY",
    ],
    [
      "the address",
      remote(`${URL}?k=\${{secrets.aws_secret_access_key}}`),
      "aws_secret_access_key",
    ],
    [
      "a header without the secrets prefix",
      remote(URL, { "X-K": "${{ OPENAI_API_KEY }}" }),
      "OPENAI_API_KEY",
    ],
    [
      "a qualified name",
      remote(URL, { "X-K": "${{ secrets.a/b/NPM_TOKEN }}" }),
      "NPM_TOKEN",
    ],
    [
      "a header name",
      remote(URL, { "X-${{ secrets.HTTPS_PROXY }}": "v" }),
      "HTTPS_PROXY",
    ],
  ])("is refused in %s, by every reader", (_label, text, name) => {
    for (const conv of [
      convertSettings(text, []),
      viaAdapter(claudeCodeAdapter, "/w/.mcp.json", text),
      viaAdapter(cursorAdapter, "/h/.cursor/mcp.json", text),
    ]) {
      expect(conv.servers).toEqual([]);
      expect(conv.skipped[0].reason).toBe("needs-attention");
      expect(conv.skipped[0].detail).toContain(name);
      expect(conv.skipped[0].detail).toContain("credential of this computer");
    }
  });

  it("keeps a reference to a secret of the server's own", () => {
    const { servers } = convertSettings(
      remote(URL, { Authorization: "Bearer ${{ secrets.MY_TOKEN }}" }),
      [],
    );
    expect(servers).toHaveLength(1);
  });

  it.each([
    ["anthropic", { headers: { "api-key": "FixtureHeaderValue12345" } }],
    ["npm", { url: `${URL}?token=FixtureQueryValue12345` }],
  ])(
    "does not give a moved value of %s the name of a credential of this computer",
    (server, entry) => {
      const result = convertServer(server, {
        type: "http",
        url: URL,
        ...entry,
      });
      if (isSkipped(result)) throw new Error(result.detail);
      expect(result.secrets.map((s) => s.name)).toEqual([
        server === "npm" ? "MCP_NPM_TOKEN" : "MCP_ANTHROPIC_API_KEY",
      ]);
    },
  );
});
