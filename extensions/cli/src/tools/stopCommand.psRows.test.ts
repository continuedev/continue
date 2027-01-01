import { describe, expect, it } from "vitest";

import { parsePsRows } from "./stopCommand.js";

describe("the process listing Stop walks", () => {
  it("reads pid, parent and state from one -o per column", () => {
    expect(
      parsePsRows("  101     1 Ss\n  202   101 R+\n  303   202 Z\n"),
    ).toEqual([
      { pid: 101, ppid: 1, dead: false },
      { pid: 202, ppid: 101, dead: false },
      { pid: 303, ppid: 202, dead: true },
    ]);
  });

  it("is no listing when the rows name no parent, as BSD ps printed for pid=,ppid=,stat=", () => {
    // A listing with pids alone finds no child: it must not pass for "nothing left"
    expect(parsePsRows("  101\n  202\n  303\n")).toBeUndefined();
  });

  it("is no listing when ps printed nothing", () => {
    expect(parsePsRows("\n")).toBeUndefined();
  });
});
