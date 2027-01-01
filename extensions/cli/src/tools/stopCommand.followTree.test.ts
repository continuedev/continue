import { describe, expect, it } from "vitest";

import { followTree, parsePsRows, type ProcessRow } from "./stopCommand.js";

const row = (pid: number, ppid: number, start: string): ProcessRow => ({
  pid,
  ppid,
  dead: false,
  start,
});

describe("the processes Stop goes on following", () => {
  it("drops a pid that another process has now, with what that one started", () => {
    const tracked = new Map<number, string | undefined>([[10, undefined]]);
    followTree(tracked, [row(10, 1, "100"), row(11, 10, "101")]);
    expect([...tracked.keys()]).toEqual([10, 11]);

    // 11 ended and its id was handed out again between two listings
    followTree(tracked, [
      row(10, 1, "100"),
      row(11, 1, "900"),
      row(12, 11, "901"),
    ]);

    expect([...tracked.keys()]).toEqual([10]);
  });

  it("keeps a process whose parent has ended", () => {
    const tracked = new Map<number, string | undefined>([[10, undefined]]);
    followTree(tracked, [row(10, 1, "100"), row(11, 10, "101")]);
    followTree(tracked, [row(11, 1, "101")]);
    expect([...tracked.keys()]).toEqual([11]);
  });

  it("reads the start time ps prints after the state", () => {
    expect(parsePsRows("  101  1 Ss Thu Dec 25 10:00:00 2026\n")).toEqual([
      { pid: 101, ppid: 1, dead: false, start: "Thu Dec 25 10:00:00 2026" },
    ]);
  });
});
