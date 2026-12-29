// File name: writeChecklist.vitest.ts
// © 2026 Schwarzemona All rights reserved.
import { describe, expect, it } from "vitest";
import type { ToolExtras } from "../..";
import { normalizeChecklist, writeChecklistImpl } from "./writeChecklist";

const extras = {} as unknown as ToolExtras;

describe("writeChecklistImpl", () => {
  it("returns the checklist markdown as a context item", async () => {
    const checklist = "- [ ] 調査\n- [x] 実装";
    const result = await writeChecklistImpl({ checklist }, extras);
    expect(result).toHaveLength(1);
    expect(result[0].name).toBe("Checklist");
    expect(result[0].content).toBe(checklist);
  });

  it("tolerates a missing checklist argument", async () => {
    const result = await writeChecklistImpl(undefined, extras);
    expect(result[0].content).toBe("");
  });

  it("normalizes a JSON array checklist to markdown lines", async () => {
    const json =
      '[{"content": "実装", "status": "done"}, {"content": "テスト", "status": "pending"}]';
    const result = await writeChecklistImpl({ checklist: json }, extras);
    expect(result[0].content).toBe("- [x] 実装\n- [ ] テスト");
  });
});

describe("normalizeChecklist", () => {
  it("passes markdown and non-checklist text through unchanged", () => {
    expect(normalizeChecklist("- [ ] 調査\n- [x] 実装")).toBe(
      "- [ ] 調査\n- [x] 実装",
    );
    expect(normalizeChecklist("")).toBe("");
  });

  it("passes malformed or non-checklist JSON arrays through unchanged", () => {
    expect(normalizeChecklist("[{bad")).toBe("[{bad");
    expect(normalizeChecklist("[1, 2]")).toBe("[1, 2]");
    expect(normalizeChecklist("[]")).toBe("[]");
    expect(normalizeChecklist('[{"title": "x"}]')).toBe('[{"title": "x"}]');
  });

  it("maps done-like statuses to checked and others to unchecked", () => {
    expect(
      normalizeChecklist(
        '[{"content": "a", "status": "DONE"}, {"content": "b", "status": "completed"}, {"content": "c"}, {"content": "d", "status": "in-progress"}]',
      ),
    ).toBe("- [x] a\n- [x] b\n- [ ] c\n- [ ] d");
  });
});
