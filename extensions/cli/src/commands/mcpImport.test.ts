import * as fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as YAML from "yaml";

import { mcpCommand, type McpIo } from "./mcp.js";

/* `continuous mcp import`, with the home folder pointed at a temp folder. */

const TOKEN = "ghp_" + "CliImport0123456789abcdefABCDEF012345";

let dir: string;
let file: string;
let out: string[];
let asked: string[];

const io = (answer: boolean): McpIo => ({
  out: (l) => out.push(l),
  err: (l) => out.push(l),
  confirm: async (q) => {
    asked.push(q);
    return answer;
  },
});

const run = (answer: boolean, extra: Record<string, unknown> = {}) =>
  mcpCommand(
    "import",
    [],
    {
      configFile: file,
      continueDir: dir,
      projectDir: path.join(dir, "project"),
      ...extra,
    },
    io(answer),
  );

const servers = () => YAML.parse(fs.readFileSync(file, "utf8")).mcpServers;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-cli-import-"));
  const home = path.join(dir, "home");
  for (const name of ["HOME", "USERPROFILE"]) vi.stubEnv(name, home);
  vi.stubEnv("APPDATA", path.join(home, "AppData", "Roaming"));
  fs.mkdirSync(path.join(home, ".cursor"), { recursive: true });
  fs.writeFileSync(
    path.join(home, ".cursor", "mcp.json"),
    JSON.stringify({
      mcpServers: {
        cur: {
          command: "node",
          args: ["c.js"],
          env: { API_TOKEN: TOKEN },
        },
      },
    }),
  );
  file = path.join(dir, "config.yaml");
  fs.writeFileSync(file, "name: c\nversion: 1.0.0\nschema: v1\n");
  out = [];
  asked = [];
});

afterEach(() => {
  vi.unstubAllEnvs();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("continuous mcp import", () => {
  it("lists what it would import and writes nothing without a yes", async () => {
    expect(await run(false)).toBe(1);
    expect(asked).toHaveLength(1);
    expect(out.join("\n")).toContain("node c.js");
    expect(out.join("\n")).not.toContain(TOKEN);
    expect(servers()).toBeUndefined();
  });

  it("imports after a yes, the credential in .env", async () => {
    expect(await run(true)).toBe(0);
    expect(servers()[0].env.API_TOKEN).toBe("${{ secrets.CUR_API_TOKEN }}");
    expect(fs.readFileSync(path.join(dir, ".env"), "utf8")).toContain(TOKEN);
  });

  it("asks nothing and writes nothing on --dry-run", async () => {
    expect(await run(true, { dryRun: true })).toBe(0);
    expect(asked).toHaveLength(0);
    expect(servers()).toBeUndefined();
  });

  it("reads only the tool named by --from", async () => {
    expect(await run(true, { from: "claude-desktop" })).toBe(1);
    expect(servers()).toBeUndefined();
  });
});
