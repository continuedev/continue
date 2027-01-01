import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

/**
 * Test-only: a new temporary folder, under the name the operating system
 * itself reports for it.
 *
 * `os.tmpdir()` can be another spelling of the folder: an 8.3 short name on
 * Windows (`C:\Users\RUNNER~1\...` on a hosted runner) or a link on macOS
 * (`/var` to `/private/var`). The product resolves paths with
 * `fs.realpathSync.native` and asks about any path that holds a short name,
 * so a test that keeps the unresolved spelling compares two names of one
 * folder and fails on those machines only. Plain `fs.realpathSync` does not
 * expand a short name; the native call does.
 */
export function testTempDir(
  prefix: string,
  parent: string = os.tmpdir(),
): string {
  return fs.realpathSync.native(fs.mkdtempSync(path.join(parent, prefix)));
}

/**
 * Removes a folder made by `testTempDir`. A process cannot remove its own
 * current directory on Windows, so one that is still inside leaves first.
 */
export function removeTestTempDir(dir: string): void {
  const inside = path.relative(dir, process.cwd());
  if (!inside.startsWith("..") && !path.isAbsolute(inside)) {
    process.chdir(path.dirname(dir));
  }
  fs.rmSync(dir, { recursive: true, force: true });
}

/**
 * Test-only: the 8.3 short name Windows gave the entry `name` of `parent`
 * (`MYLONG~1` for `my long project name`), read from `dir /x`. Undefined when
 * it gave none: the volume has short names turned off, or this is not Windows.
 */
export function windowsShortNameOf(
  parent: string,
  name: string,
): string | undefined {
  if (process.platform !== "win32") return undefined;
  let listing: string;
  try {
    listing = execFileSync("cmd.exe", ["/d", "/c", "dir", "/x", "/a", parent], {
      encoding: "utf8",
    });
  } catch {
    return undefined;
  }
  for (const line of listing.split(/\r?\n/)) {
    if (!line.endsWith(` ${name}`)) continue;
    const before = line.slice(0, -name.length).trim().split(/\s+/).pop() ?? "";
    return /~\d/.test(before) ? before : undefined;
  }
  return undefined;
}

/**
 * Test-only: a new temporary folder on a volume that creates 8.3 short names,
 * or the reason there is none, to put in the title of the skipped suite.
 * Remove the folder with `removeTestTempDir`.
 */
export function shortNameTestDir(prefix: string): {
  dir?: string;
  why?: string;
} {
  if (process.platform !== "win32") {
    return { why: "8.3 short names exist only on Windows" };
  }
  const places = [
    os.tmpdir(),
    path.join(os.homedir(), "AppData", "Local", "Temp"),
  ];
  for (const place of places) {
    let dir: string;
    try {
      dir = testTempDir(prefix, place);
    } catch {
      continue;
    }
    const probe = "probe long folder name";
    fs.mkdirSync(path.join(dir, probe));
    if (windowsShortNameOf(dir, probe)) {
      fs.rmdirSync(path.join(dir, probe));
      return { dir };
    }
    removeTestTempDir(dir);
  }
  return {
    why: `8.3 short names are turned off on the volumes of ${places.join(" and ")}`,
  };
}
