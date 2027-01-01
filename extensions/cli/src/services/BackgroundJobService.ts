import type { ChildProcess } from "child_process";

import { getCommandExecutor } from "core/util/commandExecutor.js";
import {
  COMMAND_STDIO,
  commandEnvironment,
  spawnAgentCommand,
} from "core/util/commandSpawn.js";
import { terminalEnvironment } from "core/util/terminalEnvironment.js";

import { shellChildEnv } from "../childEnv.js";
import { logger } from "../util/logger.js";

export type BackgroundJobStatus =
  "pending" | "running" | "completed" | "failed" | "cancelled";

export interface BackgroundJob {
  id: string;
  status: BackgroundJobStatus;
  command: string;
  output: string;
  exitCode: number | null;
  startTime: Date;
  endTime: Date | null;
  error?: string;
  /** The signal that ended it, when one did (its exit code is then null). */
  signal?: string;
  /** Which run of this id (1 when not given), for the end report's key. */
  generation?: number;
  /** The session that started it, so a session lists and is told of its own only. */
  sessionId?: string;
  /** The shell could not start: `error` says why. */
  startFailed?: boolean;
  /** The agent was told how it ended (CheckBackgroundJob read it): no end notice. */
  seenByAgent?: boolean;
}

const MAX_CONCURRENT_JOBS = 5;
const MAX_OUTPUT_LINES = 1000;

/**
 * Service for managing background job execution and lifecycle
 * Handles spawning, tracking, and cleanup of background processes
 */
export class BackgroundJobService {
  private jobs: Map<string, BackgroundJob> = new Map();
  private processes: Map<string, ChildProcess> = new Map();
  private jobCounter = 0;
  /** Callers waiting for a job to end; every way a job ends answers them. */
  private endWaiters: Map<string, Array<() => void>> = new Map();
  private endedListeners = new Set<(job: BackgroundJob) => void>();
  /** The id of the session a new job belongs to; set where the services are built. */
  sessionId: () => string | undefined = () => undefined;

  /** Called once for each job when it ends, however it ends. Returns the way to stop. */
  onEnded(listener: (job: BackgroundJob) => void): () => void {
    this.endedListeners.add(listener);
    return () => this.endedListeners.delete(listener);
  }

  /**
   * What the agent and the person are told when the limit refuses another job:
   * which jobs are running, and what can change that.
   */
  limitMessage(): string {
    const running = this.getRunningJobs().map((job) => {
      const command =
        job.command.length > 60
          ? `${job.command.slice(0, 60)}...`
          : job.command;
      return `${job.id} (${command})`;
    });
    return `Cannot create background job: limit of ${MAX_CONCURRENT_JOBS} running jobs reached. Running: ${running.join(", ")}. Wait for one to end (CheckBackgroundJob with wait_seconds), or ask the person to stop one with /jobs.`;
  }

  createJob(command: string): BackgroundJob | null {
    const runningCount = this.getRunningJobCount();
    if (runningCount >= MAX_CONCURRENT_JOBS) {
      logger.warn(
        `Cannot create background job: limit of ${MAX_CONCURRENT_JOBS} reached`,
      );
      return null;
    }

    const id = `bg-${++this.jobCounter}-${Date.now()}`;
    const job: BackgroundJob = {
      id,
      status: "pending",
      command,
      output: "",
      exitCode: null,
      startTime: new Date(),
      endTime: null,
      sessionId: this.sessionId(),
    };

    this.jobs.set(id, job);
    return job;
  }

  /**
   * Starts the job's command through the command executor, the same place a
   * Bash call runs. Null when the job is not there or its shell could not
   * start (the job is then failed with the reason).
   */
  async startJob(jobId: string): Promise<ChildProcess | null> {
    const job = this.jobs.get(jobId);
    if (!job) {
      logger.error(`Cannot start job ${jobId}: job not found`);
      return null;
    }

    job.status = "running";

    let child: ChildProcess;
    try {
      child = await spawnAgentCommand(getCommandExecutor(), job.command, {
        // Output is piped; standard input is not left open (a prompt must fail)
        stdio: COMMAND_STDIO,
        env: commandEnvironment(terminalEnvironment(shellChildEnv())),
      });
    } catch (error) {
      this.failJob(
        jobId,
        error instanceof Error ? error.message : String(error),
        true,
      );
      return null;
    }
    this.processes.set(jobId, child);

    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");

    child.stdout?.on("data", (data: string) => {
      this.appendOutput(jobId, data);
    });

    child.stderr?.on("data", (data: string) => {
      this.appendOutput(jobId, data);
    });

    child.on("close", (code: number | null, signal: string | null) => {
      this.completeJob(jobId, code, signal);
    });

    child.on("error", (error: Error) => {
      this.failJob(jobId, error.message);
    });

    return child;
  }

