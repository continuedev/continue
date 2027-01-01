import fs from "node:fs";
import path from "node:path";

import {
  removeTestTempDir,
  shortNameTestDir,
  windowsShortNameOf,
} from "core/util/testTempDir.js";
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { getCurrentSession, updateSessionHistory } from "../session.js";
import { resetUserNotices, setUserNoticeSink } from "../util/userNotice.js";

import {
  checkpointAfterWrite,
  checkpointBeforeWrite,
  checkpointStoreFor,
  pickStoredKey,
  turnRefFromHistory,
} from "./sessionCheckpoints.js";

vi.mock("../telemetry/telemetryService.js");

/**
 * One file is one checkpoint entry, whichever way the agent spelled its path.
 * The key used to keep the spelling it was given (`fs.realpathSync` resolves
 * links but not 8.3 short names or letter case), so the file reached once by
 * its long name and once by MYLONG~1 got two entries: the second snapshot was
 * taken after the first write, and a rewind put the file back to the wrong
 * contents.
 */

describe("pickStoredKey (no file system needed)", () => {
  const canon = (k: string) => k.toLowerCase().replace("short~1", "long");

  it("uses the canonical key for a file the store has not seen", () => {
    expect(pickStoredKey("/w/long/a", [], canon)).toBe("/w/long/a");
    expect(pickStoredKey("/w/long/a", ["/w/other"], canon)).toBe("/w/long/a");
  });

  it("keeps the spelling an older store already holds for the same file", () => {
    expect(pickStoredKey("/w/long/a", ["/w/short~1/a"], canon)).toBe(
      "/w/short~1/a",
    );
  });

  it("prefers an exact match", () => {
    expect(
      pickStoredKey("/w/long/a", ["/w/short~1/a", "/w/long/a"], canon),
    ).toBe("/w/long/a");
  });

  it("a key that cannot be canonicalised is left alone", () => {
    const boom = () => {
      throw new Error("x");
    };
    expect(pickStoredKey("/w/long/a", ["/w/short~1/a"], boom)).toBe(
      "/w/long/a",
    );
  });
});

const volume = shortNameTestDir("cn-ckpt-key-");
(volume.dir ? describe : describe.skip)(
  `two spellings of one file${volume.why ? ` (skipped: ${volume.why})` : ""}`,
  () => {
    const base = volume.dir!;
    let longFile: string;
    let shortFile: string;
    const store = () => checkpointStoreFor(getCurrentSession().sessionId);

    /** What the agent does: snapshot, write, record. */
    const agentWrite = (file: string, content: string) => {
      checkpointBeforeWrite(file);
      fs.writeFileSync(file, content);
      checkpointAfterWrite(file, content);
    };

    beforeEach(() => {
      resetUserNotices();
      setUserNoticeSink(() => {});
      const project = path.join(base, "my long project name");
      fs.mkdirSync(project, { recursive: true });
      longFile = path.join(project, "a.txt");
      shortFile = path.join(
        base,
        windowsShortNameOf(base, "my long project name")!,
        "a.txt",
      );
      fs.writeFileSync(longFile, "original\n");
      updateSessionHistory([
        { message: { role: "user", content: "edit it" }, contextItems: [] },
      ]);
    });

    afterEach(() => {
      resetUserNotices();
      store().deleteAll();
    });

    afterAll(() => removeTestTempDir(base));

    it("share one entry, taken before the first write", () => {
      agentWrite(longFile, "one\n");
      agentWrite(shortFile, "two\n");
      const files = store().turns()[0].files;
      expect(files).toHaveLength(1);
      expect(fs.readFileSync(longFile, "utf8")).toBe("two\n");
      store().rewind(store().turns()[0].turnId);
      expect(fs.readFileSync(longFile, "utf8")).toBe("original\n");
    });

    it("share one entry when the drive letter is written in the other case", () => {
      const flipped =
        (longFile[0] === longFile[0].toUpperCase()
          ? longFile[0].toLowerCase()
          : longFile[0].toUpperCase()) + longFile.slice(1);
      agentWrite(longFile, "one\n");
      agentWrite(flipped, "two\n");
      expect(store().turns()[0].files).toHaveLength(1);
      store().rewind(store().turns()[0].turnId);
      expect(fs.readFileSync(longFile, "utf8")).toBe("original\n");
    });

    it("a new file under the short name is keyed under the long one", () => {
      const created = path.join(path.dirname(longFile), "new.txt");
      const viaShort = path.join(path.dirname(shortFile), "new.txt");
      agentWrite(viaShort, "x\n");
      expect(
        store()
          .turns()[0]
          .files.map((f) => f.uri),
      ).toEqual([
        fs.realpathSync.native(path.dirname(longFile)) + path.sep + "new.txt",
      ]);
      store().rewind(store().turns()[0].turnId);
      expect(fs.existsSync(created)).toBe(false);
    });

    it("a store written by an older version under the short spelling is used, not duplicated", () => {
      // What the old keyFor recorded: the spelling it was given
      const s = store();
      const ref = turnRefFromHistory(getCurrentSession().history);
      s.snapshotBefore(shortFile, ref);
      fs.writeFileSync(shortFile, "one\n");
      s.recordWrite(shortFile, "one\n");

      checkpointBeforeWrite(longFile);
      expect(store().turns()).toHaveLength(1);
      expect(
        store()
          .turns()[0]
          .files.map((f) => f.uri),
      ).toEqual([shortFile]);
    });
  },
);
