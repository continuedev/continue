import { afterEach, describe, expect, it } from "vitest";
import {
  getWorkspaceDirectories,
  pickWorkspaceSessionId,
} from "./workspaceHistory";

describe("getWorkspaceDirectories", () => {
  afterEach(() => {
    delete (window as any).workspacePaths;
  });

  it("returns an empty list when the IDE provided no folders", () => {
    expect(getWorkspaceDirectories()).toEqual([]);
  });

  it("returns every non-empty workspace folder", () => {
    (window as any).workspacePaths = ["file:///a", "", "file:///b"];
    expect(getWorkspaceDirectories()).toEqual(["file:///a", "file:///b"]);
  });
});

describe("pickWorkspaceSessionId", () => {
  const sessions = [{ sessionId: "newest" }, { sessionId: "older" }];

  it("keeps the preferred session when it belongs to the workspace", () => {
    expect(pickWorkspaceSessionId(sessions, "older")).toBe("older");
  });

  it("falls back to the newest workspace session", () => {
    expect(pickWorkspaceSessionId(sessions, "other-workspace")).toBe("newest");
    expect(pickWorkspaceSessionId(sessions, undefined)).toBe("newest");
  });

  it("returns undefined when the workspace has no sessions", () => {
    expect(pickWorkspaceSessionId([], "anything")).toBeUndefined();
  });

  it("never returns the excluded session", () => {
    expect(pickWorkspaceSessionId(sessions, "newest", "newest")).toBe("older");
    expect(
      pickWorkspaceSessionId([{ sessionId: "only" }], "only", "only"),
    ).toBeUndefined();
  });
});
