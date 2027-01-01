import * as fs from "node:fs";
import * as nodePath from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { checkpointHoldsSecret } from "../../util/checkpoints";
import {
  removeTestTempDir,
  shortNameTestDir,
  windowsShortNameOf,
} from "../../util/testTempDir";
import { deputyPathHit } from "./deputyPaths";
import { protectedPathHit, protectedReason } from "./protected";
import { protectedCommandHit } from "./protectedCall";
import {
  expandWindowsShortNames,
  shortNameFsOf,
  type ShortNameFs,
} from "./shortNameExpand";

/**
 * A path is judged under one spelling. An 8.3 short name that the file system
 * can expand is expanded first, so a project that merely sits under one
 * (`C:\Users\RUNNER~1\AppData\Local\Temp\x`) is not read as a secret, and a
 * short spelling of a protected folder (`SSH~1` for `.ssh`) is protected by
 * the rule for that folder. A short name that cannot be expanded still asks.
 */

/** A file system in which only the listed short spellings exist. */
function fakeFs(
  names: Record<string, string>,
  links: readonly string[] = [],
  platform = "win32",
): ShortNameFs {
  const fold = (p: string) => p.replace(/\\/g, "/").toLowerCase();
  const table = new Map(Object.entries(names).map(([k, v]) => [fold(k), v]));
  const linked = new Set(links.map(fold));
  const known = (p: string) => {
    if (!table.has(fold(p)) && !linked.has(fold(p))) {
      throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
    }
  };
  return {
    platform,
    lstatSync: (p) => {
      known(p);
      return { isSymbolicLink: () => linked.has(fold(p)) };
    },
    realpathNative: (p) => {
      known(p);
      return table.get(fold(p)) ?? p;
    },
  };
}

describe("expandWindowsShortNames (no file system needed)", () => {
  const host = fakeFs({
    "C:/Users/RUNNER~1": "C:\\Users\\runneradmin",
    "C:/Users/runneradmin/SSH~1": "C:\\Users\\runneradmin\\.ssh",
    "C:/work/BACKUP~1": "C:\\work\\BACKUP~1",
  });

  it("replaces a short name with the long one and leaves the rest as written", () => {
    expect(
      expandWindowsShortNames(
        "C:\\Users\\RUNNER~1\\AppData\\Local\\Temp\\x",
        host,
      ),
    ).toEqual({
      path: "C:/Users/runneradmin/AppData/Local/Temp/x",
      unresolved: false,
    });
  });

  it("expands each short name in turn, under the long form of the ones before", () => {
    expect(expandWindowsShortNames("C:/Users/RUNNER~1/SSH~1/id", host)).toEqual(
      { path: "C:/Users/runneradmin/.ssh/id", unresolved: false },
    );
  });

  it("a folder really called BACKUP~1 is its own long name", () => {
    expect(expandWindowsShortNames("C:/work/BACKUP~1/a.txt", host)).toEqual({
      path: "C:/work/BACKUP~1/a.txt",
      unresolved: false,
    });
  });

  it("a short name that does not exist stays unresolved, and so does one after it", () => {
    expect(expandWindowsShortNames("C:/Users/me/GIT-CR~1", host)).toEqual({
      path: "C:/Users/me/GIT-CR~1",
      unresolved: true,
    });
    expect(
      expandWindowsShortNames("C:/Users/RUNNER~1/GONE~1/SSH~1/id", host),
    ).toEqual({
      path: "C:/Users/runneradmin/GONE~1/SSH~1/id",
      unresolved: true,
    });
  });

  it("a link is not followed: its own long name is not known", () => {
    const linked = fakeFs({}, ["C:/work/LINKTO~1"]);
    expect(expandWindowsShortNames("C:/work/LINKTO~1/a", linked)).toEqual({
      path: "C:/work/LINKTO~1/a",
      unresolved: true,
    });
  });

  it("is unresolved off Windows, with no file system, and for a path that is not a drive path", () => {
    const posix = fakeFs(
      { "C:/Users/RUNNER~1": "C:/Users/runneradmin" },
      [],
      "linux",
    );
    expect(
      expandWindowsShortNames("C:/Users/RUNNER~1/x", posix).unresolved,
    ).toBe(true);
    expect(
      expandWindowsShortNames("C:/Users/RUNNER~1/x", undefined).unresolved,
    ).toBe(true);
    expect(
      expandWindowsShortNames("/mnt/c/Users/RUNNER~1/x", host).unresolved,
    ).toBe(true);
    expect(
      expandWindowsShortNames("//host/share/RUNNER~1/x", host).unresolved,
    ).toBe(true);
  });

  it("a path with no short name is returned untouched and never read from disk", () => {
    const never: ShortNameFs = {
      platform: "win32",
      lstatSync: () => {
        throw new Error("read the disk");
      },
      realpathNative: () => {
        throw new Error("read the disk");
      },
    };
    expect(expandWindowsShortNames("C:\\work\\src\\a.ts", never)).toEqual({
      path: "C:/work/src/a.ts",
      unresolved: false,
    });
    expect(expandWindowsShortNames("HEAD~1", never)).toEqual({
      path: "HEAD~1",
      unresolved: false,
    });
  });
});

