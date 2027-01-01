import * as nodePath from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { COMMAND_LIMITS } from "./commandLimits";
import { deputyCallHit, unexaminedText } from "./deputyCall";
import { deputyTargets, literalPrefix } from "./deputyTargets";

describe("literalPrefix", () => {
  it.each([
    ["/etc/**", "/etc"],
    ["../../**/.env", "../.."],
    ["src/**/*.ts", "src"],
    ["**/*.ts", undefined],
    ["*.ts", undefined],
    ["src/a.ts", "src"],
    ["/**", "/"],
    ["C:/Users/**", "C:/Users"],
  ])("%s", (pattern, expected) => {
    expect(literalPrefix(pattern)).toBe(expected);
  });
});

describe("deputyTargets", () => {
  it("reads a search path and a glob prefix", () => {
    expect(
      deputyTargets("grep_search", { query: "x", path: "/etc" }, false),
    ).toEqual({
      paths: ["/etc"],
      single: true,
    });
    expect(deputyTargets("grep_search", { query: "x" }, false)).toBeUndefined();
    expect(
      deputyTargets("file_glob_search", { pattern: "../**/*.key" }, false)
        ?.paths,
    ).toEqual([".."]);
  });

  it("reads path-named MCP arguments only", () => {
    const t = deputyTargets(
      "mcp__s__t",
      {
        path: "/a",
        content: "/b",
        nested: { target_dir: "/c", other: "/d" },
        files: ["/e", 3, "https://x/y"],
        url: "https://x",
      },
      true,
    );
    expect(t?.paths.sort()).toEqual(["/a", "/c", "/e"]);
  });
});

describe("deputyCallHit for search and MCP calls", () => {
  const at = {
    cwd: "/home/me/proj",
    home: "/home/me",
    flavor: "posix",
  } as const;

  it("asks for a glob that climbs out or starts elsewhere, not for one inside", () => {
    for (const pattern of ["../**/*.ts", "/etc/**", "~/.continuous/**"]) {
      expect(
        deputyCallHit({
          toolName: "file_glob_search",
          parsedArgs: { pattern },
          ...at,
        })?.kind,
        pattern,
      ).toBe("file-deputy");
    }
    for (const pattern of ["**/*.ts", "src/**/*.ts"]) {
      expect(
        deputyCallHit({
          toolName: "file_glob_search",
          parsedArgs: { pattern },
          ...at,
        }),
      ).toBeUndefined();
    }
  });

  it("asks for a search path elsewhere, honouring the switch", () => {
    const parsedArgs = { query: "x", path: "/srv" };
    expect(
      deputyCallHit({ toolName: "grep_search", parsedArgs, ...at }),
    ).toBeDefined();
    expect(
      deputyCallHit({
        toolName: "grep_search",
        parsedArgs,
        approval: { builtin: { "ask-outside-paths": false } },
        ...at,
      }),
    ).toBeUndefined();
  });

  it("asks for an MCP path argument, on both flavors' spellings", () => {
    expect(
      deputyCallHit({
        toolName: "mcp__s__t",
        parsedArgs: { path: "/srv/x" },
        mcp: true,
        ...at,
      }),
    ).toBeDefined();
    expect(
      deputyCallHit({
        toolName: "mcp__s__t",
        parsedArgs: { file: "NUL" },
        mcp: true,
        cwd: "C:/proj",
        home: "C:/Users/me",
        flavor: "win32",
      })?.path,
    ).toContain("device");
    expect(
      deputyCallHit({
        toolName: "mcp__s__t",
        parsedArgs: { path: "src/a.ts" },
        mcp: true,
        ...at,
      }),
    ).toBeUndefined();
  });
});

/**
 * `ab://../../x` is shaped like a URL and is a relative path as well: joined
 * to a folder, its `..` cancel `ab:` and then climb out. It is judged as the
 * path it is. A real URL, which stays under its own first segment, is not.
 */
