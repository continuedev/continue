import { spawn, type ChildProcess } from "child_process";
import fs from "fs";
import os from "os";
import path from "path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { stopCommandTree, stoppedResult } from "./stopCommand.js";
import {
  addDescendants,
  LIST_COMMAND,
  orphansSince,
  type TrackedSet,
} from "./windowsProcessTree.js";

/** Stop on Windows when `taskkill` does not do its part. */

const fake = vi.hoisted(() => ({
  /** Milliseconds after which taskkill fails; undefined runs the real one */
  taskkillFailsAfter: undefined as number | undefined,
  listingFails: false,
}));

vi.mock("child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("child_process")>();
  const failing = (after: number) =>
    actual.spawn(process.execPath, [
      "-e",
      `setTimeout(() => process.exit(1), ${after})`,
    ]);
  const spawn = ((command: string, args: string[], options: any) => {
    if (command === "taskkill" && fake.taskkillFailsAfter !== undefined) {
      return failing(fake.taskkillFailsAfter);
    }
    if (fake.listingFails && args?.includes(LIST_COMMAND)) {
      return failing(0);
    }
    return actual.spawn(command, args, options);
  }) as typeof actual.spawn;
  return { ...actual, spawn, default: { ...actual, spawn } };
});

const pids: number[] = [];
let dir: string | undefined;

afterEach(() => {
  fake.taskkillFailsAfter = undefined;
  fake.listingFails = false;
  for (const pid of pids.splice(0)) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // gone, which is what the test wanted
    }
  }
  if (dir) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10 });
  dir = undefined;
});

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const start = (script: string): ChildProcess => {
  const child = spawn(process.execPath, ["-e", script], {
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout!.resume();
  child.stderr!.resume();
  pids.push(child.pid!);
  return child;
};

/**
 * A process with a child of its own that holds none of its pipes. With
 * `lifetime` the process ends by itself after that long and the child stays.
 */
const startTree = async (lifetime = 120000) => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "cn-winstop-"));
  const file = path.join(dir, "child.pid");
  const child = start(
    `const c = require("child_process").spawn(process.execPath, ["-e", "setTimeout(() => {}, 120000)"], { stdio: "ignore" });
require("fs").writeFileSync(${JSON.stringify(file)}, String(c.pid));
setTimeout(() => {}, ${lifetime});`,
  );
  const since = Date.now();
  while (!fs.existsSync(file) || !fs.readFileSync(file, "utf8")) {
    if (Date.now() - since > 30000) throw new Error("the tree did not start");
    await new Promise((r) => setTimeout(r, 50));
  }
  const grandchild = Number(fs.readFileSync(file, "utf8"));
  pids.push(grandchild);
  return { child, grandchild };
};

describe.skipIf(process.platform !== "win32")("Stop on Windows", () => {
  it("confirms a command that ended by itself while taskkill was failing", async () => {
    fake.taskkillFailsAfter = 1500;
    const startedAfter = Date.now();
    const child = start("setTimeout(() => {}, 300)");

    // Confirmed by a listing that finds nothing left, not by a time limit
    const outcome = await stopCommandTree(child, "local", startedAfter);

    expect(outcome).toEqual({ confirmed: true, survivors: [] });
  }, 60000);

  it("ends what the command started when taskkill fails", async () => {
    const { child, grandchild } = await startTree();
    fake.taskkillFailsAfter = 0;

    const outcome = await stopCommandTree(child);

    expect(alive(grandchild)).toBe(false);
    expect(outcome.confirmed).toBe(true);
  }, 60000);

  it("ends what a command left behind when it ended by itself and taskkill failed", async () => {
    const startedAfter = Date.now();
    const { child, grandchild } = await startTree(1500);
    fake.taskkillFailsAfter = 2500;

    const outcome = await stopCommandTree(child, "local", startedAfter);

    expect(alive(grandchild)).toBe(false);
    expect(outcome).toEqual({ confirmed: true, survivors: [] });
  }, 60000);

  it("says where to look when the processes cannot be listed either", async () => {
    const { child } = await startTree();
    fake.taskkillFailsAfter = 0;
    fake.listingFails = true;

    const outcome = await stopCommandTree(child);

    expect(outcome.confirmed).toBe(false);
    expect(
      stoppedResult("", outcome, { kind: "local", executable: "powershell" }),
    ).toContain(`ParentProcessId=${child.pid}`);
  }, 60000);
});

describe("the Windows tree walk", () => {
  const root = { pid: 10, startedAfter: 5000, stopAt: 9000, endedBy: 9200 };
  type Row = [pid: number, ppid: number, created: number];
  const toRows = (rows: Row[]) =>
    rows.map(([pid, ppid, created]) => ({ pid, ppid, created }));
  const walk = (rows: Row[], tracked: TrackedSet = new Map(), now = 9300) => {
    const unsure = addDescendants(tracked, toRows(rows), root, now);
    const found = [...tracked.values()].map((t) => `${t.pid}@${t.created}`);
    return { found: found.sort(), unsure };
  };

  it("follows the shell's children and theirs", () => {
    expect(
      walk([
        [10, 1, 5500],
        [12, 10, 6000],
        [13, 12, 7000],
        [14, 99, 7000],
      ]).found,
    ).toEqual(["10@5500", "12@6000", "13@7000"]);
  });

  it("does not take what an earlier holder of the shell's id started", () => {
    // The shell is gone from the list; 11 has named id 10 as parent for days
    expect(
      walk([
        [11, 10, 100],
        [12, 10, 6000],
      ]).found,
    ).toEqual(["12@6000"]);
  });

  it("does not take a later holder of the shell's id, or what that one starts", () => {
    expect(
      walk([
        [10, 1, 9100],
        [11, 10, 9150],
        [12, 10, 6000],
      ]).found,
    ).toEqual(["12@6000"]);
  });

  it("does not take what was started after the shell was gone", () => {
    // A later holder of the id came and went between two listings
    expect(walk([[20, 10, 9800]]).found).toEqual([]);
  });

  it("does not take what a later holder of a child's id starts", () => {
    const tracked: TrackedSet = new Map([
      ["12:6000", { pid: 12, created: 6000 }],
    ]);
    expect(
      walk(
        [
          [12, 1, 9700],
          [13, 12, 9800],
          [14, 12, 6500],
        ],
        tracked,
      ).found,
    ).toEqual(["12@6000", "14@6500"]);
  });

  it("takes a child that was given an id the tree had used before", () => {
    const tracked: TrackedSet = new Map([
      ["12:6000", { pid: 12, created: 6000 }],
      ["13:6000", { pid: 13, created: 6000 }],
    ]);
    expect(
      walk(
        [
          [13, 10, 6000],
          [12, 13, 9250],
        ],
        tracked,
      ).found,
    ).toEqual(["12@6000", "12@9250", "13@6000"]);
  });

  it("names, and does not take, a child whose start time Windows will not give", () => {
    expect(
      walk([
        [10, 1, 5500],
        [12, 10, 0],
      ]),
    ).toEqual({ found: ["10@5500"], unsure: [12] });
  });

  it("finds what lost its parent since the command started", () => {
    const tracked: TrackedSet = new Map();
    const rows = toRows([
      [10, 1, 5500],
      [12, 10, 6000],
      [30, 77, 7000],
      [31, 77, 100],
      [40, 41, 7000],
      [41, 1, 8000],
      [50, 1, 7000],
      [1, 0, 50],
    ]);
    addDescendants(tracked, rows, root, 9300);
    // 30: parent gone. 40: its parent id has a younger holder. 31: too old
    expect(orphansSince(rows, tracked, root)).toEqual([30, 40]);
  });
});
