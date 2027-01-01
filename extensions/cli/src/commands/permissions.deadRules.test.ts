import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { permissionsCommand } from "./permissions.js";

let dir: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "cli-dead-rules-"));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

function list(
  files: { permissions?: string[]; config?: string[] },
  json = false,
) {
  const configFile = path.join(dir, "config.yaml");
  const permissionsFile = path.join(dir, "permissions.yaml");
  fs.writeFileSync(configFile, ["name: t", ...(files.config ?? [])].join("\n"));
  fs.writeFileSync(permissionsFile, (files.permissions ?? []).join("\n"));
  const out: string[] = [];
  permissionsCommand(
    "list",
    [],
    { configFile, permissionsFile, cwd: dir, json },
    { out: (l) => out.push(l), err: (l) => out.push(l) },
  );
  return out.join("\n");
}

/** The lines printed for one rule: its own and the indented ones under it. */
function ruleBlock(text: string, start: string): string {
  const lines = text.split("\n");
  const at = lines.findIndex((l) => l.startsWith(`  ${start}  [`));
  const withDecision =
    at >= 0 ? at : lines.findIndex((l) => l.startsWith(`  ${start} `));
  expect(withDecision, `no line for ${start} in:\n${text}`).toBeGreaterThan(-1);
  const block = [lines[withDecision]];
  for (let i = withDecision + 1; lines[i]?.startsWith("        "); i++) {
    block.push(lines[i]);
  }
  return block.join("\n");
}

const DEAD = /never matches: |may never match: |shadowed: /;

describe("permissions list marks rules that can never apply", () => {
  it.each([
    ["bash(ls)", 'cn calls this tool "Bash"'],
    ["runTerminalCommand(ls)", 'cn calls this tool "Bash"'],
    ["mcp__github__search", "server_tool"],
    ["Checklist(x)", "brackets"],
    ["Bash(npm ci && npm test)", "more than one command"],
    ["Bash(npm test > out.txt)", "redirect"],
    ["Bash(effect:network)", "allow rule written this way"],
    ['Bash(node -e "run()")', "cannot read"],
  ])("unknown or malformed in permissions.yaml: %s", (rule, why) => {
    const text = list({
      permissions: ["allow:", `  - ${JSON.stringify(rule)}`],
    });
    const block = ruleBlock(text, `ALLOW ${rule}`);
    expect(block).toContain("never matches: ");
    expect(block).toContain(why);
    expect(block).toContain("dead");
  });

  it("says an unknown name matches only if an MCP server has that tool", () => {
    const block = ruleBlock(
      list({ permissions: ["allow:", "  - Shel"] }),
      "ALLOW Shel",
    );
    expect(block).toContain("may never match: ");
    expect(block).toContain("MCP");
  });

  it("marks a CLI tool name written in config.yaml", () => {
    const block = ruleBlock(
      list({
        config: ["toolPermissions:", "  deny:", "    - Bash(rm *)"],
      }),
      "DENY  Bash(rm *)",
    );
    expect(block).toContain("never matches: ");
    expect(block).toContain('"runTerminalCommand"');
  });

  it.each([
    [["exclude:", "  - Bash", "allow:", "  - Bash(ls)"], "ALLOW Bash(ls)"],
    [
      ["exclude:", "  - Bash(git *)", "allow:", "  - Bash(git push*)"],
      "ALLOW Bash(git push*)",
    ],
    [["ask:", "  - Write", "allow:", "  - Write"], "ALLOW Write"],
    [["exclude:", "  - '*'", "allow:", "  - Read"], "ALLOW Read"],
    [["ask:", "  - Edit", "  - Edit"], "ASK   Edit"],
  ])("shadowed in permissions.yaml: %j", (permissions, rule) => {
    const text = list({ permissions });
    const lines = text.split("\n").filter((l) => l.startsWith(`  ${rule} `));
    // the shadowed rule is the later of the two when the text is the same
    expect(text).toContain("shadowed: ");
    expect(lines.join("\n")).toContain("dead");
  });

  it("names the config.yaml or floor rule that shadows an allow", () => {
    const text = list({
      permissions: [
        "floor:",
        "  - runTerminalCommand(terraform *)",
        "allow:",
        "  - Bash(terraform apply)",
      ],
      config: ["toolPermissions:", "  ask:", "    - runTerminalCommand(npm *)"],
    });
    expect(ruleBlock(text, "ALLOW Bash(terraform apply)")).toContain(
      "shadowed: the deny rule runTerminalCommand(terraform *)",
    );
  });

  it("marks nothing on rules that work, and no CLI name as unknown", () => {
    const text = list({
      permissions: [
        "allow:",
        "  - Bash(npm test)",
        "  - Bash(git log*)",
        "  - Write(src/**)",
        "  - Checklist",
        "ask:",
        "  - Bash(git push*)",
        "  - Edit",
        "exclude:",
        "  - Fetch",
        "  - '*_delete'",
      ],
      config: [
        "toolPermissions:",
        "  deny:",
        "    - runTerminalCommand(rm *)",
        "  allow:",
        "    - readFile(docs/**)",
      ],
    });
    for (const rule of [
      "ALLOW Bash(npm test)",
      "ALLOW Bash(git log*)",
      "ALLOW Write(src/**)",
      "ALLOW Checklist",
      "ASK   Bash(git push*)",
      "ASK   Edit",
      "DENY  Fetch",
      "DENY  *_delete",
      "DENY  runTerminalCommand(rm *)",
      "ALLOW readFile(docs/**)",
    ]) {
      const block = ruleBlock(text, rule);
      expect(block, block).not.toMatch(DEAD);
      expect(block, block).not.toContain("Cannot be read");
      expect(block, block).not.toContain("not a tool name");
    }
  });

  it("carries the mark in --json", () => {
    const report = JSON.parse(
      list({ permissions: ["allow:", "  - bash(ls)"] }, true),
    );
    const rule = report.rules.find((r: any) => r.raw === "bash(ls)");
    expect(rule.dead.reason).toContain('"Bash"');
    const inArea = report.areas.tools.rules.concat(report.unscoped);
    expect(inArea.find((r: any) => r.raw === "bash(ls)").dead).toEqual(
      rule.dead,
    );
  });

  it("notes an entry that is not text, which cn skips", () => {
    const text = list({
      permissions: ["allow:", "  - Bash(echo a: b)"],
    });
    expect(text).toContain("note: permissions.yaml: allow entry");
    expect(text).toContain("is not a string");
  });
});
