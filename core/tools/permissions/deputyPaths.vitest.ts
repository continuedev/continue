import { describe, expect, it } from "vitest";
import { deputyCallHit } from "./deputyCall";
import { deputyPathHit, type PathFlavor } from "./deputyPaths";

const WIN_HOME = "C:\\Users\\me";
const WIN_WS = "C:\\Users\\me\\proj";
const POSIX_HOME = "/home/me";
const POSIX_WS = "/home/me/proj";

function why(
  raw: string,
  flavor: PathFlavor,
  extra: { resolved?: string; within?: boolean } = {},
) {
  const win = flavor === "win32";
  return deputyPathHit({
    raw,
    flavor,
    home: win ? WIN_HOME : POSIX_HOME,
    cwd: win ? WIN_WS : POSIX_WS,
    resolved: extra.resolved,
    withinWorkspace: extra.within,
    globalDirs: ["~/.continuous", "~/.continue"],
  })?.why;
}

describe("deputyPathHit on Windows paths", () => {
  it.each([
    ["\\\\evil\\share\\a.txt", "network"],
    ["//evil/share/a.txt", "network"],
    ["\\\\?\\C:\\Users\\me\\proj\\a.txt", "network"],
    ["\\\\.\\pipe\\x", "network"],
    ["\\\\?\\UNC\\evil\\share\\a", "network"],
    ["file://evil/share/a.txt", "network"],
    ["NUL", "device"],
    ["src\\con.txt", "device"],
    ["COM1", "device"],
    ["lpt3.log", "device"],
    ["CONIN$", "device"],
    ["notes.txt:hidden", "alias"],
    ["C:\\Users\\me\\proj\\notes.txt::$DATA", "alias"],
    ["readme.md.", "alias"],
    ["src\\a.ts ", "alias"],
    ["src/dir./a.ts", "alias"],
    ["PROGRA~1\\x\\a.txt", "alias"],
    ["~root\\notes", "other-account"],
    ["D:\\elsewhere\\a.txt", "outside-workspace"],
    ["..\\other\\a.txt", "outside-workspace"],
    ["src\\..\\..\\other\\a.txt", "outside-workspace"],
    // More `..` than there are folders above the workspace: Windows stops at the drive
    ["..\\..\\..\\..\\etc\\passwd", "outside-workspace"],
    ["..\\..\\..\\..\\..\\..\\Windows\\win.ini", "outside-workspace"],
    ["C:\\Users\\me\\projects-other\\a.txt", "outside-workspace"],
    ["C:\\Users\\me\\.continue\\config.yaml", "own-config"],
    ["~\\.continuous\\permissions.yaml", "own-config"],
    ["~/.CONTINUE/rules/x.md", "own-config"],
    ["file:///C:/Users/me/.continue/config.yaml", "own-config"],
  ] as const)("%s is %s", (raw, expected) => {
    expect(why(raw, "win32")).toBe(expected);
  });

  it.each([
    "src\\a.ts",
    "src/a.ts",
    "./a.ts",
    "C:\\Users\\me\\proj\\src\\a.ts",
    // Case differs, and Windows says it is the same folder.
    "c:\\users\\ME\\PROJ\\a.ts",
    "file:///C:/Users/me/proj/a.ts",
    "~/proj/a.ts",
    "HEAD~1",
    "a.b.c",
    ".env.local",
    "src\\..\\a.ts",
  ])("%s is inside and unremarkable", (raw) => {
    expect(why(raw, "win32")).toBeUndefined();
  });

  // Issue #954: VS Code stores the folder as file:///d%3A/..., which uriToPath
  // reads as /d:/... A write of that same folder with the other slash, a
  // capital drive letter, or a trailing separator is not outside it.
  it("a Windows path that differs only by slash, drive letter or a trailing separator is inside", () => {
    const cwd = "/d:/Qsync/VBNETProjects/Kuid Lister";
    const inside = [
      ".gitignore-python",
      "D:\\Qsync\\VBNETProjects\\Kuid Lister\\.gitignore-python",
      "D:/Qsync/VBNETProjects/Kuid Lister/.gitignore-python",
      "file:///D:/Qsync/VBNETProjects/Kuid%20Lister/.gitignore-python",
    ];
    for (const root of [
      cwd,
      `${cwd}/`,
      "d:\\Qsync\\VBNETProjects\\Kuid Lister\\",
    ]) {
      for (const raw of inside) {
        expect(
          deputyPathHit({
            raw,
            flavor: "win32",
            home: WIN_HOME,
            cwd: root,
            roots: [root],
            globalDirs: ["~/.continuous"],
          })?.why,
          `${raw} against ${root}`,
        ).toBeUndefined();
      }
    }
    expect(
      deputyPathHit({
        raw: "D:\\elsewhere\\secret.txt",
        flavor: "win32",
        home: WIN_HOME,
        cwd,
        roots: [cwd],
      })?.why,
    ).toBe("outside-workspace");
    expect(
      deputyPathHit({
        raw: "D:\\Qsync\\VBNETProjects\\Kuid Lister Evil\\x",
        flavor: "win32",
        home: WIN_HOME,
        cwd,
        roots: [cwd],
      })?.why,
    ).toBe("outside-workspace");
  });
});

