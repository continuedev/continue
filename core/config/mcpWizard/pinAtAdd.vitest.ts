import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import type { MCPServer } from "@continuedev/config-yaml";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as YAML from "yaml";

import type { InternalMcpOptions } from "../..";
import MCPConnection from "../../context/mcp/MCPConnection";
import { pinKey, setToolPinStore } from "../../context/mcp/mcpToolPins";
import { MemoryToolPinStore } from "../../context/mcp/toolPinning";
import { convertYamlMcpConfigToInternalMcpOptions } from "../yaml/yamlToContinueConfig";

import { registerMcpWizardHandlers } from "./protocolHandlers";
import type { McpServerDraft } from "./types";

// The real launch path asks the login shell for PATH on macOS and Linux
vi.mock("../../util/shellPath", () => ({
  getEnvPathFromUserShell: vi.fn().mockResolvedValue(undefined),
}));

/*
  MCPW16: "Add" records the tools the test showed and the launch definition.
  The saved file is then loaded as the config loader loads it and a real
  connection is made to the repository's mock server.
*/

const MOCK = path.join(__dirname, "../../context/mcp/mockStdioMcpServer.mjs");
const SECRET = "FixtureLaunchSecret12345";

let dir: string;
let store: MemoryToolPinStore;
let handlers: Map<string, (msg: { data: any }) => Promise<any>>;
const connections: MCPConnection[] = [];

const configPath = () => path.join(dir, "config.yaml");
const call = (name: string, data: unknown) =>
  handlers.get(name)!({ data: JSON.parse(JSON.stringify(data)) });

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-pin-add-"));
  fs.writeFileSync(configPath(), "name: c\nversion: 1.0.0\nschema: v1\n");
  store = new MemoryToolPinStore();
  setToolPinStore(store);
  handlers = new Map();
  registerMcpWizardHandlers(
    ((name: string, h: any) => handlers.set(name, h)) as never,
    {
      configPath,
      continueDir: () => dir,
      projectDir: async () => undefined,
      ide: { readSecrets: async () => ({}), writeSecrets: async () => {} },
      secretStorage: async () => "env",
      reload: async () => {},
    },
  );
});

afterEach(async () => {
  await Promise.allSettled(connections.splice(0).map((c) => c.disconnect()));
  setToolPinStore(undefined);
  fs.rmSync(dir, { recursive: true, force: true });
});

const draft = (mode = "normal"): McpServerDraft => ({
  name: "mock",
  transport: "stdio",
  command: process.execPath,
  args: [MOCK, "--api-key", SECRET],
  secretArgs: [2],
  env: [{ name: "MOCK_MCP_MODE", value: mode, secret: false }],
  headers: [],
});

/** The saved entry, loaded as the config loader loads it. */
function loaded(env?: Record<string, string>): InternalMcpOptions {
  const dotenv = fs.readFileSync(path.join(dir, ".env"), "utf8");
  const text = fs
    .readFileSync(configPath(), "utf8")
    .replace(/\$\{\{\s*secrets\.(\w+)\s*\}\}/g, (_m, name: string) =>
      new RegExp(`^${name}=(.*)$`, "m").exec(dotenv)![1].replace(/^"|"$/g, ""),
    );
  const entry = YAML.parse(text).mcpServers[0] as MCPServer;
  const options = convertYamlMcpConfigToInternalMcpOptions(entry);
  options.configSource = "user";
  if (env && "env" in options) options.env = { ...options.env, ...env };
  return options;
}

async function connect(options: InternalMcpOptions) {
  const conn = new MCPConnection(options);
  connections.push(conn);
  await conn.connectClient(true, new AbortController().signal);
  expect(conn.getStatus().status).toBe("connected");
  return conn;
}

async function addTested(mode = "normal", approveTools = true) {
  const tested = await call("mcp/probe", { draft: draft(mode), consent: true });
  expect(tested.result.ok).toBe(true);
  const saved = await call("mcp/save", { draft: draft(mode), approveTools });
  expect(saved.ok).toBe(true);
  return saved;
}

describe("Add pins what the test showed", () => {
  it("offers the shown tools on first connect, and hides a later one", async () => {
    const saved = await addTested();
    expect(saved.approved).toEqual({
      tools: ["tool_0", "tool_1"],
      waiting: [],
    });
    expect(JSON.stringify(saved)).not.toContain(SECRET);

    const first = await connect(loaded());
    expect([...first.pendingTools]).toEqual([]);
    expect([...first.changedTools]).toEqual([]);

    // The same launch, a server that now lists five tools
    const later = await connect(loaded({ MOCK_MCP_MODE: "paged" }));
    expect([...later.pendingTools]).toEqual([
      ["tool_2", "added"],
      ["tool_3", "added"],
      ["tool_4", "added"],
    ]);
  });

  it("pins the launch: a changed command line asks again", async () => {
    await addTested();
    const options = loaded() as InternalMcpOptions & { args: string[] };
    options.args = [...options.args, "--also"];
    const conn = await connect(options);
    expect(conn.changedTools.get("tool_0")?.kind).toBe("launch");
  });

  it("records nothing when the person did not approve", async () => {
    const saved = await addTested("normal", false);
    expect(saved.approved).toBeUndefined();
    expect(await store.get(pinKey(loaded()))).toBeUndefined();
  });

  it("records nothing, and says why, for a definition that was not the one tested", async () => {
    await call("mcp/probe", { draft: draft(), consent: true });
    const saved = await call("mcp/save", {
      draft: { ...draft(), args: [MOCK] },
      approveTools: true,
    });
    expect(saved.ok).toBe(true);
    expect(saved.approved).toBeUndefined();
    expect(saved.warnings.join(" ")).toContain("Approve");
    expect(await store.get("mock@user")).toBeUndefined();
  });

  it("leaves a tool whose text reads like instructions waiting", async () => {
    const saved = await addTested("hostile");
    expect(saved.approved.waiting).toContain("get_file");
    expect(saved.approved.tools).toContain("long");
    const conn = await connect(loaded());
    expect(conn.pendingTools.get("get_file")).toBe("added");
    expect(conn.pendingTools.has("long")).toBe(false);
  });

  it("replaces approvals an earlier server of the same name left", async () => {
    await store.set({
      serverId: "mock@user",
      tools: { old_tool: "x" },
      approvedAt: "2026-01-01T00:00:00.000Z",
    });
    await addTested();
    expect(Object.keys((await store.get("mock@user"))!.tools)).toEqual([
      "tool_0",
      "tool_1",
    ]);
  });
});