describe("where there is no file system (the chat webview)", () => {
  it("an empty fs module gives no host, and nothing is called", () => {
    expect(shortNameFsOf({}, { platform: "win32" })).toBeUndefined();
    expect(shortNameFsOf({}, undefined)).toBeUndefined();
    expect(
      expandWindowsShortNames(
        "C:/Users/RUNNER~1/x",
        shortNameFsOf({}, undefined),
      ),
    ).toEqual({ path: "C:/Users/RUNNER~1/x", unresolved: true });
  });
});

describe("a short name that cannot be expanded still asks (any platform)", () => {
  // C:/Users/nobody-here does not exist on any machine these tests run on
  const HOME = "C:/Users/nobody-here";

  it("is protected, and the reason says what to write instead", () => {
    const hit = protectedPathHit(
      "C:\\Users\\nobody-here\\GIT-CR~1",
      ["secret", "config"],
      HOME,
    );
    expect(hit?.kind).toBe("secret");
    expect(hit?.shortName).toBe(true);
    const reason = protectedReason(hit!);
    expect(reason).toContain("8.3 short name");
    expect(reason).toContain("full name");
    expect(reason).not.toMatch(/try again/i);
  });

  it("the file tools' rule calls it another spelling", () => {
    expect(
      deputyPathHit({
        raw: "C:\\work\\NOSUCH~1\\a.txt",
        flavor: "win32",
        home: HOME,
        cwd: "C:/work",
      })?.why,
    ).toBe("alias");
  });
});

const volume = shortNameTestDir("cn-short-names-");
const shortNameOf = windowsShortNameOf;
const real = volume.dir ? describe : describe.skip;

