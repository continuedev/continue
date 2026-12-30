// File name: systemMessage.rules.message.test.ts
// © 2026 Schwarzemona All rights reserved.
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { expect, test, vi } from "vitest";

import { env } from "./env.js";

vi.unmock("./systemMessage.js");
const { constructSystemMessage } = await import("./systemMessage.js");

vi.mock("./services/ServiceContainer.js", () => ({
  serviceContainer: {
    get: vi.fn().mockResolvedValue({ config: { rules: [] } }),
  },
}));

test("constructSystemMessage applies only alwaysApply local Markdown rules", async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "cli-rules-message-"));
  const workspaceDir = path.join(tmpRoot, "workspace");
  const rulesDir = path.join(workspaceDir, ".continue", "rules");
  fs.mkdirSync(rulesDir, { recursive: true });
  fs.writeFileSync(
    path.join(rulesDir, "invoke.md"),
    "---\nname: invoke-local\ninvokable: true\n---\nUse the local review rule.\n",
    "utf-8",
  );
  fs.writeFileSync(
    path.join(rulesDir, "always.md"),
    "---\nname: always-local\nalwaysApply: true\n---\nAlways use this rule.\n",
    "utf-8",
  );

  const cwdSpy = vi.spyOn(process, "cwd").mockReturnValue(workspaceDir);
  const originalContinueHome = env.continueHome;
  env.continueHome = path.join(tmpRoot, "missing-global");
  try {
    const message = await constructSystemMessage(
      "normal",
      undefined,
      undefined,
      false,
    );

    expect(message).not.toContain("Use the local review rule.");
    expect(message).toContain("Always use this rule.");
  } finally {
    cwdSpy.mockRestore();
    env.continueHome = originalContinueHome;
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
