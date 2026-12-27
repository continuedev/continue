import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { getContinueGlobalPath } from "core/util/paths.js";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";

import { evaluateWithCoreRules } from "./coreRules.js";

const config = path.join(getContinueGlobalPath(), "config.yaml");
const cwd = mkdtempSync(path.join(os.tmpdir(), "large-change-"));

const text = (count: number, word = "line") =>
  Array.from({ length: count }, (_, i) => `${word} ${i}`).join("\n");

const limit = (lines: number) =>
  writeFileSync(
    config,
    `toolPermissions:\n  auto:\n    environment:\n      largeChangeLines: ${lines}\n`,
  );

const existing = (name: string, lines: number) => {
  writeFileSync(path.join(cwd, name), text(lines));
  return name;
};

const run = (
  cliToolName: string,
  args: Record<string, unknown>,
  over: Partial<Parameters<typeof evaluateWithCoreRules>[0]> = {},
) =>
  evaluateWithCoreRules({
    cliToolName,
    args,
    cliPermission: "allow",
    assistantPermissions: { deny: [], ask: [], allow: [] },
    isHeadless: false,
    cwd,
    ...over,
  });

const calls = (lines: number): [string, Record<string, unknown>][] => [
  [
    "Write",
    { filepath: existing("old.txt", lines), content: text(2, "other") },
  ],
  ["Write", { filepath: existing("short.txt", 2), content: text(lines) }],
  [
    "Edit",
    {
      file_path: existing("edit.txt", lines),
      old_string: text(lines),
      new_string: "one",
    },
  ],
  [
    "MultiEdit",
    {
      file_path: existing("multi.txt", lines),
      edits: [
        { old_string: "a", new_string: text(lines / 2) },
        { old_string: "b", new_string: text(lines / 2) },
      ],
    },
  ],
];

describe("the person's largeChangeLines in the CLI agent", () => {
  afterEach(() => rmSync(config, { force: true }));
  afterAll(() => rmSync(cwd, { recursive: true, force: true }));

  it("asks above a lower limit than the default", async () => {
    limit(50);
    for (const [name, args] of calls(60)) {
      const verdict = await run(name, args);
      expect([name, verdict?.decision]).toEqual([name, "ask"]);
      expect(verdict?.reason).toContain("60 changed lines");
    }
  });

  it("does not ask below a higher limit than the default", async () => {
    limit(1000);
    for (const [name, args] of calls(400)) {
      const verdict = await run(name, args);
      expect([name, verdict?.decision]).toEqual([name, "allow"]);
    }
  });

  it("counts the lines of Edit and MultiEdit against the default", async () => {
    for (const [name, args] of calls(400)) {
      const verdict = await run(name, args);
      expect([name, verdict?.decision]).toEqual([name, "ask"]);
    }
  });

  it("uses the limit under the reviewer too, without asking the model", async () => {
    limit(50);
    const reviewer = { chat: vi.fn() };
    for (const [name, args] of calls(60)) {
      const verdict = await run(name, args, {
        autoReview: true,
        reviewer: reviewer as never,
      });
      expect([name, verdict?.decision, verdict?.by]).toEqual([
        name,
        "ask",
        "rules",
      ]);
    }
    expect(reviewer.chat).not.toHaveBeenCalled();
  });
});