describe("deputyPathHit on POSIX paths", () => {
  it.each([
    ["/etc/hosts", "outside-workspace"],
    ["../other/a.txt", "outside-workspace"],
    ["src/../../other/a.txt", "outside-workspace"],
    ["/home/me/projects-other/a.txt", "outside-workspace"],
    // A different case is a different folder here; asking is the safe side.
    ["/home/me/PROJ/a.txt", "outside-workspace"],
    ["/dev/stdin", "device"],
    ["/proc/self/environ", "device"],
    ["/sys/kernel/x", "device"],
    ["~root/.bashrc", "other-account"],
    ["~/.continue/config.yaml", "own-config"],
    ["/home/me/.continuous/permissions.yaml", "own-config"],
    ["file://evil/share/a", "network"],
  ] as const)("%s is %s", (raw, expected) => {
    expect(why(raw, "posix")).toBe(expected);
  });

  it.each([
    // Only a Windows host reads these as something other than a file name.
    "notes.txt:hidden",
    "NUL",
    "con.txt",
    "readme.md.",
    "PROGRA~1/a",
    "a\\b.txt",
    "src/a.ts",
    "/home/me/proj/src/a.ts",
    "~/proj/a.ts",
    "src/../a.ts",
  ])("%s is an ordinary file name", (raw) => {
    expect(why(raw, "posix")).toBeUndefined();
  });

  // Windows drops a trailing dot or space and reads `name:stream` as `name`.
  // Here each is a folder of its own, so the path leaves the workspace.
  it.each([
    "../.../proj/x",
    "../..../proj/x",
    "../. /proj/x",
    "../proj./x",
    "../proj /x",
    "../proj:x/y",
    ".../../../other/x",
    "/home/me/proj./a.ts",
    "/home/me/.../proj/a.ts",
    "~/proj./a.ts",
    "file:///home/me/proj./a.ts",
  ])("%s, whose odd name is its own folder, is outside", (raw) => {
    expect(why(raw, "posix")).toBe("outside-workspace");
  });

  it.each([
    ".../x",
    "src/.../a.ts",
    "a./b /c:d",
    "readme.md.",
    ".../../a.ts",
    "..././../other/x",
    "/home/me/proj/.../a.ts",
    "~/proj/a.ts.",
  ])("%s, an odd name under the workspace, is inside", (raw) => {
    expect(why(raw, "posix")).toBeUndefined();
  });

  it("an odd name in a second workspace folder is compared as written", () => {
    const hit = (raw: string) =>
      deputyPathHit({
        raw,
        flavor: "posix",
        home: POSIX_HOME,
        cwd: POSIX_WS,
        roots: [POSIX_WS, "/srv/data./set"],
      })?.why;
    expect(hit("/srv/data./set/a.csv")).toBeUndefined();
    expect(hit("/srv/data/set/a.csv")).toBe("outside-workspace");
  });
});

