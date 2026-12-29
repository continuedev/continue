// File name: terminalJobs.ts
// © 2026 Schwarzemona All rights reserved.
/**
 * core の run_terminal_command / get_terminal_output が使う terminal state を
 * CLI の jobs 表示・終了時クリーンアップへ橋渡しする。
 */
import {
  getAllBackgroundedProcessIds,
  getAllRunningProcessIds,
  getBackgroundProcess,
  getRunningProcessCommand,
  getRunningProcessOutput,
  getRunningProcessStartedAt,
  isBackgroundProcessRunning,
  killTerminalProcess,
} from "core/util/processTerminalStates.js";

export type CliTerminalJobStatus =
  "running" | "background" | "completed" | "failed";

export interface CliTerminalJob {
  id: string;
  command: string;
  output: string;
  status: CliTerminalJobStatus;
  startedAt: number;
  endedAt?: number;
  completionStatus?: string;
}

function statusFromCompletion(
  succeeded: boolean | undefined,
  fallback: CliTerminalJobStatus,
): CliTerminalJobStatus {
  if (succeeded === true) {
    return "completed";
  }
  if (succeeded === false) {
    return "failed";
  }
  return fallback;
}

export function getCliTerminalJobs(): CliTerminalJob[] {
  const jobs: CliTerminalJob[] = [];

  for (const id of getAllRunningProcessIds()) {
    jobs.push({
      id,
      command: getRunningProcessCommand(id) ?? "",
      output: getRunningProcessOutput(id),
      status: "running",
      startedAt: getRunningProcessStartedAt(id),
    });
  }

  for (const id of getAllBackgroundedProcessIds()) {
    const info = getBackgroundProcess(id);
    if (!info) {
      continue;
    }

    jobs.push({
      id,
      command: info.command ?? "",
      output: info.output,
      status: isBackgroundProcessRunning(id)
        ? "background"
        : statusFromCompletion(
            info.completion?.succeeded,
            info.completion ? "completed" : "background",
          ),
      startedAt: info.startedAt,
      endedAt: info.endedAt,
      completionStatus: info.completion?.status,
    });
  }

  return jobs.sort((a, b) => a.startedAt - b.startedAt);
}

export function getCliTerminalJob(id: string): CliTerminalJob | undefined {
  return getCliTerminalJobs().find((job) => job.id === id);
}

export function getCliTerminalJobCount(): number {
  return getCliTerminalJobs().filter(
    (job) => job.status === "running" || job.status === "background",
  ).length;
}

export async function cancelCliTerminalJob(id: string): Promise<void> {
  await killTerminalProcess(id);
}
