// File name: writeChecklist.vitest.ts
// © 2026 Schwarzemona All rights reserved.
import { describe, expect, it } from "vitest";
import type { ToolExtras } from "../..";
import { writeChecklistImpl } from "./writeChecklist";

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
});