describe("a relative path shaped like a URL", () => {
  const at = (flavor: "posix" | "win32") =>
    flavor === "posix"
      ? ({ cwd: "/home/me/proj", home: "/home/me", flavor } as const)
      : ({ cwd: "C:/Users/me/proj", home: "C:/Users/me", flavor } as const);
  const call = (path: string, flavor: "posix" | "win32") =>
    deputyCallHit({
      toolName: "mcp__s__t",
      parsedArgs: { path },
      mcp: true,
      ...at(flavor),
    });

  it.each([
    ["ab://../../secret.txt", "../secret.txt"],
    ["http://../../secret.txt", "../secret.txt"],
    ["https://example.com/../../../etc/passwd", "../etc/passwd"],
    ["ab://..\\..\\secret.txt", "../secret.txt"],
    ["ab://x/../../../secret.txt", "../secret.txt"],
    ["ab://.. /.. /secret.txt", "../secret.txt"],
    ["s3://bucket/../../..", ".."],
    ["ab://../../../../../etc/passwd", "../../../../etc/passwd"],
  ])("asks for %s, which is %s", (path, means) => {
    expect(deputyTargets("mcp__s__t", { path }, true)?.paths).toEqual([means]);
    for (const flavor of ["posix", "win32"] as const) {
      expect(call(path, flavor)?.kind, flavor).toBe("file-deputy");
      expect(call(path, flavor), flavor).toEqual(call(means, flavor));
    }
  });

  it("names where it lands", () => {
    expect(call("ab://../../../etc/passwd", "posix")?.path).toBe(
      "/home/etc/passwd, outside the workspace",
    );
    expect(call("ab://../../../../etc/passwd", "posix")?.path).toBe(
      "/etc/passwd, outside the workspace",
    );
  });

  it("is the file inside the workspace when that is where it lands", () => {
    expect(deputyTargets("mcp__s__t", { path: "ab://../a.ts" }, true)).toEqual({
      paths: ["a.ts"],
      single: false,
    });
    for (const flavor of ["posix", "win32"] as const) {
      expect(call("ab://../src/a.ts", flavor), flavor).toBeUndefined();
      expect(call("ab://x/../../src/../a.ts", flavor), flavor).toBeUndefined();
    }
    expect(
      deputyTargets("mcp__s__t", { path: "ab://.." }, true)?.paths,
    ).toEqual(["."]);
  });

  /**
   * Only `..` climbs for POSIX and for `path.resolve`, where `...` and `. .`
   * are ordinary names. Windows drops a trailing dot or space, so what such a
   * segment does there is not known from the text. Each reading is judged:
   * the segment as a name, as nothing, and as `..`.
   */
  it.each([
    "ab://.../../../../a/b/c/secret.txt",
    "ab://. ./../../../a/b/c/secret.txt",
    "ab://x/..././../../../../a/b/c/secret.txt",
  ])("judges %s as path.resolve reads it", (path) => {
    expect(deputyTargets("mcp__s__t", { path }, true)?.paths).toEqual([
      "../a/b/c/secret.txt",
      "../../a/b/c/secret.txt",
      "../../../a/b/c/secret.txt",
    ]);
    // With the odd segment counted as a `..` and nothing else, this was
    // /x/a/b/c/secret.txt: inside the workspace, and not asked.
    expect(nodePath.posix.resolve("/x/a/b/c", path)).toBe(
      "/x/a/b/a/b/c/secret.txt",
    );
    expect(
      deputyCallHit({
        toolName: "mcp__s__t",
        parsedArgs: { path },
        mcp: true,
        cwd: "/x/a/b/c",
        home: "/home/me",
        flavor: "posix",
      })?.path,
    ).toBe("/x/a/b/a/b/c/secret.txt, outside the workspace");
  });

  it.each([
    ["ab://.../../../../etc/passwd", "../etc/passwd"],
    ["ab://.../../../../../x", "../../x"],
    ["ab://.. /../../../x", "../x"],
  ])("reads %s as %s where only .. climbs", (path, means) => {
    expect(deputyTargets("mcp__s__t", { path }, true)?.paths[0]).toBe(means);
    for (const flavor of ["posix", "win32"] as const) {
      expect(call(path, flavor), flavor).toEqual(call(means, flavor));
      expect(call(path, flavor)?.kind, flavor).toBe("file-deputy");
    }
  });

  it("asks when only another reading of the segment leaves the workspace", () => {
    // As a name this is the file `x` in the workspace; as nothing it is ../x
    const path = "ab://.../../../x";
    expect(deputyTargets("mcp__s__t", { path }, true)?.paths).toEqual([
      "x",
      "../x",
      "../../x",
    ]);
    for (const flavor of ["posix", "win32"] as const) {
      expect(call(path, flavor), flavor).toEqual(call("../x", flavor));
    }
  });

  it("stays quiet when every reading stays inside or under the first folder", () => {
    expect(
      deputyTargets("mcp__s__t", { path: "ab://x/.../../y" }, true)?.paths,
    ).toEqual(["y"]);
    expect(
      deputyTargets("mcp__s__t", { uri: "https://example.com/.../a" }, true)
        ?.paths,
    ).toEqual([]);
    for (const flavor of ["posix", "win32"] as const) {
      expect(call("ab://x/.../../y", flavor), flavor).toBeUndefined();
    }
  });

  it.each([
    "https://example.com/a",
    "https://example.com/a/../b",
    "http://localhost:3000/x/./y",
    "s3://bucket/key/..",
    "postgres://db/..hidden/x",
  ])("leaves the URL %s alone", (uri) => {
    expect(deputyTargets("mcp__s__t", { uri }, true)?.paths).toEqual([]);
  });
});

