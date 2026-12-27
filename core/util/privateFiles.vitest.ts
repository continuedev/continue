import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  aclIsLooselyShared,
  appendPrivate,
  checkSharing,
  ensurePrivateDir,
  hardenPrivateDirWindows,
  isLooselyShared,
  looselySharedFiles,
  parseSddl,
  readWindowsAcl,
  readWindowsAclsIn,
  type WindowsAcl,
  writePrivate,
} from "./privateFiles";

const WIN = process.platform === "win32";
/** icacls is a process spawn each time, and a loaded machine makes it slow. */
const SLOW = 120_000;
const BROAD = ["BU", "AU", "WD", "S-1-5-32-545", "S-1-5-11", "S-1-1-0"];

const dirs: string[] = [];
function tempBase(): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "private-"));
  dirs.push(d);
  return d;
}
afterEach(() => {
  for (const d of dirs.splice(0)) {
    fs.rmSync(d, { recursive: true, force: true });
  }
});

/** Windows: open `dir` to the Users group, as a folder outside the profile can be. */
function grantUsers(dir: string): void {
  execFileSync(
    path.join(
      process.env.SystemRoot ?? "C:\\Windows",
      "System32",
      "icacls.exe",
    ),
    [dir, "/grant", "*S-1-5-32-545:(OI)(CI)RX"],
    { stdio: "ignore", windowsHide: true },
  );
}

/** The ACL, asked for again when a loaded machine makes icacls outlast its timeout. */
function aclOf(target: string): WindowsAcl {
  for (let attempt = 0; attempt < 4; attempt++) {
    const acl = readWindowsAcl(target);
    if (acl) return acl;
  }
  throw new Error(`could not read the ACL of ${target}`);
}

function currentUserSid(): string {
  // By full path: a POSIX `whoami` earlier on PATH takes other arguments.
  const csv = execFileSync(
    path.join(
      process.env.SystemRoot ?? "C:\\Windows",
      "System32",
      "whoami.exe",
    ),
    ["/user", "/fo", "csv", "/nh"],
    { encoding: "utf8", windowsHide: true },
  );
  return /"(S-1-[0-9-]+)"/.exec(csv)![1];
}

describe("parseSddl", () => {
  it("reads flags, rights and trustees, and whether inheritance is cut", () => {
    const acl = parseSddl(
      "D:PAI(A;OICI;FA;;;SY)(A;OICIIOID;GA;;;BA)(D;;FA;;;BG)(A;ID;0x1200a9;;;BU)",
    );
    expect(acl.isProtected).toBe(true);
    expect(acl.entries).toEqual([
      {
        allow: true,
        inherited: false,
        inheritOnly: false,
        rights: "FA",
        trustee: "SY",
      },
      {
        allow: true,
        inherited: true,
        inheritOnly: true,
        rights: "GA",
        trustee: "BA",
      },
      {
        allow: false,
        inherited: false,
        inheritOnly: false,
        rights: "FA",
        trustee: "BG",
      },
      {
        allow: true,
        inherited: true,
        inheritOnly: false,
        rights: "0x1200a9",
        trustee: "BU",
      },
    ]);
    expect(parseSddl("D:AI(A;ID;FA;;;SY)").isProtected).toBe(false);
    expect(parseSddl("D:(A;;FA;;;SY)").isProtected).toBe(false);
  });

  it("calls an ACL loose only for an allow entry on the object itself", () => {
    expect(aclIsLooselyShared(parseSddl("D:(A;ID;0x1200a9;;;BU)"))).toBe(true);
    expect(aclIsLooselyShared(parseSddl("D:(A;;FA;;;S-1-1-0)"))).toBe(true);
    expect(aclIsLooselyShared(parseSddl("D:(A;OICIIO;GA;;;AU)"))).toBe(false);
    expect(aclIsLooselyShared(parseSddl("D:(D;;FA;;;WD)"))).toBe(false);
    expect(
      aclIsLooselyShared(parseSddl("D:P(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)")),
    ).toBe(false);
  });

  it("calls an ACL loose for any account that is not the current user, SYSTEM or Administrators", () => {
    const self = "S-1-5-21-1-2-3-1001";
    const loose = (sddl: string) => aclIsLooselyShared(parseSddl(sddl), self);
    for (const other of ["S-1-5-21-1-2-3-9999", "NU", "AC", "DG", "DC"]) {
      expect(loose(`D:(A;;FA;;;${other})`), other).toBe(true);
    }
    expect(
      loose(
        `D:P(A;;FA;;;${self})(A;;FA;;;SY)(A;;FA;;;BA)(A;;FA;;;OW)(A;OICIIO;GA;;;CO)`,
      ),
    ).toBe(false);
    // The built-in Administrator account is written by its alias.
    expect(
      aclIsLooselyShared(parseSddl("D:(A;;FA;;;LA)"), "S-1-5-21-1-2-3-500"),
    ).toBe(false);
  });

  it("reads conditional entries, whose parentheses nest, and the entries after them", () => {
    const acl = parseSddl(
      'D:AI(XA;;FA;;;WD;(@User.x=="a)b" && (@User.y==1)))(A;ID;FA;;;AU)(A;;FA;;;SY)S:(ML;;NW;;;ME)',
    );
    expect(acl.entries.map((e) => [e.trustee, e.allow])).toEqual([
      ["WD", true],
      ["AU", true],
      ["SY", true],
    ]);
    expect(aclIsLooselyShared(acl)).toBe(true);
  });
});

