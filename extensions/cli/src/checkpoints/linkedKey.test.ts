import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { removeTestTempDir } from "core/util/testTempDir.js";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";

import { getCurrentSession, updateSessionHistory } from "../session.js";
import { resetUserNotices, setUserNoticeSink } from "../util/userNotice.js";

import {
  checkpointAfterWrite,
  checkpointBeforeWrite,
  checkpointStoreFor,
  pickStoredKey,
} from "./sessionCheckpoints.js";

vi.mock("../telemetry/telemetryService.js");

/**
 * A file replaced by a link after its snapshot names another file. That file's
 * contents must not be kept under the old name, and a rewind must not write
 * the old name's contents through the link.
 */

const base = fs.realpathSync.native(
  fs.mkdtempSync(path.join(os.tmpdir(), "cn-ckpt-link-")),
);

/** Why a file link cannot be made here (Windows without the right). */
const noFileLinks = (() => {
  try {
    fs.writeFileSync(path.join(base, "probe"), "");
    fs.symlinkSync(path.join(base, "probe"), path.join(base, "probe-link"));
    return undefined;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code ?? "no symlinks";
  }
})();

const agentWrite = (file: string, content: string) => {
  checkpointBeforeWrite(file);
  fs.writeFileSync(file, content);
  checkpointAfterWrite(file, content);
};
const store = () => checkpointStoreFor(getCurrentSession().sessionId);
const start = () => {
  resetUserNotices();
  setUserNoticeSink(() => {});
  updateSessionHistory([
    { message: { role: "user", content: "edit it" }, contextItems: [] },
  ]);
};

afterEach(() => {
  resetUserNotices();
  store().deleteAll();
});
afterAll(() => removeTestTempDir(base));

describe(`a file replaced by a link${noFileLinks ? ` (skipped: ${noFileLinks})` : ""}`, () => {
  it.skipIf(noFileLinks)("is not the key of the link's target", () => {
    start();
    const a = path.join(base, "a.txt");
    const b = path.join(base, "b.txt");
    fs.writeFileSync(a, "A\n");
    fs.writeFileSync(b, "B\n");
    agentWrite(a, "A2\n");
    fs.rmSync(a);
    fs.symlinkSync(b, a);
    agentWrite(a, "B2\n");

    const files = store().turns()[0].files;
    expect(files.map((f) => f.uri)).toEqual([a, b]);
    const result = store().rewind(store().turns()[0].turnId, {
      confirmChanged: true,
    });
    expect(fs.readFileSync(b, "utf8")).toBe("B\n");
    expect(result.restored).toEqual([b]);
    expect(result.failed.map((f) => f.uri)).toEqual([a]);
    expect(result.failed[0].error).toContain("Remove the link");
  });
});

describe("a folder replaced by a link (a junction on Windows)", () => {
  it("is not the key of the file the link leads to", () => {
    start();
    const one = path.join(base, "one");
    const two = path.join(base, "two");
    fs.mkdirSync(one);
    fs.mkdirSync(two);
    const a = path.join(one, "x.txt");
    const b = path.join(two, "x.txt");
    fs.writeFileSync(a, "A\n");
    fs.writeFileSync(b, "B\n");
    agentWrite(a, "A2\n");
    fs.rmSync(one, { recursive: true });
    fs.symlinkSync(two, one, "junction");

    expect(pickStoredKey(b, [a])).toBe(b);
    agentWrite(b, "B2\n");
    expect(
      store()
        .turns()[0]
        .files.map((f) => f.uri),
    ).toEqual([a, b]);
    fs.rmSync(one);
  });
});
