import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { COMMAND_LIMITS } from "./commandLimits";
import { deputyCallHit, unexaminedText } from "./deputyCall";
import { newLinkWalk, type LinkWalk } from "./linkWalk";
import {
  localLinkResolver,
  processedPathArgs,
  resolveRealPath,
} from "./realPath";
import { isCaseInsensitive, needsLink, tryLink } from "./testLinks";

/**
 * The real-link probes on the real file system. They run on every platform:
 * the directory link is a symlink on Linux and macOS and a junction on
 * Windows. See testLinks.ts for which runner proves which case: pull requests
 * run the core tests on ubuntu-latest only, so the Windows and macOS rows are
 * proved on those machines, not by CI.
 */
const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "links-")));
const ws = path.join(base, "ws");
const second = path.join(base, "second");
const outside = path.join(base, "outside");
for (const d of [ws, second, outside]) fs.mkdirSync(d);
fs.writeFileSync(path.join(outside, "secret.txt"), "x");
fs.writeFileSync(path.join(ws, "a.txt"), "x");
fs.writeFileSync(path.join(second, "b.txt"), "x");

const dirLink = tryLink(outside, path.join(ws, "out-dir"));
const fileLink = tryLink(
  path.join(outside, "secret.txt"),
  path.join(ws, "out-file"),
  "file",
);
const inLink = tryLink(second, path.join(ws, "to-second"));
const danglingLink = tryLink(
  path.join(base, "missing"),
  path.join(ws, "dangling"),
);
const aliasLink = tryLink(ws, path.join(base, "ws-alias"));
const caseInsensitive = isCaseInsensitive(ws);
afterAll(() => fs.rmSync(base, { recursive: true, force: true }));

describe("real links, resolved by realPath.ts", () => {
  it.skipIf(!dirLink.ok)(
    needsLink("a directory link that leaves the workspace", dirLink),
    () => {
      const r = resolveRealPath("out-dir/secret.txt", ws);
      expect(r?.isWithinWorkspace).toBe(false);
      expect(resolveRealPath("out-dir/new.txt", ws)?.isWithinWorkspace).toBe(
        false,
      );
    },
  );

  it.skipIf(!fileLink.ok)(
    needsLink("a file link that leaves the workspace", fileLink),
    () => {
      expect(resolveRealPath("out-file", ws)?.isWithinWorkspace).toBe(false);
    },
  );

  it.skipIf(!dirLink.ok || !danglingLink.ok)(
    needsLink(
      "a dangling link is judged where it would land",
      dirLink.ok ? danglingLink : dirLink,
    ),
    () => {
      expect(resolveRealPath("dangling", ws)?.isWithinWorkspace).toBe(false);
    },
  );

  it.skipIf(!inLink.ok)(
    needsLink("a link into the second root is inside with two roots", inLink),
    () => {
      expect(resolveRealPath("to-second/b.txt", ws)?.isWithinWorkspace).toBe(
        false,
      );
      expect(
        resolveRealPath("to-second/b.txt", ws, os.homedir(), [second])
          ?.isWithinWorkspace,
      ).toBe(true);
    },
  );

  it.skipIf(!aliasLink.ok)(
    needsLink("a workspace named through a link alias", aliasLink),
    () => {
      const alias = path.join(base, "ws-alias");
      expect(resolveRealPath("a.txt", alias)?.isWithinWorkspace).toBe(true);
      expect(
        resolveRealPath(path.join(ws, "a.txt"), alias)?.isWithinWorkspace,
      ).toBe(true);
    },
  );

  it.skipIf(!caseInsensitive)(
    "a different case names the same file (case-insensitive file systems only: macOS, Windows)",
    () => {
      expect(resolveRealPath("A.TXT", ws)?.isWithinWorkspace).toBe(true);
    },
  );

  it("a plain path inside is inside, and one that climbs out is not", () => {
    expect(resolveRealPath("a.txt", ws)?.isWithinWorkspace).toBe(true);
    expect(
      resolveRealPath("../outside/secret.txt", ws)?.isWithinWorkspace,
    ).toBe(false);
  });
});

