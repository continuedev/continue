import { describe, expect, it } from "vitest";

import type { LoopItemState, LoopState } from "../index.js";

import {
  appendProgress,
  formatProgressBlock,
  itemsToRecord,
  loopProgressPath,
  progressKey,
} from "./loopProgress";

const NOW = new Date("2026-12-03T10:00:00Z");

function item(extra: Partial<LoopItemState> = {}): LoopItemState {
  return { id: "1", status: "done", attempts: 1, ...extra };
}

describe("loopProgressPath", () => {
  it("names the file after the plan and the loop", () => {
    expect(
      loopProgressPath("C:\\p\\.continuous\\plans\\my plan.md", {
        startedAt: "2026-12-03T10:00:00.000Z",
      }),
    ).toBe(".continuous/plans/my-plan.20261203100000.progress.md");
  });
});

describe("itemsToRecord", () => {
  const loop = {
    items: [
      item({ id: "1" }),
      item({ id: "2", status: "running" }),
      item({ id: "3", status: "failed", attempts: 2 }),
    ],
  } as unknown as LoopState;

  it("lists ended items not yet written", () => {
    expect(itemsToRecord(loop, new Set()).map((i) => i.id)).toEqual(["1", "3"]);
  });

  it("skips written runs but sees a new attempt", () => {
    const written = new Set([progressKey(loop.items[0]), "3#1#failed"]);
    expect(itemsToRecord(loop, written).map((i) => i.id)).toEqual(["3"]);
  });
});

describe("formatProgressBlock", () => {
  it("keeps the last 20 lines of the check output and lists files", () => {
    const output = Array.from({ length: 30 }, (_, i) => `line ${i}`).join("\n");
    const block = formatProgressBlock({
      item: item({
        summary: "done it",
        check: {
          status: "passed",
          command: "npm test",
          exitCode: 0,
          output,
          at: "x",
        },
      }),
      title: "Add thing",
      changedFiles: ["a.ts", "b.ts"],
      next: "2",
      now: NOW,
    });
    expect(block).toContain("## 1 Add thing (2026-12-03T10:00:00.000Z)");
    expect(block).toContain("line 29");
    expect(block).toContain("line 10");
    expect(block).not.toContain("line 9\n");
    expect(block).toContain("- changed files: a.ts, b.ts");
    expect(block).toContain("- report: done it");
    expect(block).toContain("- next: 2");
  });

  it("keeps a link whose query string holds a session id", () => {
    const link = "https://h.internal/p?sid=q7RmZ2xK9pLw4TnB6vHc8JdF3sYg5aUe";
    const block = formatProgressBlock({
      item: item({ summary: `reproduced at ${link}` }),
      now: NOW,
    });
    expect(block).toContain(link);
  });

  it("scrubs secrets", () => {
    const secret = "ghp_" + "a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8";
    const block = formatProgressBlock({
      item: item({ summary: `used ${secret}` }),
      now: NOW,
    });
    expect(block).not.toContain(secret);
  });
});

describe("appendProgress", () => {
  it("drops the oldest whole blocks over the cap", () => {
    const b = (n: number) => `## ${n}\n${"x".repeat(40)}\n\n`;
    let text = "";
    for (let n = 1; n <= 5; n++) text = appendProgress(text, b(n), 150);
    expect(text.length).toBeLessThanOrEqual(150);
    expect(text.startsWith("## ")).toBe(true);
    expect(text).toContain("## 5");
    expect(text).not.toContain("## 1\n");
  });
});
