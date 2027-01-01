import { clock, stateChip } from "core/util/backgroundNotice.js";

import type { BackgroundJob } from "../services/BackgroundJobService.js";
import { endKindOfJob, lastLineOfJob } from "../stream/backgroundReports.js";

/**
 * One job as /jobs shows it: the same facts and words as the editor's list of
 * running commands (core/util/backgroundNotice.ts): id, command, state,
 * running time and the last line of output.
 */
export interface JobRow {
  id: string;
  command: string;
  running: boolean;
  /** `Running`, `Finished`, `Failed (exit 1)`, `Stopped`... */
  state: string;
  /** `1:05`, from the start to now (or to the end). */
  time: string;
  lastLine: string;
}

export function jobRow(job: BackgroundJob, now: number): JobRow {
  const running = job.status === "running" || job.status === "pending";
  const end = job.endTime?.getTime() ?? now;
  return {
    id: job.id,
    command: job.command.replace(/\s+/g, " ").trim(),
    running,
    state: running
      ? stateChip("running")
      : stateChip(endKindOfJob(job), job.exitCode),
    time: clock(end - job.startTime.getTime()),
    lastLine: lastLineOfJob(job),
  };
}

/** Running jobs first (oldest first), then the ended ones, newest first. */
export function orderJobs(jobs: readonly BackgroundJob[]): BackgroundJob[] {
  const isRunning = (j: BackgroundJob) =>
    j.status === "running" || j.status === "pending";
  const running = jobs
    .filter(isRunning)
    .sort((a, b) => a.startTime.getTime() - b.startTime.getTime());
  const done = jobs
    .filter((j) => !isRunning(j))
    .sort((a, b) => (b.endTime?.getTime() ?? 0) - (a.endTime?.getTime() ?? 0));
  return [...running, ...done];
}

export function jobRows(jobs: readonly BackgroundJob[], now: number): JobRow[] {
  return orderJobs(jobs).map((j) => jobRow(j, now));
}