describe("an MCP path argument through a real link", () => {
  const ask = (filePath: string, dirs: string[]) =>
    deputyCallHit({
      toolName: "mcp__files__open",
      parsedArgs: { path: filePath },
      mcp: true,
      cwd: dirs[0],
      workspaceDirs: dirs,
      resolvePath: localLinkResolver(dirs),
    });

  it.skipIf(!dirLink.ok)(
    needsLink("asks when the link leaves the workspace", dirLink),
    () => {
      expect(ask("out-dir/secret.txt", [ws])?.kind).toBe("file-deputy");
    },
  );

  it.skipIf(!inLink.ok)(
    needsLink("stays quiet when the link lands in another root", inLink),
    () => {
      expect(ask("to-second/b.txt", [ws])?.kind).toBe("file-deputy");
      expect(ask("to-second/b.txt", [ws, second])).toBeUndefined();
    },
  );

  it("stays quiet for a plain file", () => {
    expect(ask("a.txt", [ws])).toBeUndefined();
  });
});

/**
 * `ab://../../secret.txt` is shaped like a URL. Windows opens it as the
 * relative path it also is, and so does any server that joins it to a folder.
 */
describe("a relative path shaped like a URL, on the real disk", () => {
  const ask = (filePath: string) =>
    deputyCallHit({
      toolName: "mcp__files__open",
      parsedArgs: { path: filePath },
      mcp: true,
      cwd: ws,
      workspaceDirs: [ws],
      resolvePath: localLinkResolver([ws]),
    });
  const secret = path.join(outside, "secret.txt").replace(/\\/g, "/");

  it.each(["ab://../../outside/secret.txt", "http://../../outside/secret.txt"])(
    "asks for %s as it does for the plain spelling",
    (shaped) => {
      expect(path.resolve(ws, shaped)).toBe(path.join(outside, "secret.txt"));
      const hit = ask(shaped);
      expect(hit?.kind).toBe("file-deputy");
      expect(hit).toEqual(ask("../outside/secret.txt"));
      expect(hit?.path.toLowerCase()).toBe(
        `${secret}, outside the workspace`.toLowerCase(),
      );
    },
  );

  it.runIf(process.platform === "win32")("is a file Windows opens", () => {
    const was = process.cwd();
    process.chdir(ws);
    try {
      expect(fs.readFileSync("ab://../../outside/secret.txt", "utf8")).toBe(
        "x",
      );
    } finally {
      process.chdir(was);
    }
  });

  it("stays quiet when it lands inside, and for a URL", () => {
    expect(ask("ab://../a.txt")).toBeUndefined();
    expect(ask("https://example.com/a/../b")).toBeUndefined();
  });
});

/**
 * Following links reads the disk, and one call can name two thousand paths.
 * A folder is read once for all the paths under it, and the reads of one call
 * are bounded: past the bound the call asks, as for any path not examined.
 */
