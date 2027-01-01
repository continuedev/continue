import { ChildProcess } from "child_process";

import { findCommand, listCommands } from "./commandOutputStore";
import { commandVisibleTo } from "./web/contentStoreIds";
import {
  isStartedProcess,
  killProcessTree,
  killProcessTreeNow,
} from "./killProcessTree";

// Track which processes have been backgrounded, with the child so Stop can
// still kill a command after its tool call has returned
interface BackgroundedProcessInfo {
  process: ChildProcess;
}

const processTerminalBackgroundStates = new Map<
  string,
  BackgroundedProcessInfo
>();

// Track which foreground processes are currently running
interface RunningProcessInfo {
  process: ChildProcess;
  onPartialOutput?: (params: {
    toolCallId: string;
    contextItems: any[];
  }) => void;
  currentOutput: string;
  /** Resolves the waiting runTerminalCommand call when the person backgrounds it. */
  onBackgrounded?: () => void;
}

const processTerminalForegroundStates = new Map<string, RunningProcessInfo>();

/**
 * Moves a running foreground command onto the backgrounded map and resolves
 * the waiting tool call. A call that has already finished is a no-op.
 */
/**
 * A command started with waitForCompletion false never sits on the
 * foreground map. Put it on the backgrounded map so Stop and
 * process/isBackgrounded can see it.
 */
export function markProcessStartedInBackground(
  toolCallId: string,
  process: ChildProcess,
): void {
  if (!processStillAlive(process)) {
    return;
  }
  processTerminalBackgroundStates.set(toolCallId, { process });
}

export function markProcessAsBackgrounded(toolCallId: string): void {
  if (processTerminalBackgroundStates.has(toolCallId)) {
    return;
  }
  const running = processTerminalForegroundStates.get(toolCallId);
  if (!running) {
    return;
  }
  if (!processStillAlive(running.process)) {
    return;
  }
  processTerminalForegroundStates.delete(toolCallId);
  processTerminalBackgroundStates.set(toolCallId, {
    process: running.process,
  });
  running.onBackgrounded?.();
}

/** True while the child has neither an exit code nor a terminating signal. */
function processStillAlive(child: ChildProcess): boolean {
  return child.exitCode === null && child.signalCode === null;
}

export function isProcessBackgrounded(toolCallId: string): boolean {
  const info = processTerminalBackgroundStates.get(toolCallId);
  if (!info) return false;
  if (!processStillAlive(info.process)) {
    // The child has already exited; Stop should not stay up waiting for
    // the close handler to clear the map
    processTerminalBackgroundStates.delete(toolCallId);
    return false;
  }
  return true;
}

export function removeBackgroundedProcess(toolCallId: string): void {
  processTerminalBackgroundStates.delete(toolCallId);
}

// Foreground process functions (new)
export function markProcessAsRunning(
  toolCallId: string,
  process: ChildProcess,
  onPartialOutput?: (params: {
    toolCallId: string;
    contextItems: any[];
  }) => void,
  currentOutput: string = "",
  onBackgrounded?: () => void,
): void {
  processTerminalForegroundStates.set(toolCallId, {
    process,
    onPartialOutput,
    currentOutput,
    onBackgrounded,
  });
}

export function isProcessRunning(toolCallId: string): boolean {
  return processTerminalForegroundStates.has(toolCallId);
}

export function getRunningProcess(
  toolCallId: string,
): ChildProcess | undefined {
  const info = processTerminalForegroundStates.get(toolCallId);
  return info?.process;
}

export function updateProcessOutput(toolCallId: string, output: string): void {
  const info = processTerminalForegroundStates.get(toolCallId);
  if (info) {
    info.currentOutput = output;
  }
}

export function removeRunningProcess(toolCallId: string): void {
  processTerminalForegroundStates.delete(toolCallId);
}

