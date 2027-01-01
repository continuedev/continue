import * as fs from "node:fs";
import * as path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { runTerminalCommandTool } from "./runTerminalCommand.js";

// The worker's own global folder (vitest.global-dir-setup.ts)
const permissionsFile = () =>
  path.join(process.env.CONTINUE_GLOBAL_DIR as string, "permissions.yaml");

// A certain mistake for the shell that runs commands here, harmless when run
const REJECTED =
  process.platform === "win32" ? "export FOO=1" : "cat <<EOF\nhello";

async function outcome(command: string): Promise<string> {
  try {
    return String(await runTerminalCommandTool.run({ command }));
  } catch (error) {
    return String(error);
  }
}

describe("Check shell commands in cn", () => {
  afterEach(() => fs.rmSync(permissionsFile(), { force: true }));

  it("runs a command as written while the switch is not turned on", async () => {
    expect(await outcome(REJECTED)).not.toContain("was not run");
  }, 60_000);

  it("does not look for the program while the switch is not turned on", async () => {
    expect(await outcome("nosuchprogramzz9 --version")).not.toContain(
      "was not found (looked in",
    );
  }, 60_000);

  it("stops it once the switch is turned on", async () => {
    fs.writeFileSync(
      permissionsFile(),
      "builtin:\n  check-shell-commands: true\n",
    );
    expect(await outcome(REJECTED)).toContain("was not run");
  }, 60_000);
});
