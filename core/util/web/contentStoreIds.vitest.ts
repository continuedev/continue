import { describe, expect, it } from "vitest";

import {
  commandVisibleTo,
  isSubagentStoreOf,
  subagentStoreId,
} from "./contentStoreIds";

describe("commandVisibleTo", () => {
  const child = subagentStoreId("s1", "run-1");

  it("lets a session see its own commands and a parent see a subagent's", () => {
    expect(commandVisibleTo("s1", "s1")).toBe(true);
    expect(commandVisibleTo(child, child)).toBe(true);
    expect(commandVisibleTo("s1", child)).toBe(true);
    expect(isSubagentStoreOf(child, "s1")).toBe(true);
  });

  it("hides another session, a sibling run, and the parent from the child", () => {
    expect(commandVisibleTo("s2", child)).toBe(false);
    expect(commandVisibleTo(subagentStoreId("s1", "run-2"), child)).toBe(false);
    expect(commandVisibleTo(child, "s1")).toBe(false);
    expect(commandVisibleTo("s1", "s2")).toBe(false);
  });

  it("treats a missing session id as matching only another missing one", () => {
    expect(commandVisibleTo(undefined, undefined)).toBe(true);
    expect(commandVisibleTo("s1", undefined)).toBe(false);
    expect(commandVisibleTo(undefined, "s1")).toBe(false);
  });
});
