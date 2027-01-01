import fs from "node:fs";
import os from "node:os";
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

import { checkpointStoreFor } from "../checkpoints/sessionCheckpoints.js";
import { getCurrentSession, updateSessionHistory } from "../session.js";
import { resetUserNotices, setUserNoticeSink } from "../util/userNotice.js";

import { editTool } from "./edit.js";
import { multiEditTool } from "./multiEdit.js";
import { writeFileTool } from "./writeFile.js";

vi.mock("../telemetry/telemetryService.js");

// The three file tools snapshot their target before writing, so /rewind can
// put it back. Real file system, in a temp folder; the checkpoint store lives
// in this worker's temp global folder (vitest.global-dir-setup.ts).
describe("file tools take a checkpoint before they write", () => {
  let dir: string;
  let notices: string[];

  beforeEach(() => {
    notices = [];
    resetUserNotices();
    setUserNoticeSink((text) => notices.push(text));
    // native: the store keys a file by its real name (a Windows 8.3 temp folder such as RUNNER~1 as its long name), so the paths asserted here are built the same way
    dir = fs.realpathSync.native(
      fs.mkdtempSync(path.join(os.tmpdir(), "cn-ckpt-hooks-")),
    );
    updateSessionHistory([
      { message: { role: "user", content: "rename foo" }, contextItems: [] },
    ]);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    resetUserNotices();
    delete process.env.CONTINUOUS_CHECKPOINTS;
    checkpointStoreFor(getCurrentSession().sessionId).deleteAll();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const store = () => checkpointStoreFor(getCurrentSession().sessionId);

  it("Edit, MultiEdit and Write are all captured in the prompt's turn", async () => {
    const a = path.join(dir, "a.txt");
    const b = path.join(dir, "b.txt");
    const c = path.join(dir, "c.txt");
    fs.writeFileSync(a, "foo\n");
    fs.writeFileSync(b, "foo foo\n");

    await editTool.run({
      resolvedPath: a,
      newContent: "bar\n",
      oldContent: "foo\n",
    });
    await multiEditTool.run({
      file_path: b,
      newContent: "bar bar\n",
      originalContent: "foo foo\n",
      editCount: 2,
    });
    await writeFileTool.run({ filepath: c, content: "new\n" });

    const turns = store().turns();
    expect(turns).toHaveLength(1);
    expect(turns[0].label).toBe("rename foo");
    expect(turns[0].files.map((f) => [f.uri, f.existed])).toEqual([
      [a, true],
      [b, true],
      [c, false],
    ]);

    // And the rewind puts every one back
    const result = store().rewind(turns[0].turnId);
    expect(result.refused).toEqual([]);
    expect(fs.readFileSync(a, "utf8")).toBe("foo\n");
    expect(fs.readFileSync(b, "utf8")).toBe("foo foo\n");
    expect(fs.existsSync(c)).toBe(false);
  });

  it("a write after the agent's own write is not flagged as an outside change", async () => {
    const a = path.join(dir, "a.txt");
    fs.writeFileSync(a, "1");
    await writeFileTool.run({ filepath: a, content: "2" });
    await writeFileTool.run({ filepath: a, content: "3" });
    const [item] = store().planRewind(store().turns()[0].turnId);
    expect(item).toMatchObject({ action: "restore", changedOutside: false });
  });

  it("a checkpoint failure never blocks the write", async () => {
    const a = path.join(dir, "a.txt");
    fs.writeFileSync(a, "1");
    const s = store();
    vi.spyOn(s, "snapshotBefore").mockImplementation(() => {
      throw new Error("disk full");
    });
    await writeFileTool.run({ filepath: a, content: "2" });
    expect(fs.readFileSync(a, "utf8")).toBe("2");
    // And the person is told: which file, why, and what to do
    expect(notices).toHaveLength(1);
    expect(notices[0]).toContain(`No checkpoint was kept for ${a}`);
    expect(notices[0]).toContain("disk full");
    expect(notices[0]).toContain("/rewind cannot put this file back");
    expect(notices[0]).toContain("CONTINUOUS_CHECKPOINTS=off");
  });

  it("a file that is copied says nothing", async () => {
    const a = path.join(dir, "a.txt");
    fs.writeFileSync(a, "1");
    await writeFileTool.run({ filepath: a, content: "2" });
    expect(notices).toEqual([]);
  });

  it("a secret file is not copied, and the person is told once which file, why and what to do", async () => {
    const env = path.join(dir, ".env");
    fs.writeFileSync(env, "KEY=1\n");
    await writeFileTool.run({ filepath: env, content: "KEY=2\n" });
    await editTool.run({
      resolvedPath: env,
      newContent: "KEY=3\n",
      oldContent: "KEY=2\n",
    });
    expect(store().turns()[0].files).toEqual([
      { uri: env, existed: true, skipped: "secret" },
    ]);
    expect(notices).toHaveLength(1);
    expect(notices[0]).toContain(`No checkpoint was kept for ${env}`);
    expect(notices[0]).toContain("can hold credentials");
    expect(notices[0]).toContain("copy it aside");
    expect(notices[0]).toContain("/rewind cannot put this file back");
    expect(notices[0]).not.toMatch(/try again/i);
  });

  it("CONTINUOUS_CHECKPOINTS=off turns snapshots off", async () => {
    process.env.CONTINUOUS_CHECKPOINTS = "off";
    const a = path.join(dir, "a.txt");
    await writeFileTool.run({ filepath: a, content: "x" });
    expect(store().turns()).toEqual([]);
  });

  it("nothing is written into the workspace", async () => {
    const a = path.join(dir, "a.txt");
    fs.writeFileSync(a, "1");
    await writeFileTool.run({ filepath: a, content: "2" });
    expect(fs.readdirSync(dir)).toEqual(["a.txt"]);
  });
});

// A project whose path is written with an 8.3 short name (C:\Users\RUNNER~1\...)
// is the same project: its files are copied like any other, and a secret file
// in it is still not.
const shortNames = shortNameTestDir("cn-ckpt-short-");
(shortNames.dir ? describe : describe.skip)(
  `checkpoints under an 8.3 short name${shortNames.why ? ` (skipped: ${shortNames.why})` : ""}`,
  () => {
    const base = shortNames.dir!;
    let shortProject: string;
    let notices: string[];
    const store = () => checkpointStoreFor(getCurrentSession().sessionId);

    beforeEach(() => {
      const project = path.join(base, "my long project name");
      fs.mkdirSync(project, { recursive: true });
      shortProject = path.join(
        base,
        windowsShortNameOf(base, "my long project name")!,
      );
      notices = [];
      resetUserNotices();
      setUserNoticeSink((text) => notices.push(text));
      updateSessionHistory([
        { message: { role: "user", content: "edit it" }, contextItems: [] },
      ]);
    });

    afterEach(() => {
      resetUserNotices();
      store().deleteAll();
    });

    afterAll(() => removeTestTempDir(base));

    it("a file reached by the short name is copied and can be put back", async () => {
      expect(path.basename(shortProject)).toMatch(/~\d/);
      const a = path.join(shortProject, "a.txt");
      fs.writeFileSync(a, "before\n");
      await writeFileTool.run({ filepath: a, content: "after\n" });

      const [file] = store().turns()[0].files;
      expect(file.skipped).toBeUndefined();
      expect(file.blob).toBeDefined();
      expect(notices).toEqual([]);

      store().rewind(store().turns()[0].turnId);
      expect(fs.readFileSync(a, "utf8")).toBe("before\n");
    });

    it("a secret file reached by the short name is still not copied, and says so", async () => {
      const env = path.join(shortProject, ".env");
      fs.writeFileSync(env, "KEY=1\n");
      await writeFileTool.run({ filepath: env, content: "KEY=2\n" });
      expect(store().turns()[0].files[0]).toMatchObject({ skipped: "secret" });
      expect(notices).toHaveLength(1);
      expect(notices[0]).toContain("can hold credentials");
    });
  },
);
