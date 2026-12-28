/**
 * How many test files the gui suite runs at once.
 *
 * Every file gets its own forked process and its own jsdom, and vitest gives a
 * fork 60 s to start, a limit that is not a setting. vitest's own default is
 * one worker per hardware thread less one, whatever else the machine is doing.
 * On a 32-thread machine that is 31 forks per run. Measured there, making one
 * file's jsdom took 1.1 s with 8 workers, 2.7 s with 31, 6.2 s with three runs
 * of 31 at once, and 29 s on average in the run that lost 31 files to "Failed
 * to start forks worker" while other checkouts ran this same suite. A test's
 * 5 s is stretched by the same factor.
 *
 * So a run takes the threads that are idle when it starts: never more than
 * vitest's default, and never fewer than a quarter of the machine, so that a
 * run started on a busy machine still finishes in reasonable time while ten of
 * them together stay near the three-runs-at-once figure, not the 29 s one.
 * This only helps against load that holds back the same way (other runs of
 * this suite); it cannot make room on a machine that something else keeps
 * busy. A small machine is left alone: with 8 threads or fewer (a CI runner
 * has 4) the default stands, so CI runs exactly as before.
 */
export interface WorkerBudget {
  workers: number;
  /** vitest's default for this machine */
  byDefault: number;
  /** A sentence for the person when fewer workers than the default are used */
  note?: string;
}

/** What a saturated machine gets: a quarter of its threads, and at least this many. */
export const FEWEST_WORKERS = 3;
/** Machines with this many threads or fewer keep vitest's default. */
export const SMALL_MACHINE_THREADS = 8;

export function workerBudget(threads: number, idle: number): WorkerBudget {
  const byDefault = Math.max(threads - 1, 1);
  if (threads <= SMALL_MACHINE_THREADS)
    return { workers: byDefault, byDefault };
  const workers = Math.min(
    byDefault,
    Math.max(FEWEST_WORKERS, Math.floor(threads / 4), Math.floor(idle)),
  );
  if (workers === byDefault) return { workers, byDefault };
  return {
    workers,
    byDefault,
    note: `gui tests: ${Math.max(0, Math.floor(idle))} of ${threads} threads are idle, so ${workers} test files run at a time, not ${byDefault}. Pass --maxWorkers=<n> to choose.`,
  };
}

export interface CpuSample {
  times: { user: number; nice: number; sys: number; idle: number; irq: number };
}

/** Threads' worth of idle time between two os.cpus() samples. */
export function idleThreads(before: CpuSample[], after: CpuSample[]): number {
  let idle = 0;
  for (let i = 0; i < Math.min(before.length, after.length); i++) {
    const a = before[i].times;
    const b = after[i].times;
    const total =
      b.user -
      a.user +
      (b.nice - a.nice) +
      (b.sys - a.sys) +
      (b.idle - a.idle) +
      (b.irq - a.irq);
    // No tick in the window: nothing ran on it, so count it as idle
    idle += total > 0 ? (b.idle - a.idle) / total : 1;
  }
  return idle;
}

/**
 * Whether the budget decides for this command line. Only a single run
 * (`vitest run`, `--run`) is budgeted: in watch mode vitest's default is half
 * the threads, which the budget would raise on an idle machine. A number given
 * with --maxWorkers or VITEST_MAX_WORKERS decides. With file parallelism off
 * vitest runs one file at a time whatever the budget says, so there is nothing
 * to decide and no note to print.
 */
export function budgetApplies(
  argv: string[],
  env: { VITEST_MAX_WORKERS?: string },
): boolean {
  return (
    argv.some((arg) => arg === "run" || arg === "--run") &&
    env.VITEST_MAX_WORKERS === undefined &&
    !argv.some((arg) => /^--(maxWorkers|max-workers)(=|$)/.test(arg)) &&
    !fileParallelismOff(argv)
  );
}

/**
 * `--no-file-parallelism` or `--no-fileParallelism`, or `--fileParallelism`
 * given as false. vitest reads `--file-parallelism=false` as the text "false",
 * which leaves file parallelism on, so that spelling is not one of them.
 */
export function fileParallelismOff(argv: string[]): boolean {
  return argv.some((arg, i) => {
    if (/^--no-(fileParallelism|file-parallelism)$/.test(arg)) return true;
    const given = /^--fileParallelism(?:=(.*))?$/.exec(arg);
    return !!given && (given[1] ?? argv[i + 1]) === "false";
  });
}