function endProcess(child: ChildProcess, signal: NodeJS.Signals): void {
  // The whole tree: on Windows `kill` ends only the shell, and what it
  // started keeps running and printing
  if (isStartedProcess(child)) killProcessTree(child, signal);
  else child.kill(signal);
}

export async function killTerminalProcess(toolCallId: string): Promise<void> {
  const processInfo = processTerminalForegroundStates.get(toolCallId);
  const backgrounded = processTerminalBackgroundStates.get(toolCallId);
  const child =
    processInfo?.process ??
    backgrounded?.process ??
    findCommand(toolCallId)?.process;
  if (!child) {
    return;
  }
  // `killed` is true after kill() is called, even when the process is still
  // running. Stop has to look at whether it has actually ended.
  if (processStillAlive(child)) {
    endProcess(child, "SIGTERM");

    // Force kill after 5 seconds if still running. Clear the timer when
    // the child ends so a later process cannot be signalled by mistake.
    const forceKill = setTimeout(() => {
      if (processStillAlive(child)) {
        endProcess(child, "SIGKILL");
      }
    }, 5000);
    if (typeof child.once === "function") {
      child.once("exit", () => {
        clearTimeout(forceKill);
      });
    }
  }

  processTerminalForegroundStates.delete(toolCallId);
  processTerminalBackgroundStates.delete(toolCallId);
}

// Function to cancel multiple terminal commands at once
export async function killMultipleTerminalProcesses(
  toolCallIds: string[],
): Promise<void> {
  const cancelPromises = toolCallIds.map((toolCallId) =>
    killTerminalProcess(toolCallId),
  );
  await Promise.all(cancelPromises);
}

// Function to cancel ALL currently running terminal commands
export async function killAllRunningTerminalProcesses(): Promise<string[]> {
  const runningIds = getAllRunningProcessIds();
  if (runningIds.length > 0) {
    await killMultipleTerminalProcesses(runningIds);
  }
  return runningIds; // Return the IDs that were cancelled
}

/**
 * Ends every command still running for `sessionId` or a subagent run of it.
 * A waitForCompletion false command is no longer on a calling tool, and a
 * subagent registers under the run's store id, so Stop and the end of a run
 * both need this rather than the parent history's tool call ids.
 */
export async function killSessionCommands(
  sessionId: string,
): Promise<string[]> {
  const ids = listCommands()
    .filter(
      (record) =>
        record.endedAt === undefined &&
        commandVisibleTo(sessionId, record.sessionId),
    )
    .map((record) => record.toolCallId);
  if (ids.length > 0) {
    await killMultipleTerminalProcesses(ids);
  }
  return ids;
}

// Utility functions
export function getAllRunningProcessIds(): string[] {
  return Array.from(processTerminalForegroundStates.keys());
}

export function getAllBackgroundedProcessIds(): string[] {
  return Array.from(processTerminalBackgroundStates.keys());
}

// Utility function for testing - clears all background process states
export function clearAllBackgroundProcesses(): void {
  processTerminalBackgroundStates.clear();
}

/**
 * Every command the agent started that is still running, foreground or
 * background. Ended when the host exits (the window closes, the extension
 * deactivates), so nothing it started outlives it.
 */
export function killEveryCommandNow(): void {
  const seen = new Set<ChildProcess>();
  for (const { process } of processTerminalForegroundStates.values()) {
    seen.add(process);
  }
  for (const { process } of processTerminalBackgroundStates.values()) {
    seen.add(process);
  }
  for (const record of listCommands()) {
    if (record.process) seen.add(record.process);
  }
  for (const child of seen) {
    if (child.exitCode === null && child.signalCode === null) {
      if (isStartedProcess(child)) killProcessTreeNow(child);
    }
  }
}

let exitHookInstalled = false;

/** Installs killEveryCommandNow on the host's exit, once. */
export function killCommandsOnExit(): void {
  if (exitHookInstalled) return;
  exitHookInstalled = true;
  process.once("exit", killEveryCommandNow);
}
