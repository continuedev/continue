import * as fs from "fs";
import * as path from "path";

import { ContinueErrorReason } from "core/util/errors.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { editTool } from "./edit.js";
import { multiEditTool } from "./multiEdit.js";
import { readFileTool } from "./readFile.js";
import { writeFileTool } from "./writeFile.js";

vi.mock("../services/index.js", () => ({
  services: {
    toolPermissions: {
      isHeadless: () => false,
      getCurrentMode: () => "normal",
    },
  },
}));
vi.mock("../telemetry/telemetryService.js");
vi.mock("../checkpoints/sessionCheckpoints.js", () => ({
  checkpointBeforeWrite: vi.fn(),
  checkpointAfterWrite: vi.fn(),
}));

describe("a file the agent wrote counts as read", () => {
  let dir: string;
  let file: string;

  beforeEach(() => {
    // Inside the working directory, so no outside-workspace question
    dir = fs.mkdtempSync(path.join(process.cwd(), "read-tracking-"));
    file = path.join(dir, "a.txt");
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  async function write(content: string) {
    const prepared = await writeFileTool.preprocess!({
      filepath: file,
      content,
    });
    await writeFileTool.run(prepared.args);
  }

  async function multiEdit(from: string, to: string) {
    const prepared = await multiEditTool.preprocess!({
      file_path: file,
      edits: [{ old_string: from, new_string: to }],
    });
    await multiEditTool.run(prepared.args);
  }

  async function edit(from: string, to: string) {
    const prepared = await editTool.preprocess!({
      file_path: file,
      old_string: from,
      new_string: to,
    });
    await editTool.run(prepared.args);
  }

  it("can be changed with MultiEdit and then Edit at once", async () => {
    await write("one two\n");
    await multiEdit("one", "1");
    await edit("two", "2");
    await multiEdit("1 2", "3");
    expect(fs.readFileSync(file, "utf-8")).toBe("3\n");
  });

  it("must be read again once something else changed it", async () => {
    await write("one\n");
    fs.writeFileSync(file, "someone else\n");

    const error = await edit("someone", "x").catch((e) => e);
    expect(error.reason).toBe(ContinueErrorReason.EditToolFileNotRead);
    expect(error.message).toContain("changed on disk since you wrote it");

    await readFileTool.run({ filepath: file });
    await edit("someone", "x");
    expect(fs.readFileSync(file, "utf-8")).toBe("x else\n");
  });

  it("does not count for a file that was only there already", async () => {
    fs.writeFileSync(file, "one\n");
    const error = await edit("one", "1").catch((e) => e);
    expect(error.reason).toBe(ContinueErrorReason.EditToolFileNotRead);
  });
});

describe("what the model is told about reading first", () => {
  it.each([editTool, multiEditTool])(
    "$name counts a file it wrote",
    ({ description }) => {
      expect(description).toContain("or wrote it with Write");
      expect(description).not.toContain("if you have not read the file");
    },
  );
});
