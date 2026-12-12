import { afterEach, describe, expect, it } from "vitest";
import {
  filterTabsToWorkspace,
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

describe("filterTabsToWorkspace", () => {
  const tab = (id: string, sessionId?: string, isActive = false) => ({
    id,
    title: id,
    isActive,
    sessionId,
  });

  it("drops tabs whose session belongs to another workspace", () => {
    const tabs = [tab("a", "s1"), tab("b", "other", true), tab("c")];
    const result = filterTabsToWorkspace(tabs, new Set(["s1"]));
    expect(result.map((t) => t.id)).toEqual(["a", "c"]);
  });

  it("keeps the active tab when it belongs here", () => {
    const tabs = [tab("a", "s1", true), tab("b", "other")];
    const result = filterTabsToWorkspace(tabs, new Set(["s1"]));
    expect(result).toEqual([tab("a", "s1", true)]);
  });

  it("makes the last remaining tab active if the active one was dropped", () => {
    const tabs = [tab("a", "s1"), tab("b", "s2"), tab("c", "other", true)];
    const result = filterTabsToWorkspace(tabs, new Set(["s1", "s2"]));
    expect(result.map((t) => [t.id, t.isActive])).toEqual([
      ["a", false],
      ["b", true],
    ]);
  });

  it("returns an empty list when nothing belongs here", () => {
    expect(filterTabsToWorkspace([tab("a", "x", true)], new Set())).toEqual(
      [],
    );
  });
});
