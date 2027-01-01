import fs from "fs";
import os from "os";
import path from "path";
import { afterEach, describe, expect, it } from "vitest";

import { looseFilesLine } from "./historyScan";
import { canary } from "./scrubForDisk.vitest";
import { runSecretsScan } from "./secretsCli";

/** On Windows the scan reads ACLs with icacls, one process per folder, which a loaded machine makes slow. */
const HISTORY_TIMEOUT = process.platform === "win32" ? 120_000 : 5_000;

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) {
    fs.rmSync(d, { recursive: true, force: true });
  }
});

describe("secrets scan --history", () => {
  it("names the platform's own tool for a file other accounts can reach", () => {
    const files = ["a", "b", "c", "d", "e", "f"];
    const posix = looseFilesLine(files, "linux");
    expect(posix).toContain("6 file(s)");
    expect(posix).toContain("chmod 600");
    expect(posix).toContain("a, b, c, d, e, ...");
    const win = looseFilesLine(["a"], "win32");
    expect(win).toContain("icacls");
    expect(win).toContain("/inheritance:r");
    expect(win).not.toContain("chmod");
    // /inheritance:r leaves an entry made on the file itself.
    expect(win).toContain("/remove:g");
    expect(win).toMatch(/: a$/);
  });

  it.runIf(process.platform === "win32")(
    "says which files it could not check when the access lists cannot be read",
    () => {
      const base = fs.mkdtempSync(path.join(os.tmpdir(), "hist-"));
      dirs.push(base);
      const global = path.join(base, "g");
      fs.mkdirSync(path.join(global, "logs"), { recursive: true });
      fs.writeFileSync(path.join(global, "logs", "cn.log"), "nothing\n");
      const saved = process.env.SystemRoot;
      process.env.SystemRoot = path.join(base, "no-windows-here");
      const lines: string[] = [];
      try {
        runSecretsScan(
          [],
          { history: true, globalDir: global, home: base, known: false },
          { out: (l) => lines.push(l), err: (l) => lines.push(l) },
        );
      } finally {
        process.env.SystemRoot = saved;
      }
      const text = lines.join("\n");
      expect(text).toContain(
        "1 file(s) in 1 folder(s) could not be checked for access by other accounts",
      );
      expect(text).toContain(`icacls "${path.join(global, "logs")}\\*"`);
    },
    HISTORY_TIMEOUT,
  );

  it(
    "finds a canary in our stores, reads Claude Code only on request, never prints the value",
    () => {
      const base = fs.mkdtempSync(path.join(os.tmpdir(), "hist-"));
      dirs.push(base);
      const global = path.join(base, "g");
      const home = path.join(base, "h");
      fs.mkdirSync(path.join(global, "logs"), { recursive: true });
      fs.mkdirSync(path.join(home, ".claude", "projects", "p"), {
        recursive: true,
      });
      const c = canary();
      fs.writeFileSync(
        path.join(global, "logs", "cn.log"),
        `key=${c.anthropic}\n`,
      );
      const tr = path.join(home, ".claude", "projects", "p", "t.jsonl");
      const body = `{"text":"${c.github}"}\n`;
      fs.writeFileSync(tr, body);

      const run = (extra: object) => {
        const lines: string[] = [];
        const code = runSecretsScan(
          [],
          {
            history: true,
            globalDir: global,
            home,
            known: false,
            salt: "s",
            ...extra,
          },
          { out: (l) => lines.push(l), err: (l) => lines.push(l) },
        );
        return { code, text: lines.join("\n") };
      };
      const ours = run({});
      expect(ours.code).toBe(3);
      expect(ours.text).toContain("cn.log");
      expect(ours.text).not.toContain("t.jsonl");
      expect(ours.text).toContain("Rotate");
      const both = run({ includeClaudeCode: true });
      expect(both.text).toContain("t.jsonl");
      for (const v of Object.values(c)) {
        expect(both.text).not.toContain(v);
      }
      expect(fs.readFileSync(tr, "utf8")).toBe(body);
    },
    HISTORY_TIMEOUT,
  );
});