describe.skipIf(WIN)("owner-only modes (POSIX)", () => {
  it("creates the folder 0700 and files 0600", () => {
    const dir = path.join(tempBase(), "a", "b");
    ensurePrivateDir(dir);
    expect(fs.statSync(dir).mode & 0o777).toBe(0o700);
    const w = path.join(dir, "w.txt");
    const a = path.join(dir, "a.txt");
    writePrivate(w, "x");
    appendPrivate(a, "x");
    expect(fs.statSync(w).mode & 0o777).toBe(0o600);
    expect(fs.statSync(a).mode & 0o777).toBe(0o600);
  });

  it("leaves an existing folder's mode alone", () => {
    const dir = path.join(tempBase(), "open");
    fs.mkdirSync(dir);
    fs.chmodSync(dir, 0o755);
    ensurePrivateDir(dir);
    expect(fs.statSync(dir).mode & 0o777).toBe(0o755);
  });

  it("reports files group or others can read", () => {
    const base = tempBase();
    const tight = path.join(base, "tight");
    const loose = path.join(base, "loose");
    writePrivate(tight, "x");
    fs.writeFileSync(loose, "x");
    fs.chmodSync(loose, 0o644);
    expect(isLooselyShared(0o644)).toBe(true);
    expect(isLooselyShared(0o600)).toBe(false);
    expect(looselySharedFiles([tight, loose, path.join(base, "gone")])).toEqual(
      [loose],
    );
  });

  it("does nothing for the Windows calls", () => {
    const base = tempBase();
    expect(hardenPrivateDirWindows(base)).toBe(false);
    expect(readWindowsAcl(base)).toBeUndefined();
    expect(readWindowsAclsIn(base)!.size).toBe(0);
  });
});

