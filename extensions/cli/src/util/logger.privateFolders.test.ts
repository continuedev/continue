import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { aclIsLooselyShared, readWindowsAcl } from "core/util/privateFiles.js";
import { afterEach, describe, expect, it, vi } from "vitest";

/** icacls is a process spawn each time, and a loaded machine makes it slow. */
const SLOW = 120_000;

const saved = {
  CONTINUOUS_GLOBAL_DIR: process.env.CONTINUOUS_GLOBAL_DIR,
  CONTINUE_CLI_TEST: process.env.CONTINUE_CLI_TEST,
};
const dirs: string[] = [];

afterEach(() => {
  for (const [name, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  vi.resetModules();
  for (const dir of dirs.splice(0)) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // the log transport may still hold its file open
    }
  }
});

/** A global folder that does not exist yet, under a parent open to Users. */
function missingGlobalDir(): string {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "cli-private-"));
  dirs.push(parent);
  execFileSync(
    path.join(
      process.env.SystemRoot ?? "C:\\Windows",
      "System32",
      "icacls.exe",
    ),
    [parent, "/grant", "*S-1-5-32-545:(OI)(CI)RX"],
    { stdio: "ignore", windowsHide: true },
  );
  const globalDir = path.join(parent, "global");
  process.env.CONTINUOUS_GLOBAL_DIR = globalDir;
  delete process.env.CONTINUE_CLI_TEST;
  vi.resetModules();
  return globalDir;
}

function expectPrivate(target: string) {
  const acl = readWindowsAcl(target);
  expect(acl, target).toBeDefined();
  expect(aclIsLooselyShared(acl!), target).toBe(false);
}

describe.runIf(process.platform === "win32")(
  "folders the terminal agent makes first",
  () => {
    it(
      "the logger hardens the global folder and logs",
      async () => {
        const globalDir = missingGlobalDir();
        await vi.importActual("./logger.js");
        expect(readWindowsAcl(globalDir)?.isProtected).toBe(true);
        expectPrivate(globalDir);
        expectPrivate(path.join(globalDir, "logs"));
      },
      SLOW,
    );

    it(
      "the session store hardens the sessions folder",
      async () => {
        const globalDir = missingGlobalDir();
        const session = (await vi.importActual(
          "../session.js",
        )) as typeof import("../session.js");
        session.getSessionFilePath();
        expectPrivate(path.join(globalDir, "sessions"));
      },
      SLOW,
    );
  },
);
