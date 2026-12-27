// Invariants on the test runners' configuration (QA28): a misspelled option is silently ignored,
// and a `vitest` script without `run` waits for input instead of exiting.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (p) => readFileSync(join(root, p), "utf8");

const vitestConfigs = [
  "binary/vitest.config.mts",
  "core/vitest.config.ts",
  "extensions/cli/vitest.config.ts",
  "extensions/vscode/vitest.config.ts",
  "gui/vite.config.ts",
  "packages/config-yaml/vitest.config.ts",
  "packages/fetch/vitest.config.ts",
  "packages/openai-adapters/vitest.config.ts",
  "packages/terminal-security/vitest.config.ts",
].filter((p) => existsSync(join(root, p)));

test("no vitest config sets a bare `timeout` option (the name is testTimeout)", () => {
  for (const p of vitestConfigs) {
    assert.doesNotMatch(read(p), /^\s*timeout\s*:/m, `${p} sets timeout`);
  }
});

test("core and gui state their testTimeout", () => {
  for (const p of ["core/vitest.config.ts", "gui/vite.config.ts"]) {
    assert.match(read(p), /^\s*testTimeout\s*:/m, `${p} has no testTimeout`);
  }
});

test("a package `test` script runs vitest once, not in watch mode", () => {
  const dirs = [
    "packages/config-yaml",
    "packages/fetch",
    "packages/openai-adapters",
    "packages/terminal-security",
  ];
  for (const d of dirs) {
    const file = join(d, "package.json");
    if (!existsSync(join(root, file))) continue;
    const script = JSON.parse(read(file)).scripts?.test ?? "";
    if (/\bvitest\b/.test(script)) {
      assert.match(script, /\bvitest run\b/, `${file}: "${script}"`);
    }
  }
});

// These two files guard how the bench counts and prices the CLI's tokens, which they do only if a
// workflow the merge gate calls runs them (plans/ROADMAP.md row I16).
test("the CLI checks run the bench token-count guards", () => {
  const workflow = read(".github/workflows/cli-pr-checks.yml");
  assert.match(workflow, /node --test bench\/src\/runFacts\.test\.mjs/);
  assert.match(
    workflow,
    /npx vitest run --dir \.\.\/\.\.\/bench\/tier0 processedInput/,
  );
});
