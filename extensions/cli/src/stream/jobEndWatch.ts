import { endStateWords, idleLine } from "core/util/backgroundNotice.js";
import { GlobalContext } from "core/util/GlobalContext.js";

import { fireNotification } from "../hooks/fireHook.js";
import { notifyPerson } from "../notify/attention.js";
import type {
  BackgroundJob,
  BackgroundJobService,
} from "../services/BackgroundJobService.js";
import { logger } from "../util/logger.js";

import { endedCommandOfJob } from "./backgroundReports.js";

/**
 * What happens when a background job ends, besides the notice the agent gets
 * at its next request (backgroundReports.ts):
 *
 * - the person's bell or OS notice (GAP9), naming the program and how it
 *   ended, never its arguments or output;
 * - the `Notification` hook event, `notification_type` `background_command_ended`;
 * - when no turn is running: a line in the chat that says it ended and that the
 *   agent is told at the next message, or, with the setting on, a turn started
 *   so the agent can react.
 */

/** `ui.wakeOnBackgroundCommandEnd` in the shared settings: off unless the person turned it on. */
export function wakeOnJobEndEnabled(): boolean {
  try {
    return (
      new GlobalContext().get("sharedConfig")?.wakeOnBackgroundCommandEnd ===
      true
    );
  } catch {
    return false;
  }
}

let mainTurns = 0;
/** The main agent's turn started (true) or ended (false). Compactions and subagents do not count. */
export function noteMainTurn(running: boolean): void {
  mainTurns = Math.max(0, mainTurns + (running ? 1 : -1));
}
export function mainTurnRunning(): boolean {
  return mainTurns > 0;
}

const wakeHandlers = new Set<() => void>();
/** The terminal UI says how a turn is started on a report. Returns the way to stop. */
export function onWakeRequested(handler: () => void): () => void {
  wakeHandlers.add(handler);
  return () => wakeHandlers.delete(handler);
}

export interface JobEndDeps {
  sessionId?: () => string | undefined;
  wake: () => boolean;
  /** Adds a line to the chat that the agent does not receive. */
  addLine: (text: string) => void;
}

/** What one ended job does. Never throws. */
export function handleJobEnded(job: BackgroundJob, deps: JobEndDeps): void {
  try {
    const current = deps.sessionId?.();
    if (job.sessionId && current && job.sessionId !== current) return;
    const ended = endedCommandOfJob(job);
    const words = endStateWords(ended);
    notifyPerson({
      kind: "command-ended",
      name: ended.command,
      state: words,
    });
    const program = ended.command.trim().split(/\s+/)[0] ?? "";
    void fireNotification(
      `Background command ended: ${program.split(/[\\/]/).pop()} ${words}`,
      "background_command_ended",
      "Background command ended",
    ).catch((error) => logger.debug("Notification hook failed", { error }));
    if (job.seenByAgent || mainTurnRunning()) return;
    if (deps.wake() && wakeHandlers.size > 0) {
      for (const h of [...wakeHandlers]) h();
      return;
    }
    deps.addLine(
      `${idleLine([ended])}. The agent is told at your next message.`,
    );
  } catch (error) {
    logger.debug("A background job end was not handled", { error });
  }
}

/** Starts watching `service`; returns the way to stop. */
export function startJobEndWatch(
  service: BackgroundJobService,
  deps: JobEndDeps,
): () => void {
  return service.onEnded((job) => handleJobEnded(job, deps));
}