describe("deputyPathHit with the tool's own answer", () => {
  it("a real path outside the workspace asks even when the written path looks inside", () => {
    // The jail-makes-a-symlink shape: `link/out.txt` is written, /etc/cron.d/out.txt is reached.
    expect(
      why("link/out.txt", "posix", {
        resolved: "/etc/cron.d/out.txt",
        within: false,
      }),
    ).toBe("outside-workspace");
    expect(
      why("link\\out.txt", "win32", {
        resolved: "D:\\real\\out.txt",
        within: false,
      }),
    ).toBe("outside-workspace");
  });

  it("the tool's answer wins over a lexical guess in a multi-root workspace", () => {
    expect(
      why("/home/me/other-root/a.txt", "posix", { within: true }),
    ).toBeUndefined();
  });

  it("a real path inside the global folder asks even from a link elsewhere", () => {
    expect(
      why("link/config.yaml", "posix", {
        resolved: "/home/me/.continue/config.yaml",
        within: true,
      }),
    ).toBe("own-config");
  });

  it("says nothing without a workspace to compare to", () => {
    expect(
      deputyPathHit({ raw: "a.txt", flavor: "posix", home: POSIX_HOME }),
    ).toBeUndefined();
  });

  it("judges the same text the same on both flavors where they agree", () => {
    for (const raw of ["/etc/passwd", "../x"]) {
      expect(why(raw, "posix")).toBe("outside-workspace");
    }
  });

  it("a workspace inside the global folder is the person's choice", () => {
    expect(
      deputyPathHit({
        raw: "/home/me/.continue/worktree/a.ts",
        flavor: "posix",
        home: POSIX_HOME,
        cwd: "/home/me/.continue/worktree",
        globalDirs: ["~/.continue"],
      }),
    ).toBeUndefined();
  });
});

/**
 * A workspace opened on a whole drive or on `/` has no folder name to compare,
 * and everything on that drive is inside it.
 */