/**
 * No MCP argument is left unexamined without saying so: a path is found at any
 * nesting and after any number of others, and a call past the bound on total
 * work is a hit of the same kind as a path outside the workspace.
 */
describe("MCP arguments of any depth and number", () => {
  const realLimits = { ...COMMAND_LIMITS };
  afterEach(() => {
    Object.assign(COMMAND_LIMITS, realLimits);
  });

  const OUTSIDE = "/etc/passwd";
  const call = (
    parsedArgs: Record<string, unknown>,
    over: { approval?: { builtin?: Record<string, boolean> } } = {},
  ) =>
    deputyCallHit({
      toolName: "mcp__files__open",
      parsedArgs,
      mcp: true,
      cwd: "/home/me/proj",
      home: "/home/me",
      flavor: "posix",
      ...over,
    });
  const inside = (n: number) => Array.from({ length: n }, (_, i) => `src/${i}`);
  /** `leaf` under `n` objects, built without recursion so that `n` can be large */
  const under = (n: number, leaf: unknown) => {
    let value = leaf;
    for (let i = 0; i < n; i++) value = { a: value };
    return value as Record<string, unknown>;
  };
  const boxed = (n: number, leaf: unknown) => {
    let value = leaf;
    for (let i = 0; i < n; i++) value = [value];
    return value;
  };
  const timed = <T>(run: () => T): T => {
    const start = Date.now();
    const result = run();
    expect(Date.now() - start).toBeLessThan(5_000);
    return result;
  };

  it.each([
    ["six objects", under(6, { path: OUTSIDE })],
    ["six arrays", { items: boxed(6, { path: OUTSIDE }) }],
    [
      "objects and arrays in turn",
      { a: [{ b: [{ c: [{ path: OUTSIDE }] }] }] },
    ],
    ["sixty objects", under(60, { path: OUTSIDE })],
    ["arrays under a path name", { paths: boxed(6, OUTSIDE) }],
    ["an object in an array under a path name", { files: [{ path: OUTSIDE }] }],
  ])("asks for a path outside the workspace under %s", (_, args) => {
    const hit = call(args as Record<string, unknown>);
    expect(hit?.kind).toBe("file-deputy");
    expect(hit?.path).toBe(`${OUTSIDE}, outside the workspace`);
  });

  it.each([70, 1_999])(
    "asks for a path outside the workspace after %i inside it",
    (count) => {
      const last = call({ paths: [...inside(count), OUTSIDE] });
      expect(last?.path).toBe(`${OUTSIDE}, outside the workspace`);
      const laterKey = call({ paths: inside(count), target: OUTSIDE });
      expect(laterKey?.path).toBe(`${OUTSIDE}, outside the workspace`);
      const first = call({ target: OUTSIDE, paths: inside(count) });
      expect(first?.path).toBe(`${OUTSIDE}, outside the workspace`);
    },
  );

  it("reads the same path once", () => {
    const paths = Array.from({ length: 5_000 }, () => "src/a.ts");
    expect(deputyTargets("mcp__s__t", { paths }, true)).toEqual({
      paths: ["src/a.ts"],
      single: false,
    });
  });

  it("follows the schema into the items of an array", () => {
    const schema = {
      properties: {
        batch: {
          type: "array",
          items: {
            type: "object",
            properties: { where: { type: "string", format: "uri" } },
          },
        },
      },
    };
    const parsedArgs = { batch: [{ where: "a.txt" }, { where: OUTSIDE }] };
    expect(
      deputyTargets("mcp__s__t", parsedArgs, true, schema)?.paths.sort(),
    ).toEqual([OUTSIDE, "a.txt"]);
    expect(deputyTargets("mcp__s__t", parsedArgs, true)?.paths).toEqual([]);
  });

  it("leaves ordinary small calls as they were", () => {
    expect(call({ path: "src/a.ts", content: "/etc/passwd" })).toBeUndefined();
    expect(
      call({ edits: [{ file: "src/a.ts" }, { file: "docs/b.md" }] }),
    ).toBeUndefined();
    expect(call(under(6, { path: "src/a.ts" }))).toBeUndefined();
    expect(call({ paths: inside(70) })).toBeUndefined();
    expect(call({ query: "x", limit: 3, tags: ["a", "b"] })).toBeUndefined();
    expect(call({})).toBeUndefined();
    expect(
      deputyTargets("mcp__s__t", { path: "src/a.ts", n: [1, 2] }, true),
    ).toEqual({ paths: ["src/a.ts"], single: false });
  });

  it.each([
    [
      "very wide",
      () => ({ path: "src/a.ts", other: new Array(1_200_000).fill(0) }),
    ],
    ["very deep", () => under(1_200_000, { note: "x" })],
    [
      "wide and deep",
      () => ({ rows: boxed(600_000, new Array(600_000).fill("x")) }),
    ],
  ])("fails closed, and quickly, on %s arguments", (_, build) => {
    const args = build();
    const targets = timed(() => deputyTargets("mcp__s__t", args, true));
    expect(targets?.unexamined).toBe("more than 1000000 values");
    const hit = timed(() => call(args));
    expect(hit?.kind).toBe("file-deputy");
    expect(hit?.path).toBe(unexaminedText("more than 1000000 values"));
    expect(hit?.path).toContain("not all examined");
  });

  it("fails closed, and quickly, on more different paths than are judged", () => {
    const args = { paths: inside(50_000) };
    const hit = timed(() => call(args));
    expect(hit?.kind).toBe("file-deputy");
    expect(hit?.path).toBe(unexaminedText("more than 2000 different paths"));
    // One that can be named is named instead
    expect(call({ target: OUTSIDE, ...args })?.path).toBe(
      `${OUTSIDE}, outside the workspace`,
    );
  });

  it("does not fail closed just below the bounds", () => {
    COMMAND_LIMITS.mcpArgNodes = 50;
    COMMAND_LIMITS.mcpArgPaths = 10;
    // 1 key + 10 paths + 1 key + 38 numbers: fifty values
    const most = { paths: inside(10), other: new Array(38).fill(0) };
    expect(call(most)).toBeUndefined();
    expect(call({ ...most, one: 1 })?.path).toBe(
      unexaminedText("more than 50 values"),
    );
    expect(call({ paths: inside(11) })?.path).toBe(
      unexaminedText("more than 10 different paths"),
    );
  });

  it("is switched by the same checks as a path that was read", () => {
    COMMAND_LIMITS.mcpArgNodes = 5;
    const args = { other: new Array(10).fill(0) };
    expect(call(args)?.kind).toBe("file-deputy");
    const builtin = {
      "ask-outside-paths": false,
      "protect-network-paths": false,
      "ask-odd-paths": false,
      "protect-policy-files": false,
    };
    expect(call(args, { approval: { builtin } })).toBeUndefined();
    // Any one of them still on is enough: what was not read may be its kind
    for (const id of Object.keys(builtin)) {
      expect(
        call(args, { approval: { builtin: { ...builtin, [id]: true } } })?.kind,
        id,
      ).toBe("file-deputy");
    }
  });
});
