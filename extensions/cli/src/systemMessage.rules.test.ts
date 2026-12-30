// File name: systemMessage.rules.test.ts
// © 2026 Schwarzemona All rights reserved.
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { expect, test, vi } from "vitest";

import { env } from "./env.js";

vi.unmock("./systemMessage.js");
const { loadMarkdownRulesWithMetadata } = await import("./systemMessage.js");

vi.mock("./services/ServiceContainer.js", () => ({
  serviceContainer: {
    get: vi.fn().mockResolvedValue({ config: { rules: [] } }),
  },
}));

test("loadMarkdownRulesWithMetadata loads local invokable Markdown rules recursively", () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "cli-rules-"));
  const workspaceDir = path.join(tmpRoot, "workspace");
  const continueHome = path.join(tmpRoot, "continue-home");
  const rulesDir = path.join(workspaceDir, ".continue", "rules", "nested");
  fs.mkdirSync(rulesDir, { recursive: true });
  fs.writeFileSync(
    path.join(rulesDir, "invoke.md"),
    "---\nname: invoke-local\ninvokable: true\n---\nUse the local review rule.\n",
    "utf-8",
  );
  fs.mkdirSync(path.join(continueHome, "rules"), { recursive: true });
  fs.writeFileSync(
    path.join(continueHome, "rules", "always.md"),
    "---\nname: always-local\nalwaysApply: true\n---\nAlways use this rule.\n",
    "utf-8",
  );

  const cwdSpy = vi.spyOn(process, "cwd").mockReturnValue(workspaceDir);
  const originalContinueHome = env.continueHome;
  env.continueHome = continueHome;
  try {
    const rules = loadMarkdownRulesWithMetadata();

    expect(rules).toHaveLength(2);
    expect(rules).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: "invoke-local",
          invokable: true,
          alwaysApply: false,
          rule: "Use the local review rule.",
        }),
        expect.objectContaining({
          name: "always-local",
          alwaysApply: true,
          rule: "Always use this rule.",
        }),
      ]),
    );
  } finally {
    cwdSpy.mockRestore();
    env.continueHome = originalContinueHome;
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