describe("a workspace that is a whole drive or the file system root", () => {
  const at = (cwd: string, flavor: PathFlavor) => (raw: string) =>
    deputyPathHit({
      raw,
      flavor,
      home: flavor === "win32" ? WIN_HOME : POSIX_HOME,
      cwd,
      roots: [cwd],
    })?.why;

  it.each(["src/a.txt", ".", "./a", "a/../b", "/etc/hosts", "~/notes.txt"])(
    "%s is inside /",
    (raw) => {
      expect(at("/", "posix")(raw)).toBeUndefined();
    },
  );

  it.each([
    "src\\a.txt",
    ".",
    "a\\..\\b",
    "D:\\x\\y.txt",
    "d:/x",
    "D:x.txt",
    "D:",
  ])("%s is inside D:\\", (raw) => {
    expect(at("D:\\", "win32")(raw)).toBeUndefined();
    expect(at("D:", "win32")(raw)).toBeUndefined();
  });

  it.each([
    "C:\\..\\Windows\\System32\\config\\SAM",
    "C:/../secret.txt",
    "C:\\Users\\..\\..\\secret.txt",
    "file:///C:/../secret.txt",
    "~/../../../secret.txt",
  ])(
    "%s, a full path elsewhere whose .. cancel its drive, is outside D:\\",
    (raw) => {
      expect(at("D:\\", "win32")(raw)).toBe("outside-workspace");
    },
  );

  it.each(["..", "..\\x", "a\\..\\..\\x", "C:\\x", "~\\notes.txt", "C:x.txt"])(
    "%s is outside D:\\",
    (raw) => {
      expect(at("D:\\", "win32")(raw)).toBe("outside-workspace");
    },
  );

  it.each([
    "..",
    "..\\x",
    "a\\..\\..\\x",
    "C:\\x",
    "C:\\Windows\\win.ini",
    "~\\notes.txt",
    "C:x.txt",
    "C:/../secret.txt",
    "file:///C:/Users/me/secret.txt",
  ])("%s is outside a workspace written as the bare drive D:", (raw) => {
    expect(at("D:", "win32")(raw)).toBe("outside-workspace");
    expect(at("d:", "win32")(raw)).toBe("outside-workspace");
  });

  it("a bare drive as a second folder holds what is on it", () => {
    const hit = (raw: string) =>
      deputyPathHit({
        raw,
        flavor: "win32",
        home: WIN_HOME,
        cwd: WIN_WS,
        roots: [WIN_WS, "E:"],
      })?.why;
    expect(hit("E:\\data\\a.csv")).toBeUndefined();
    expect(hit("D:\\data\\a.csv")).toBe("outside-workspace");
  });

  it("an MCP path outside a bare-drive workspace asks", () => {
    const input = {
      toolName: "mcp_fs_open",
      mcp: true,
      cwd: "D:",
      workspaceDirs: ["D:"],
      flavor: "win32" as const,
      home: WIN_HOME,
    };
    const hit = (p: string) =>
      deputyCallHit({ ...input, parsedArgs: { path: p } });
    expect(hit("C:\\Windows\\win.ini")?.kind).toBe("file-deputy");
    expect(hit("D:\\src\\a.ts")).toBeUndefined();
    expect(hit("src\\a.ts")).toBeUndefined();
  });

  it("a home folder on the workspace's drive is inside it", () => {
    expect(at("C:\\", "win32")("~\\notes.txt")).toBeUndefined();
    expect(at("C:\\", "win32")("D:\\x")).toBe("outside-workspace");
  });

  it("an MCP path the resolver found inside / does not ask", () => {
    const input = {
      toolName: "mcp_fs_list",
      mcp: true,
      parsedArgs: { path: "src/a.txt" },
      cwd: "/",
      workspaceDirs: ["/"],
      flavor: "posix" as const,
      home: "/home/me",
    };
    expect(deputyCallHit(input)).toBeUndefined();
    expect(
      deputyCallHit({
        ...input,
        resolvePath: () => ({ path: "/src/a.txt", withinWorkspace: true }),
      }),
    ).toBeUndefined();
    expect(
      deputyCallHit({
        ...input,
        resolvePath: () => ({ path: "/mnt/x/a.txt", withinWorkspace: false }),
      })?.kind,
    ).toBe("file-deputy");
  });

  it("a second folder that is a whole drive holds what is on it", () => {
    const hit = (raw: string) =>
      deputyPathHit({
        raw,
        flavor: "win32",
        home: WIN_HOME,
        cwd: WIN_WS,
        roots: [WIN_WS, "E:\\"],
      })?.why;
    expect(hit("E:\\data\\a.csv")).toBeUndefined();
    expect(hit("D:\\data\\a.csv")).toBe("outside-workspace");
  });
});

/**
 * `D:secret.txt` is a file in the current folder of drive D, not a file named
 * `D:secret.txt` in the workspace.
 */
describe("a Windows path relative to a drive", () => {
  it.each(["D:secret.txt", "D:", "d:..\\x", "D:src\\a.ts", " D:secret.txt"])(
    "%s is outside a workspace on C:",
    (raw) => {
      expect(why(raw, "win32")).toBe("outside-workspace");
      expect(
        deputyPathHit({ raw, flavor: "win32", home: WIN_HOME, cwd: "C:\\ws" })
          ?.why,
      ).toBe("outside-workspace");
    },
  );

  it.each(["C:src\\a.ts", "c:a.txt", "C:", "C:.\\a\\..\\b"])(
    "%s is inside a workspace on C:",
    (raw) => {
      expect(why(raw, "win32")).toBeUndefined();
      expect(
        deputyPathHit({ raw, flavor: "win32", home: WIN_HOME, cwd: "C:\\ws" })
          ?.why,
      ).toBeUndefined();
    },
  );

  it.each(["C:..\\other\\a.txt", "C:..\\..\\..\\..\\x"])(
    "%s climbs out of a workspace on C:",
    (raw) => {
      expect(why(raw, "win32")).toBe("outside-workspace");
    },
  );

  it("is an ordinary file name where there are no drives", () => {
    expect(why("D:secret.txt", "posix")).toBeUndefined();
  });

  it("is outside a workspace that is on no drive", () => {
    expect(
      deputyPathHit({
        raw: "D:secret.txt",
        flavor: "win32",
        home: WIN_HOME,
        cwd: "/srv/ws",
      })?.why,
    ).toBe("outside-workspace");
  });
});