describe("the disk reads of one MCP call", () => {
  const realLimits = { ...COMMAND_LIMITS };
  afterEach(() => {
    Object.assign(COMMAND_LIMITS, realLimits);
  });

  /** The local resolver, with the record of every call's reads kept */
  const counted = () => {
    const walks = new Set<LinkWalk>();
    const follow = localLinkResolver([ws])!;
    const resolvePath = (raw: string, walk?: LinkWalk) => {
      if (walk) walks.add(walk);
      return follow(raw, walk);
    };
    const reads = () => [...walks].reduce((n, w) => n + w.reads, 0);
    return { resolvePath, reads, walks };
  };
  const ask = (
    files: string[],
    resolvePath: ReturnType<typeof counted>["resolvePath"],
  ) =>
    deputyCallHit({
      toolName: "mcp__files__read_many",
      parsedArgs: { edits: files.map((file) => ({ file })) },
      mcp: true,
      cwd: ws,
      workspaceDirs: [ws],
      resolvePath,
    });
  const many = (n: number, name: (i: number) => string) =>
    Array.from({ length: n }, (_, i) => name(i));

  it("gives every path of a call one record, and a new one to the next call", () => {
    const { resolvePath, walks } = counted();
    ask(["a.txt", "b.txt", "c/d.txt"], resolvePath);
    expect(walks.size).toBe(1);
    ask(["a.txt"], resolvePath);
    expect(walks.size).toBe(2);
  });

  it.each([
    ["new files in one folder", (i: number) => `src/new${i}.ts`, 1],
    [
      "new files 25 new folders deep",
      (i: number) => `src/${"d/".repeat(25)}${i}`,
      26,
    ],
    [
      "new files 245 new folders deep",
      (i: number) => `src/${"d/".repeat(245)}${i}`,
      246,
    ],
  ])("reads a shared folder once: 2,000 %s", (_, name, folders) => {
    const { resolvePath, reads } = counted();
    const start = Date.now();
    expect(ask(many(2_000, name), resolvePath)).toBeUndefined();
    // Two looks at each new file, two at each new folder, one at the workspace
    expect(reads()).toBeLessThanOrEqual(2 * 2_000 + 2 * folders + 1);
    expect(reads()).toBeLessThan(COMMAND_LIMITS.mcpArgDiskReads);
    expect(Date.now() - start).toBeLessThan(5_000);
  });

  it("asks, in bounded reads, for paths that share no folder", () => {
    const { resolvePath, reads } = counted();
    const files = many(2_000, (i) => `src/${`d${i}/`.repeat(60)}f`);
    const start = Date.now();
    const hit = ask(files, resolvePath);
    expect(hit?.kind).toBe("file-deputy");
    expect(hit?.path).toBe(
      unexaminedText(
        "paths that take more than 20000 looks at the disk to follow",
      ),
    );
    expect(reads()).toBeLessThanOrEqual(COMMAND_LIMITS.mcpArgDiskReads);
    expect(Date.now() - start).toBeLessThan(5_000);
  });

  it("bounds one very deep path too", () => {
    COMMAND_LIMITS.mcpArgDiskReads = 100;
    const { resolvePath, reads } = counted();
    const hit = ask([`src/${"d/".repeat(5_000)}f`], resolvePath);
    expect(hit?.path).toContain("not all examined");
    expect(reads()).toBeLessThanOrEqual(100);
    const walk = newLinkWalk();
    expect(
      resolveRealPath(`src/${"d/".repeat(5_000)}f`, ws, os.homedir(), [], walk),
    ).toBeUndefined();
    expect(walk.spent).toBe(true);
  });

  it("does not ask just below the bound, and asks just past it", () => {
    // One look at each of a.txt and the workspace, two at each of the others
    COMMAND_LIMITS.mcpArgDiskReads = 6;
    const files = ["a.txt", "new1.txt", "new2.txt"];
    const below = counted();
    expect(ask(files, below.resolvePath)).toBeUndefined();
    expect(below.reads()).toBe(6);
    const past = counted();
    expect(ask([...files, "new3.txt"], past.resolvePath)?.path).toBe(
      unexaminedText("paths that take more than 6 looks at the disk to follow"),
    );
  });

  it("names a path that can be named instead, and honours the switches", () => {
    COMMAND_LIMITS.mcpArgDiskReads = 6;
    const files = many(20, (i) => `new${i}.txt`);
    const { resolvePath } = counted();
    expect(
      ask([...files, "../outside/secret.txt"], resolvePath)?.path,
    ).toContain("outside the workspace");
    const off = {
      "ask-outside-paths": false,
      "protect-network-paths": false,
      "ask-odd-paths": false,
      "protect-policy-files": false,
    };
    const input = {
      toolName: "mcp__files__read_many",
      parsedArgs: { paths: files },
      mcp: true,
      cwd: ws,
      workspaceDirs: [ws],
      resolvePath,
    };
    expect(deputyCallHit(input)?.kind).toBe("file-deputy");
    expect(
      deputyCallHit({ ...input, approval: { builtin: off } }),
    ).toBeUndefined();
  });

  it.skipIf(!dirLink.ok)(
    needsLink("still follows a link after many plain paths", dirLink),
    () => {
      const { resolvePath } = counted();
      const files = many(1_500, (i) => `src/deep/er/new${i}.ts`);
      expect(ask([...files, "out-dir/new.txt"], resolvePath)?.kind).toBe(
        "file-deputy",
      );
      expect(ask(["out-dir/x/y/new.txt", ...files], resolvePath)?.kind).toBe(
        "file-deputy",
      );
    },
  );

  it.skipIf(!dirLink.ok)(
    needsLink("asks when the bound stops it before a link is reached", dirLink),
    () => {
      COMMAND_LIMITS.mcpArgDiskReads = 6;
      const { resolvePath } = counted();
      const files = many(20, (i) => `new${i}.txt`);
      expect(ask([...files, "out-dir/secret.txt"], resolvePath)?.kind).toBe(
        "file-deputy",
      );
    },
  );
});

