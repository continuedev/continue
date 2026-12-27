import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * SH3: a policy caller names the shell that will read the command with
 * `executionShell(remoteName)`, not `resolveShell().kind`, which describes
 * this machine and is wrong in a remote window. Only these callers still read
 * the local shell, and each has a reason:
 * - the terminal agent has no editor and so no remote window;
 * - the webview has no process to ask, and lets core classify the call.
 */
const STILL_LOCAL = [
  "extensions/cli/src/permissions/askCountdown.ts",
  "extensions/cli/src/permissions/coreRules.ts",
  "extensions/cli/src/permissions/deadRules.ts",
  "extensions/cli/src/permissions/permissionChecker.ts",
  "extensions/cli/src/permissions/protectedTarget.ts",
  "gui/src/redux/thunks/evaluateToolPolicies.ts",
];

const root = path.resolve(__dirname, "../..");
const roots = [
  "core",
  "extensions/vscode/src",
  "extensions/cli/src",
  "gui/src",
];
const SKIP = new Set(["node_modules", "dist", "out", "build", ".git"]);

function* sources(dir: string): Generator<string> {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (SKIP.has(e.name)) continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) yield* sources(full);
    else if (/\.tsx?$/.test(e.name) && !/\.(vitest|test)\.tsx?$/.test(e.name)) {
      yield full;
    }
  }
}

describe("policy callers use executionShell, not resolveShell().kind (SH3)", () => {
  const found: string[] = [];
  for (const r of roots) {
    for (const file of sources(path.join(root, r))) {
      if (/resolveShell\(\)\.kind/.test(readFileSync(file, "utf8"))) {
        found.push(path.relative(root, file).split(path.sep).join("/"));
      }
    }
  }

  it("reads the local shell only where the list above says so", () => {
    expect(found.sort()).toEqual([...STILL_LOCAL].sort());
  });
});
