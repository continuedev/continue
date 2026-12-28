import { describe, expect, it } from "vitest";
import {
  budgetApplies,
  CpuSample,
  idleThreads,
  workerBudget,
} from "./vitestWorkers";

const cpu = (busy: number, idle: number): CpuSample => ({
  times: { user: busy, nice: 0, sys: 0, idle, irq: 0 },
});

describe("how many gui test files run at once", () => {
  it("an idle large machine keeps vitest's default and says nothing", () => {
    expect(workerBudget(32, 32)).toEqual({ workers: 31, byDefault: 31 });
    expect(workerBudget(32, 31.4)).toEqual({ workers: 31, byDefault: 31 });
  });

  it("a busy large machine gets the idle threads, and the person is told the number and the flag", () => {
    const budget = workerBudget(32, 12.7);
    expect(budget.workers).toBe(12);
    expect(budget.note).toBe(
      "gui tests: 12 of 32 threads are idle, so 12 test files run at a time, not 31. Pass --maxWorkers=<n> to choose.",
    );
  });

  it("a saturated large machine still gets a quarter of its threads, and at least three", () => {
    expect(workerBudget(32, 0).workers).toBe(8);
    expect(workerBudget(32, 0).note).toContain(
      "0 of 32 threads are idle, so 8 test files run at a time, not 31.",
    );
    expect(workerBudget(32, 7.9).workers).toBe(8);
    expect(workerBudget(16, 0).workers).toBe(4);
    expect(workerBudget(10, 0).workers).toBe(3);
  });

  it("a CI-sized machine is never given fewer than the default, busy or not", () => {
    for (const threads of [1, 2, 4, 8]) {
      for (const idle of [0, 1, threads]) {
        expect(workerBudget(threads, idle)).toEqual({
          workers: Math.max(threads - 1, 1),
          byDefault: Math.max(threads - 1, 1),
        });
      }
    }
  });

  it("applies to a single run nobody chose a number for, not to watch mode", () => {
    const vitest = ["node", "vitest.mjs"];
    expect(budgetApplies([...vitest, "run"], {})).toBe(true);
    expect(budgetApplies([...vitest, "--run", "src/redux"], {})).toBe(true);
    // watch mode: vitest's own default is half the threads, less than the
    // budget of an idle machine would be
    expect(budgetApplies(vitest, {})).toBe(false);
    expect(budgetApplies([...vitest, "watch"], {})).toBe(false);
    for (const flag of ["--maxWorkers=4", "--maxWorkers", "--max-workers=4"]) {
      expect(budgetApplies([...vitest, "run", flag], {})).toBe(false);
    }
    expect(budgetApplies([...vitest, "run"], { VITEST_MAX_WORKERS: "4" })).toBe(
      false,
    );
  });

  it("stands aside when file parallelism is off, so no note claims several files at a time", () => {
    const run = ["node", "vitest.mjs", "run"];
    for (const flags of [
      ["--no-file-parallelism"],
      ["--no-fileParallelism"],
      ["--fileParallelism=false"],
      ["--fileParallelism", "false"],
    ]) {
      expect(budgetApplies([...run, ...flags], {})).toBe(false);
    }
    // Still on: the budget decides as before
    for (const flags of [
      ["--fileParallelism"],
      ["--fileParallelism=true"],
      ["--file-parallelism", "src/redux"],
    ]) {
      expect(budgetApplies([...run, ...flags], {})).toBe(true);
    }
  });

  it("still decides for --file-parallelism=false, which vitest reads as text and so leaves on", () => {
    const run = ["node", "vitest.mjs", "run"];
    for (const flags of [
      ["--file-parallelism=false"],
      ["--file-parallelism", "false"],
    ]) {
      expect(budgetApplies([...run, ...flags], {})).toBe(true);
    }
  });

  it("counts idle time across two samples, and a thread with no tick as idle", () => {
    const before = [cpu(100, 100), cpu(100, 100), cpu(5, 5), cpu(0, 0)];
    const after = [cpu(200, 100), cpu(150, 150), cpu(5, 105), cpu(0, 0)];
    // busy, half idle, idle, no tick
    expect(idleThreads(before, after)).toBe(0 + 0.5 + 1 + 1);
  });
});