/**
 * A chain of links longer than is followed has no real path: it is never
 * remembered as followed, and the path is judged as one outside the workspace.
 */
describe("a chain of links longer than is followed", () => {
  const chain = path.join(base, "chain");
  fs.mkdirSync(chain);
  // l1 -> l2 -> ... -> l17 -> outside/new.txt, which does not exist
  const links = [
    tryLink(path.join(outside, "new.txt"), path.join(chain, "l17")),
    ...Array.from({ length: 16 }, (_, i) =>
      tryLink(path.join(chain, `l${17 - i}`), path.join(chain, `l${16 - i}`)),
    ),
    // k1 -> k2 -> k3 -> new-inside.txt, which does not exist
    tryLink(path.join(chain, "new-inside.txt"), path.join(chain, "k3")),
    tryLink(path.join(chain, "k3"), path.join(chain, "k2")),
    tryLink(path.join(chain, "k2"), path.join(chain, "k1")),
    // A loop: m1 -> m2 -> m1
    tryLink(path.join(chain, "m2"), path.join(chain, "m1")),
    tryLink(path.join(chain, "m1"), path.join(chain, "m2")),
  ];
  const failed = links.find((l) => !l.ok);
  const ask = (parsedArgs: Record<string, unknown>) =>
    deputyCallHit({
      toolName: "mcp__files__open",
      parsedArgs,
      mcp: true,
      cwd: chain,
      workspaceDirs: [chain],
      resolvePath: localLinkResolver([chain]),
    });

  it.skipIf(!!failed)(
    needsLink("asks in whichever order the links are named", failed ?? dirLink),
    () => {
      expect(ask({ path: "l2" })?.kind).toBe("file-deputy");
      expect(ask({ path: "l2", file: "l1" })?.kind).toBe("file-deputy");
      expect(ask({ path: "l1", file: "l2" })?.kind).toBe("file-deputy");
      expect(ask({ path: "l1", file: "l9", dir: "l2" })?.kind).toBe(
        "file-deputy",
      );
    },
  );

  it.skipIf(!!failed)(
    needsLink(
      "asks for the chain that is not followed to its end",
      failed ?? dirLink,
    ),
    () => {
      expect(ask({ path: "l1" })?.kind).toBe("file-deputy");
      expect(resolveRealPath("l1", chain)?.isWithinWorkspace).toBe(false);
      expect(ask({ path: "m1" })?.kind).toBe("file-deputy");
    },
  );

  it.skipIf(!!failed)(
    needsLink(
      "does not remember an answer it did not reach",
      failed ?? dirLink,
    ),
    () => {
      const walk = newLinkWalk();
      const home = os.homedir();
      expect(
        resolveRealPath("l1", chain, home, [], walk)?.isWithinWorkspace,
      ).toBe(false);
      for (let i = 1; i <= 17; i++) {
        expect(
          resolveRealPath(`l${i}`, chain, home, [], walk)?.isWithinWorkspace,
          `l${i}`,
        ).toBe(false);
      }
      const end = path.join(outside, "new.txt");
      expect(walk.seen.get(path.join(chain, "l2"))).toBe(end);
      expect(walk.seen.has(path.join(chain, "l1"))).toBe(false);
    },
  );

  it.skipIf(!!failed)(
    needsLink("follows a short chain to a new file inside", failed ?? dirLink),
    () => {
      expect(resolveRealPath("k1", chain)?.isWithinWorkspace).toBe(true);
      expect(ask({ path: "k1", file: "k2" })).toBeUndefined();
    },
  );
});

