import * as fs from "fs";
import * as path from "path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  createSession,
  keepCopyBeforeEdit,
  loadSessionById,
  startNewSession,
} from "../session.js";

import { fileSeenState, markFileAsWritten } from "./readFile.js";

vi.mock("../services/index.js", () => ({ services: {} }));

// What the agent wrote counts as read only while the conversation that wrote it
// still holds the content
describe("the written-file record is dropped with its conversation", () => {
  let dir: string;
  let file: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(process.cwd(), "written-record-"));
    file = path.join(fs.realpathSync(dir), "a.txt");
    createSession([]);
    fs.writeFileSync(file, "one\n");
    markFileAsWritten(file, "one\n");
    expect(fileSeenState(file)).toBe("seen");
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("on a new session (/clear)", () => {
    startNewSession();
    expect(fileSeenState(file)).toBe("no");
  });

  it("when a saved session is loaded (/resume)", () => {
    loadSessionById("some-other-session");
    expect(fileSeenState(file)).toBe("no");
  });

  it("when an earlier message is edited", () => {
    keepCopyBeforeEdit([
      { message: { role: "user", content: "hi" }, contextItems: [] },
    ]);
    expect(fileSeenState(file)).toBe("no");
  });
});