real(
  `real 8.3 short names${volume.why ? ` (skipped: ${volume.why})` : ""}`,
  () => {
    const base = volume.dir!;
    const fwd = (p: string) => p.split(nodePath.sep).join("/");
    let home: string;
    let project: string;
    let shortProject: string;
    const short = (parent: string, name: string) => {
      const s = shortNameOf(parent, name);
      if (!s) throw new Error(`no short name for ${name} in ${parent}`);
      return nodePath.join(parent, s);
    };

    beforeAll(() => {
      home = nodePath.join(base, "home of a person");
      project = nodePath.join(base, "my long project name");
      for (const d of [".ssh", ".aws", ".docker", ".continuous"]) {
        fs.mkdirSync(nodePath.join(home, d), { recursive: true });
      }
      fs.writeFileSync(nodePath.join(home, ".ssh", "config"), "");
      fs.writeFileSync(nodePath.join(home, ".git-credentials"), "");
      fs.mkdirSync(nodePath.join(project, "src"), { recursive: true });
      fs.writeFileSync(nodePath.join(project, "src", "a.ts"), "");
      fs.writeFileSync(nodePath.join(project, "my-secrets.env"), "");
      shortProject = short(base, "my long project name");
    });

    afterAll(() => {
      removeTestTempDir(base);
    });

    it("the probe really is a short spelling of the same folder", () => {
      expect(shortProject).not.toBe(project);
      expect(nodePath.basename(shortProject)).toMatch(/~\d/);
      expect(fs.realpathSync.native(shortProject)).toBe(project);
    });

    it("a file in a project reached by its short name is not a protected path", () => {
      const file = nodePath.join(shortProject, "src", "a.ts");
      expect(
        protectedPathHit(file, ["secret", "config"], home),
      ).toBeUndefined();
      expect(
        protectedPathHit(fwd(file), ["secret", "config"], home),
      ).toBeUndefined();
      // A file that does not exist yet, under the folder that does
      expect(
        protectedPathHit(
          nodePath.join(shortProject, "src", "new.ts"),
          ["secret", "config"],
          home,
        ),
      ).toBeUndefined();
    });

    it("a checkpoint is kept for it", () => {
      expect(
        checkpointHoldsSecret(nodePath.join(shortProject, "src", "a.ts")),
      ).toBe(false);
    });

    it("a command naming it does not ask", () => {
      const file = nodePath.join(shortProject, "src", "a.ts");
      expect(
        protectedCommandHit(`type ${file}`, home, [], project, "powershell"),
      ).toBeUndefined();
    });

    it("the file tools' rule judges it by its long name, inside the workspace", () => {
      expect(
        deputyPathHit({
          raw: nodePath.join(shortProject, "src", "a.ts"),
          flavor: "win32",
          home,
          cwd: project,
        }),
      ).toBeUndefined();
      // The workspace given by its short name, the file by its long one
      expect(
        deputyPathHit({
          raw: nodePath.join(project, "src", "a.ts"),
          flavor: "win32",
          home,
          cwd: shortProject,
        }),
      ).toBeUndefined();
      // A short spelling does not hide a path outside the workspace
      expect(
        deputyPathHit({
          raw: nodePath.join(short(base, "home of a person"), "notes.txt"),
          flavor: "win32",
          home,
          cwd: project,
        })?.why,
      ).toBe("outside-workspace");
    });

    it.each([
      [".ssh", "config"],
      [".aws", "credentials"],
      [".docker", "config.json"],
    ])(
      "the short spelling of ~/%s is protected as that folder",
      (dir, file) => {
        const written = nodePath.join(short(home, dir), file);
        const hit = protectedPathHit(written, ["secret"], home);
        expect(hit?.kind).toBe("secret");
        expect(hit?.path).toBe(`~/${dir}/${file}`);
        expect(hit?.shortName).toBeUndefined();
      },
    );

    it("the short spelling of a credential file is protected as that file", () => {
      const hit = protectedPathHit(
        short(home, ".git-credentials"),
        ["secret"],
        home,
      );
      expect(hit).toEqual({ kind: "secret", path: "~/.git-credentials" });
      const env = protectedPathHit(
        short(project, "my-secrets.env"),
        ["secret"],
        home,
      );
      expect(env?.kind).toBe("secret");
      expect(env?.path).toBe(`${fwd(project)}/my-secrets.env`);
      // And no checkpoint copies its contents
      expect(checkpointHoldsSecret(short(project, "my-secrets.env"))).toBe(
        true,
      );
    });

    it("the short spelling of the product's own folder is protected from a write", () => {
      const written = nodePath.join(short(home, ".continuous"), "config.yaml");
      expect(protectedPathHit(written, ["secret", "config"], home)).toEqual({
        kind: "config",
        path: "~/.continuous/config.yaml",
      });
      expect(
        deputyPathHit({
          raw: written,
          flavor: "win32",
          home,
          cwd: project,
          globalDirs: ["~/.continuous"],
        })?.why,
      ).toBe("own-config");
    });

    it("a home folder given by its short name still protects what is in it", () => {
      const shortHome = short(base, "home of a person");
      const hit = protectedPathHit(
        nodePath.join(home, ".docker", "config.json"),
        ["secret"],
        shortHome,
      );
      expect(hit).toEqual({ kind: "secret", path: "~/.docker/config.json" });
    });

    it("a workspace folder and a path in two spellings are the same folder", () => {
      // A checkout under a folder named .claude: the folders above the workspace say nothing about it
      const root = nodePath.join(base, ".claude", "worktrees", "a long name");
      fs.mkdirSync(nodePath.join(root, "src"), { recursive: true });
      const shortRoot = short(nodePath.dirname(root), "a long name");
      expect(
        protectedPathHit(
          nodePath.join(shortRoot, "src", "a.ts"),
          ["config"],
          home,
          undefined,
          [root],
        ),
      ).toBeUndefined();
      expect(
        protectedPathHit(
          nodePath.join(root, "src", "a.ts"),
          ["config"],
          home,
          undefined,
          [shortRoot],
        ),
      ).toBeUndefined();
      // And the workspace's own .git stays protected in either spelling
      fs.mkdirSync(nodePath.join(root, ".git"));
      expect(
        protectedPathHit(
          nodePath.join(shortRoot, ".git", "config"),
          ["config"],
          home,
          undefined,
          [root],
        )?.kind,
      ).toBe("config");
    });

    it("a relative path is joined to a working directory given by its short name", () => {
      expect(
        protectedPathHit("src/a.ts", ["secret", "config"], home, shortProject),
      ).toBeUndefined();
      expect(
        protectedPathHit("config", ["secret"], home, short(home, ".ssh")),
      ).toEqual({ kind: "secret", path: "~/.ssh/config" });
    });

    it("a short-looking name that does not exist under a real folder still asks", () => {
      const hit = protectedPathHit(
        nodePath.join(shortProject, "NOSUCH~1", "a.txt"),
        ["secret"],
        home,
      );
      expect(hit?.kind).toBe("secret");
      expect(hit?.shortName).toBe(true);
    });
  },
);