/**
 * A built-in file tool has the path followed for it (`processedPathArgs`).
 * When following stops at the bound there is no real path, and the call is
 * judged as one outside the workspace, not by the text of the path.
 */
describe("a built-in file tool whose path is not followed to its end", () => {
  const realLimits = { ...COMMAND_LIMITS };
  afterEach(() => {
    Object.assign(COMMAND_LIMITS, realLimits);
  });
  const deep = `out-dir/${"d/".repeat(40)}f.txt`;
  const hitFor = (filepath: string) => {
    const parsedArgs = { filepath };
    const resolved = processedPathArgs(
      "read_file",
      parsedArgs,
      ws,
    )?.resolvedPath;
    return deputyCallHit({
      toolName: "read_file",
      parsedArgs,
      cwd: ws,
      workspaceDirs: [ws],
      resolved: resolved && {
        path: fileURLToPath(resolved.uri),
        withinWorkspace: resolved.isWithinWorkspace,
      },
    });
  };

  it.skipIf(!dirLink.ok)(
    needsLink("asks through a link that leaves the workspace", dirLink),
    () => {
      expect(hitFor(deep)?.kind).toBe("file-deputy");
      COMMAND_LIMITS.mcpArgDiskReads = 20;
      const args = processedPathArgs("read_file", { filepath: deep }, ws);
      expect(args?.resolvedPath.isWithinWorkspace).toBe(false);
      expect(hitFor(deep)?.kind).toBe("file-deputy");
      expect(hitFor(deep)?.path).toContain("outside the workspace");
    },
  );

  it("asks for a path inside too, and not below the bound", () => {
    const inside = `src/${"d/".repeat(40)}f.txt`;
    expect(hitFor(inside)).toBeUndefined();
    expect(hitFor("a.txt")).toBeUndefined();
    COMMAND_LIMITS.mcpArgDiskReads = 20;
    expect(hitFor(inside)?.kind).toBe("file-deputy");
    expect(hitFor("a.txt")).toBeUndefined();
  });
});

/**
 * `\\localhost\C$\x` is the admin share of this computer: the file `C:\x`. Its
 * file URI has the host `localhost`, which Node does not turn back into a
 * path, so the resolver must not take the path from the URI. It answers on
 * every platform: where `\` is no separator the text is a file name in the
 * workspace.
 */