  createJobWithProcess(
    command: string,
    child: ChildProcess,
    existingOutput: string = "",
  ): BackgroundJob | null {
    const runningCount = this.getRunningJobCount();
    if (runningCount >= MAX_CONCURRENT_JOBS) {
      logger.warn(
        `Cannot create background job: limit of ${MAX_CONCURRENT_JOBS} reached`,
      );
      return null;
    }

    const id = `bg-${++this.jobCounter}-${Date.now()}`;
    const job: BackgroundJob = {
      id,
      status: "running",
      command,
      output: existingOutput,
      exitCode: null,
      startTime: new Date(),
      endTime: null,
      sessionId: this.sessionId(),
    };

    this.jobs.set(id, job);
    this.processes.set(id, child);

    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");

    child.stdout?.on("data", (data: string) => {
      this.appendOutput(id, data);
    });

    child.stderr?.on("data", (data: string) => {
      this.appendOutput(id, data);
    });

    child.on("close", (code: number | null, signal: string | null) => {
      this.completeJob(id, code, signal);
    });

    child.on("error", (error: Error) => {
      this.failJob(id, error.message);
    });

    return job;
  }

  // todo: improve write efficiency with ring buffer or similar
  appendOutput(jobId: string, data: string): void {
    const job = this.jobs.get(jobId);
    if (job) {
      job.output += data;
      const lines = job.output.split("\n");
      if (lines.length > MAX_OUTPUT_LINES) {
        job.output = lines.slice(-MAX_OUTPUT_LINES).join("\n");
      }
    }
  }

  completeJob(
    jobId: string,
    exitCode: number | null,
    signal?: string | null,
  ): void {
    const job = this.jobs.get(jobId);
    if (job) {
      // Cancelled, or ended already: the end was announced once
      if (job.status === "cancelled" || job.endTime) {
        return;
      }
      // A signal is not a success: no exit code, and the job failed
      job.status = exitCode === 0 ? "completed" : "failed";
      job.exitCode = exitCode;
      if (signal) job.signal = signal;
      job.endTime = new Date();
      this.processes.delete(jobId);
      this.notifyEnded(jobId);
    }
  }

  failJob(jobId: string, error: string, startFailed = false): void {
    const job = this.jobs.get(jobId);
    if (job) {
      if (job.endTime) return;
      job.status = "failed";
      job.error = error;
      if (startFailed) job.startFailed = true;
      job.endTime = new Date();
      this.processes.delete(jobId);
      this.notifyEnded(jobId);
    }
  }

  cancelJob(jobId: string): boolean {
    const job = this.jobs.get(jobId);
    const process = this.processes.get(jobId);

    if (!job) return false;
    if (job.endTime) return true;

    if (process) {
      process.kill();
      this.processes.delete(jobId);
    }

    job.status = "cancelled";
    job.endTime = new Date();
    this.notifyEnded(jobId);
    return true;
  }

  /**
   * Waits for a job to end, for at most `ms`. Resolves true when it has ended
   * (at once when it already had) and false when the time ran out or the job
   * does not exist. It waits on the end itself, so it does not poll.
   */
  waitForJob(jobId: string, ms: number): Promise<boolean> {
    const job = this.jobs.get(jobId);
    if (!job) return Promise.resolve(false);
    if (job.status !== "running" && job.status !== "pending") {
      return Promise.resolve(true);
    }
    if (!(ms > 0)) return Promise.resolve(false);
    return new Promise<boolean>((resolve) => {
      const pending: { timer?: NodeJS.Timeout } = {};
      const wake = () => {
        if (pending.timer) clearTimeout(pending.timer);
        resolve(true);
      };
      this.endWaiters.set(jobId, [...(this.endWaiters.get(jobId) ?? []), wake]);
      pending.timer = setTimeout(() => {
        const rest = (this.endWaiters.get(jobId) ?? []).filter(
          (w) => w !== wake,
        );
        if (rest.length) this.endWaiters.set(jobId, rest);
        else this.endWaiters.delete(jobId);
        resolve(false);
      }, ms);
    });
  }

  private notifyEnded(jobId: string, announce = true): void {
    const ended = announce ? this.jobs.get(jobId) : undefined;
    if (ended) {
      for (const listener of [...this.endedListeners]) {
        try {
          listener(ended);
        } catch (error) {
          logger.warn("A background job end listener failed", { error });
        }
      }
    }
    const waiting = this.endWaiters.get(jobId);
    if (!waiting) return;
    this.endWaiters.delete(jobId);
    for (const wake of waiting) wake();
  }

  getJob(jobId: string): BackgroundJob | undefined {
    return this.jobs.get(jobId);
  }

  getRunningJobs(): BackgroundJob[] {
    return Array.from(this.jobs.values()).filter(
      (job) => job.status === "running" || job.status === "pending",
    );
  }

  getAllJobs(): BackgroundJob[] {
    return Array.from(this.jobs.values());
  }

  getRunningJobCount(): number {
    return this.getRunningJobs().length;
  }

  /**
   * Ends every job because cn is exiting. No end listener runs: nobody stopped
   * them by choice, and there is no one left to ring, notify or wake.
   */
  killAllJobs(): void {
    for (const [jobId, process] of this.processes) {
      process.kill();
      const job = this.jobs.get(jobId);
      if (job) {
        job.status = "cancelled";
        job.endTime = new Date();
        this.notifyEnded(jobId, false);
      }
    }
    this.processes.clear();
  }
}

export const backgroundJobService = new BackgroundJobService();
