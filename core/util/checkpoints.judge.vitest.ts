import * as fs from "node:fs";
import * as nodePath from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { IDE } from "..";
import {
  checkpointSkipNotice,
  judgeCheckpointFile,
  MAX_CHECKPOINT_FILE_BYTES,
  snapshotFile,
} from "./checkpoints";
import {
  removeTestTempDir,
  shortNameTestDir,
  windowsShortNameOf,
} from "./testTempDir";

/**
 * The chat webview has no file system, so it cannot tell a short name that
 * exists (MYLONG~1) from one that does not. It asks core, which can
 * (`checkpoints/judgeFile`), and shows the person why a file got no checkpoint.
 */

function ideWith(files: Record<string, string>): IDE {
  return {
    fileExists: async (u: string) => u in files,
    readFile: async (u: string) => files[u],
    getFileStats: async (us: string[]) =>
      Object.fromEntries(
        us
          .filter((u) => u in files)
          .map((u) => [u, { size: files[u].length, lastModified: 0 }]),
      ),
  } as unknown as IDE;
}

describe("snapshotFile with a judgement from core", () => {
  const uri = "file:///C:/Users/me/MYLONG~1/a.ts";

  it("without one, a short name is judged as the webview can (secret)", async () => {
    const r = await snapshotFile(ideWith({ [uri]: "x" }), uri);
    expect(r).toEqual({ uri, existed: true, skipped: "secret" });
  });

  it("takes the judgement core gave: a short name that exists is a file", async () => {
    const r = await snapshotFile(ideWith({ [uri]: "x" }), uri, async () => ({
      secret: false,
    }));
    expect(r).toEqual({ uri, existed: true, content: "x" });
  });

  it("a judgement of secret still keeps the contents out", async () => {
    const r = await snapshotFile(
      ideWith({ "file:///w/a.ts": "TOKEN" }),
      "file:///w/a.ts",
      async () => ({ secret: true }),
    );
    expect(r).toEqual({
      uri: "file:///w/a.ts",
      existed: true,
      skipped: "secret",
    });
  });
});

describe("judgeCheckpointFile", () => {
  it("marks a credential file", () => {
    expect(judgeCheckpointFile("file:///w/.env")).toEqual({ secret: true });
  });

  it("leaves an ordinary file alone", () => {
    expect(judgeCheckpointFile("file:///w/src/a.ts")).toEqual({
      secret: false,
    });
  });

  it("a short name that matches no file is secret, and says so", () => {
    expect(judgeCheckpointFile("file:///C:/Users/me/NOSUCH~1/a.ts")).toEqual({
      secret: true,
      shortName: true,
    });
  });
});

const volume = shortNameTestDir("cn-ckpt-judge-");
const real = volume.dir ? describe : describe.skip;

real(
  `judgeCheckpointFile on a real short name${volume.why ? ` (skipped: ${volume.why})` : ""}`,
  () => {
    const base = volume.dir!;
    let shortFile: string;
    beforeAll(() => {
      const project = nodePath.join(base, "my long project name");
      fs.mkdirSync(project, { recursive: true });
      fs.writeFileSync(nodePath.join(project, "a.ts"), "");
      const s = windowsShortNameOf(base, "my long project name");
      if (!s) throw new Error("no short name");
      shortFile = nodePath.join(base, s, "a.ts");
    });
    afterAll(() => removeTestTempDir(base));

    it("a file under a short name that exists is not secret", () => {
      expect(judgeCheckpointFile(pathToFileURL(shortFile).href)).toEqual({
        secret: false,
      });
    });
  },
);

describe("checkpointSkipNotice", () => {
  const f = (skipped: string) => ({
    uri: "file:///w/a.ts",
    existed: true,
    skipped: skipped as any,
  });

  it("is silent for a file that was kept or did not exist", () => {
    expect(
      checkpointSkipNotice({ uri: "u", existed: true, content: "x" }),
    ).toBeUndefined();
    expect(checkpointSkipNotice({ uri: "u", existed: false })).toBeUndefined();
  });

  it.each([
    ["secret", "credentials"],
    ["too_large", `${MAX_CHECKPOINT_FILE_BYTES} bytes`],
    ["unreadable", "could not be read"],
    ["evicted", "over their limit"],
  ])("names the file and the reason for %s", (skipped, reason) => {
    const text = checkpointSkipNotice(f(skipped))!;
    expect(text).toContain("file:///w/a.ts");
    expect(text).toContain(reason);
    expect(text).toContain("Restoring");
    expect(text.toLowerCase()).not.toContain("try again");
  });

  it("explains an unexpandable short name, and what to do", () => {
    const text = checkpointSkipNotice(f("secret"), { shortName: true })!;
    expect(text).toContain("8.3 short name");
    expect(text).toContain("full name");
  });
});