describe("a UNC path to this computer", () => {
  const share = (file: string, host = "localhost") =>
    `\\\\${host}\\${file.slice(0, 1)}$${file.slice(2)}`;
  const inWs = path.join(ws, "a.txt");
  const secret = path.join(outside, "secret.txt");
  const inside = [
    share(inWs),
    share(inWs, "LOCALHOST"),
    share(inWs, "127.0.0.1"),
    share(inWs).replace(/\\/g, "/"),
  ];
  const elsewhere = [
    share(secret),
    share(secret, "127.0.0.1"),
    share(secret).replace(/\\/g, "/"),
    "\\\\localhost\\nosuchshare\\a.txt",
  ];
  const windows = process.platform === "win32";
  const off = (...ids: string[]) => ({
    builtin: Object.fromEntries(ids.map((id) => [id, false])),
  });
  const input = (filePath: string) => ({
    toolName: "mcp__files__open",
    parsedArgs: { path: filePath },
    mcp: true,
    cwd: ws,
    workspaceDirs: [ws],
    resolvePath: localLinkResolver([ws]),
  });

  it.each([...inside, ...elsewhere, "\\\\localhost\\"])(
    "is answered by the link resolver: %s",
    (raw) => {
      const answer = localLinkResolver([ws])!(raw, newLinkWalk());
      expect(typeof answer?.path).toBe("string");
      expect(typeof answer?.withinWorkspace).toBe("boolean");
    },
  );

  it.skipIf(!windows).each(inside)(
    "follows the admin share to the drive it names: %s",
    (raw) => {
      const answer = localLinkResolver([ws])!(raw, newLinkWalk());
      expect(answer).toEqual({ path: inWs, withinWorkspace: true });
    },
  );

  it.skipIf(!windows).each([...inside, ...elsewhere])(
    "asks as a network path: %s",
    (raw) => {
      expect(deputyCallHit(input(raw))?.path).toContain("network");
    },
  );

  it.skipIf(!windows)(
    "reads the share alone as the drive, not the folder the process is in",
    () => {
      const root = path.parse(ws).root;
      const bare = share(root).replace(/\\$/, "");
      for (const raw of [bare, `${bare}\\`]) {
        const answer = localLinkResolver([ws])!(raw, newLinkWalk());
        expect(answer).toEqual({ path: root, withinWorkspace: false });
      }
    },
  );

  it.skipIf(!windows).each(elsewhere)(
    "is not within the workspace when it names a file elsewhere: %s",
    (raw) => {
      const answer = localLinkResolver([ws])!(raw, newLinkWalk());
      expect(answer?.withinWorkspace).toBe(false);
      if (!raw.includes("nosuchshare")) expect(answer?.path).toBe(secret);
    },
  );

  it.skipIf(!windows).each(elsewhere)(
    "asks as outside the workspace with the network check off: %s",
    (raw) => {
      const approval = off("protect-network-paths");
      const hit = deputyCallHit({ ...input(raw), approval });
      expect(hit?.kind).toBe("file-deputy");
      expect(hit?.path).toContain("outside the workspace");
    },
  );

  it.skipIf(!windows).each(inside)(
    "does not ask inside the workspace with the network check off: %s",
    (raw) => {
      const approval = off("protect-network-paths");
      expect(deputyCallHit({ ...input(raw), approval })).toBeUndefined();
    },
  );

  it.each(elsewhere)(
    "is allowed with the network and outside-paths checks off: %s",
    (raw) => {
      const approval = off("protect-network-paths", "ask-outside-paths");
      expect(deputyCallHit({ ...input(raw), approval })).toBeUndefined();
    },
  );

  it("does not throw with every check off", () => {
    const approval = off(
      "ask-outside-paths",
      "protect-network-paths",
      "ask-odd-paths",
      "protect-policy-files",
    );
    for (const raw of [...inside, ...elsewhere]) {
      expect(deputyCallHit({ ...input(raw), approval })).toBeUndefined();
    }
  });
});

/**
 * `D:` alone, given as a workspace folder, is the drive. Node reads it as the
 * folder the process is in on that drive, which is some other place.
 */
describe.skipIf(process.platform !== "win32")(
  "a workspace given as a bare drive",
  () => {
    const drive = ws.slice(0, 2);
    const other = drive.toLowerCase() === "q:" ? "R:" : "Q:";

    it.each([drive, drive.toLowerCase()])("%s holds what is on it", (dir) => {
      const resolve = localLinkResolver([dir])!;
      expect(resolve(path.join(ws, "a.txt"), newLinkWalk())).toEqual({
        path: path.join(ws, "a.txt"),
        withinWorkspace: true,
      });
      expect(resolve(`${other}\\x.txt`, newLinkWalk())?.withinWorkspace).toBe(
        false,
      );
    });

    it("joins a relative path to the drive, not to the process's folder", () => {
      const answer = localLinkResolver([drive])!("no-such.txt", newLinkWalk());
      expect(answer?.path.toLowerCase()).toBe(
        `${drive}\\no-such.txt`.toLowerCase(),
      );
      expect(answer?.withinWorkspace).toBe(true);
    });

    it("holds what is on it as a second folder", () => {
      const resolve = localLinkResolver([outside, drive])!;
      const answer = resolve(path.join(ws, "a.txt"), newLinkWalk());
      expect(answer?.withinWorkspace).toBe(true);
    });

    it("an MCP path on another drive asks, and one on the drive does not", () => {
      const ask = (filePath: string) =>
        deputyCallHit({
          toolName: "mcp__files__open",
          parsedArgs: { path: filePath },
          mcp: true,
          cwd: drive,
          workspaceDirs: [drive],
          resolvePath: localLinkResolver([drive]),
        });
      expect(ask(`${other}\\x.txt`)?.path).toContain("outside the workspace");
      expect(ask(path.join(ws, "a.txt"))).toBeUndefined();
    });
  },
);
