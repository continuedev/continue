import * as fs from "node:fs";
import * as path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  removeTestTempDir,
  shortNameTestDir,
  windowsShortNameOf,
} from "../../util/testTempDir";
import { deputyCallHit } from "./deputyCall";
import { protectedReason } from "./protected";
import { findProtected } from "./protectedCall";
import { policyFileHit } from "./selfProtect";

/**
 * The file system's answer about an 8.3 short name holds only for the place it
 * was asked about. A relative name with no working directory was never looked
 * up, and a command can change directory before it uses one, so both are still
 * judged by their shape.
 */
const HOME = "C:/Users/me";

const command = (text: string, home: string, cwd?: string) => ({
  toolName: "run_terminal_command",
  parsedArgs: { command: text },
  home,
  cwd,
  roots: cwd ? [cwd] : undefined,
  shell: "powershell" as const,
});

const DELETES = [
  "Remove-Item CONTIN~1 -Recurse -Force",
  "Remove-Item .\\CONTIN~1 -Recurse -Force",
  "Rename-Item ./CONTIN~1 x",
];

describe("a short name with no working directory", () => {
  it.each(DELETES)("locks %s", (text) => {
    expect(policyFileHit(command(text, HOME))).toBeDefined();
    expect(policyFileHit(command(text, HOME, "file:///C:/w"))).toBeDefined();
  });

  it("locks it in an MCP argument and a file tool", () => {
    expect(
      policyFileHit({
        toolName: "mcp_delete",
        parsedArgs: { path: "CONTIN~1" },
        mcp: {},
        home: HOME,
      }),
    ).toBeDefined();
    expect(
      policyFileHit({
        toolName: "create_new_file",
        parsedArgs: { filepath: ".\\CONTIN~1" },
        home: HOME,
      }),
    ).toBeDefined();
  });

  it("leaves a git revision alone", () => {
    expect(
      policyFileHit(command("git reset HEAD~1", HOME, "C:/w")),
    ).toBeUndefined();
    expect(policyFileHit(command("git reset HEAD~1", HOME))).toBeUndefined();
  });

  it("asks about ./SSH~1 as a credential path and as an odd spelling", () => {
    const hit = findProtected(command("type .\\SSH~1", HOME));
    expect(hit?.kind).toBe("secret");
    expect(
      deputyCallHit({
        toolName: "mcp_read",
        parsedArgs: { path: "./SSH~1" },
        mcp: true,
        home: HOME,
        flavor: "win32",
      })?.path,
    ).toContain("8.3 short name");
  });
});

const volume = shortNameTestDir("cn-short-place-");

(volume.dir ? describe : describe.skip)(
  `a short name the working directory also holds${volume.why ? ` (skipped: ${volume.why})` : ""}`,
  () => {
    const base = volume.dir!;
    let workspace: string;
    let short: string;
    let secretShort: string;

    beforeAll(() => {
      workspace = path.join(base, "ws");
      const shortOf = (name: string) => {
        fs.mkdirSync(path.join(workspace, name), { recursive: true });
        const s = windowsShortNameOf(workspace, name);
        if (!s) throw new Error(`no short name for ${name}`);
        return s;
      };
      short = shortOf("continuous-integration");
      secretShort = shortOf("ssh-helpers-folder");
    });
    afterAll(() => removeTestTempDir(base));

    it("locks a command that may have changed directory first", () => {
      expect(short.toLowerCase()).toMatch(/^contin~\d$/);
      for (const text of [
        `cd ~; Remove-Item ${short} -Recurse`,
        `cd ~; Remove-Item .\\${short} -Recurse`,
      ]) {
        expect(
          policyFileHit(command(text, HOME, workspace)),
          text,
        ).toBeDefined();
      }
      expect(
        policyFileHit({
          toolName: "mcp_delete",
          parsedArgs: { path: short },
          mcp: {},
          home: HOME,
          cwd: workspace,
        }),
      ).toBeDefined();
    });

    it("does not lock a file tool's path, which is used where it was looked up", () => {
      expect(
        policyFileHit({
          toolName: "create_new_file",
          parsedArgs: { filepath: `${short}/a.ts` },
          home: HOME,
          cwd: workspace,
          roots: [workspace],
        }),
      ).toBeUndefined();
    });

    it("does not lock a full path to it in a command", () => {
      const full = path.join(workspace, short, "a.ts");
      expect(
        policyFileHit(command(`Set-Content ${full} x`, HOME, workspace)),
      ).toBeUndefined();
    });

    it("asks about a relative name in a command as a credential path", () => {
      const hit = findProtected(
        command(`cd ~; type ${secretShort}/id`, HOME, workspace),
      );
      expect(hit?.kind).toBe("secret");
    });
  },
);

describe("what the short-name reason says", () => {
  const text = protectedReason({
    kind: "secret",
    path: "/home/u/build~1/a.ts",
    shortName: true,
  });

  it("does not claim the file is missing, or ask for the same call", () => {
    expect(text).toContain("8.3 short name");
    expect(text).not.toContain("matches no existing file");
    expect(text).toContain("if that is its real name");
  });
});