describe.runIf(WIN)("owner-only ACLs (Windows)", () => {
  it(
    "a new folder under a parent open to Users is cut off from it, and so is everything written inside",
    () => {
      const parent = tempBase();
      grantUsers(parent);
      // The control: without hardening, a folder made here is open to Users.
      const plainDir = path.join(parent, "plain");
      fs.mkdirSync(plainDir);
      expect(aclIsLooselyShared(aclOf(plainDir))).toBe(true);

      const dir = path.join(parent, "store");
      ensurePrivateDir(dir);
      const viaHelper = path.join(dir, "helper.txt");
      const viaFs = path.join(dir, "plain.txt");
      const sub = path.join(dir, "sub");
      writePrivate(viaHelper, "x");
      fs.writeFileSync(viaFs, "x", { mode: 0o600 });
      fs.mkdirSync(sub);
      const nested = path.join(sub, "nested.txt");
      fs.writeFileSync(nested, "x");

      const sid = currentUserSid();
      const dirAcl = aclOf(dir);
      expect(dirAcl.isProtected).toBe(true);
      for (const target of [dir, viaHelper, viaFs, sub, nested]) {
        const acl = aclOf(target);
        const trustees = acl.entries.map((e) => e.trustee);
        for (const broad of BROAD) expect(trustees).not.toContain(broad);
        expect(aclIsLooselyShared(acl)).toBe(false);
        expect(
          acl.entries.some(
            (e) =>
              e.allow &&
              !e.inheritOnly &&
              e.rights === "FA" &&
              e.trustee === sid,
          ),
        ).toBe(true);
        // SYSTEM and Administrators keep access, as under the user profile.
        expect(trustees).toEqual(expect.arrayContaining(["SY", "BA"]));
        expect(new Set(trustees)).toEqual(new Set([sid, "SY", "BA"]));
      }
      expect(looselySharedFiles([viaHelper, viaFs, nested])).toEqual([]);
    },
    SLOW,
  );

  it(
    "leaves an existing folder's ACL alone",
    () => {
      const parent = tempBase();
      grantUsers(parent);
      const dir = path.join(parent, "already");
      fs.mkdirSync(dir);
      const before = aclOf(dir).sddl;
      ensurePrivateDir(dir);
      expect(aclOf(dir).sddl).toBe(before);
    },
    SLOW,
  );

  it(
    "hardens a folder made again under the same name, and a folder under a hardened one without another icacls run",
    () => {
      const parent = tempBase();
      grantUsers(parent);
      const dir = path.join(parent, "store");
      ensurePrivateDir(dir);
      fs.rmSync(dir, { recursive: true });
      ensurePrivateDir(dir);
      expect(aclOf(dir).isProtected).toBe(true);

      const child = path.join(dir, "child");
      fs.mkdirSync(child);
      const before = aclOf(child).sddl;
      expect(hardenPrivateDirWindows(child)).toBe(true);
      // Inherited from the hardened parent, not rewritten.
      expect(aclOf(child).sddl).toBe(before);
      expect(aclOf(child).isProtected).toBe(false);
    },
    SLOW,
  );

  it(
    "finds the files other accounts can reach, by ACL",
    () => {
      const parent = tempBase();
      grantUsers(parent);
      const loose = path.join(parent, "loose file.txt");
      fs.writeFileSync(loose, "x");
      const dir = path.join(parent, "store");
      ensurePrivateDir(dir);
      const tight = path.join(dir, "tight.txt");
      fs.writeFileSync(tight, "x");
      expect(isLooselyShared(fs.statSync(loose).mode)).toBe(false);
      expect(
        looselySharedFiles([tight, loose, path.join(parent, "gone")]),
      ).toEqual([loose]);
      expect([...readWindowsAclsIn(parent)!.keys()].sort()).toEqual([
        "loose file.txt",
        "store",
      ]);
    },
    SLOW,
  );

  it(
    "a global folder made outside the user profile is hardened, with the sessions folder inside it",
    async () => {
      const parent = tempBase();
      grantUsers(parent);
      const globalDir = path.join(parent, "global");
      const saved = process.env.CONTINUOUS_GLOBAL_DIR;
      process.env.CONTINUOUS_GLOBAL_DIR = globalDir;
      vi.resetModules();
      try {
        const paths = await import("./paths");
        expect(paths.getContinueGlobalPath()).toBe(globalDir);
        const session = path.join(paths.getSessionsFolderPath(), "s.json");
        fs.writeFileSync(session, "{}", { mode: 0o600 });
        expect(aclOf(globalDir).isProtected).toBe(true);
        for (const target of [globalDir, path.dirname(session), session]) {
          expect(aclIsLooselyShared(aclOf(target))).toBe(false);
        }
      } finally {
        if (saved === undefined) delete process.env.CONTINUOUS_GLOBAL_DIR;
        else process.env.CONTINUOUS_GLOBAL_DIR = saved;
        vi.resetModules();
      }
    },
    SLOW,
  );

  it(
    "grants the account the process runs as, whatever USERDOMAIN says",
    () => {
      const parent = tempBase();
      grantUsers(parent);
      const saved = process.env.USERDOMAIN;
      process.env.USERDOMAIN = "NO-SUCH-DOMAIN";
      try {
        const dir = path.join(parent, "store");
        fs.mkdirSync(dir);
        expect(hardenPrivateDirWindows(dir)).toBe(true);
        const trustees = aclOf(dir).entries.map((e) => e.trustee);
        expect(new Set(trustees)).toEqual(
          new Set([currentUserSid(), "SY", "BA"]),
        );
      } finally {
        if (saved === undefined) delete process.env.USERDOMAIN;
        else process.env.USERDOMAIN = saved;
      }
    },
    SLOW,
  );

  it(
    "hardens the global folder that the one-time ~/.continue copy makes",
    async () => {
      const parent = tempBase();
      grantUsers(parent);
      const legacy = path.join(parent, ".continue");
      fs.mkdirSync(path.join(legacy, "sessions"), { recursive: true });
      fs.writeFileSync(path.join(legacy, "sessions", "s.json"), "{}");
      const dir = path.join(parent, ".continuous");
      const { migrateLegacyGlobalDir } = await import("./paths");

      expect(migrateLegacyGlobalDir(legacy, dir)).toBe(dir);

      expect(aclOf(dir).isProtected).toBe(true);
      for (const target of [
        dir,
        path.join(dir, "sessions"),
        path.join(dir, "sessions", "s.json"),
      ]) {
        expect(aclIsLooselyShared(aclOf(target)), target).toBe(false);
      }
    },
    SLOW,
  );

  it(
    "does not throw when icacls is missing or fails, and the folder is still made",
    () => {
      const parent = tempBase();
      const saved = {
        SystemRoot: process.env.SystemRoot,
        windir: process.env.windir,
      };
      process.env.SystemRoot = path.join(parent, "no-windows-here");
      try {
        const dir = path.join(parent, "store");
        expect(() => ensurePrivateDir(dir)).not.toThrow();
        expect(fs.statSync(dir).isDirectory()).toBe(true);
        expect(hardenPrivateDirWindows(dir)).toBe(false);
        expect(readWindowsAcl(dir)).toBeUndefined();
        expect(readWindowsAclsIn(dir)).toBeUndefined();
        expect(checkSharing([dir])).toEqual({ loose: [], unchecked: [dir] });
      } finally {
        process.env.SystemRoot = saved.SystemRoot;
        if (saved.windir === undefined) delete process.env.windir;
      }
      // icacls present but failing: the path does not exist.
      expect(
        hardenPrivateDirWindows(path.join(parent, "missing", "folder")),
      ).toBe(false);
    },
    SLOW,
  );
});
