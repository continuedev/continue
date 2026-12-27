// Modified in the "Continue非公式日本語版" fork (© Schwarzemona) - see FORK_CHANGES.md
import type { ChildProcess } from "child_process";
import { spawn } from "node:child_process";

// Track which processes have been backgrounded
const processTerminalBackgroundStates = new Map<string, boolean>();

// Track which foreground processes are currently running
interface RunningProcessInfo {
  process: ChildProcess;
  onPartialOutput?: (params: {
    toolCallId: string;
    contextItems: unknown[];
  }) => void;
  currentOutput: string;
}

const processTerminalForegroundStates = new Map<string, RunningProcessInfo>();

// Background process functions (existing)
export function markProcessAsBackgrounded(toolCallId: string): void {
  processTerminalBackgroundStates.set(toolCallId, true);
}

export function isProcessBackgrounded(toolCallId: string): boolean {
  return processTerminalBackgroundStates.has(toolCallId);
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
    contextItems: unknown[];
  }) => void,
  currentOutput = "",
): void {
  processTerminalForegroundStates.set(toolCallId, {
    process,
    onPartialOutput,
    currentOutput,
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

// Windowsではシェル個体だけkillしても_pwsh_が起動した孫プロセスが残る。
// taskkill /T でプロセスツリー全体を停止するためのコマンドを返す。
export function getTreeKillCommand(
  pid: number,
  platform: NodeJS.Platform = process.platform,
): { command: string; args: string[] } | null {
  if (platform !== "win32") {
    return null;
  }
  return { command: "taskkill", args: ["/PID", String(pid), "/T", "/F"] };
}

// killをリクエストしたプロセスを記録する。
// Windowsではtaskkillが先に親を止めるため childProc.killed が立たず、終了コードが返る。
const stopRequestedProcesses = new WeakSet<ChildProcess>();

export function isStopRequested(childProc: ChildProcess): boolean {
  return stopRequestedProcesses.has(childProc);
}

export function killProcessTree(
  childProc: ChildProcess,
  signal: NodeJS.Signals,
): void {
  stopRequestedProcesses.add(childProc);

  // taskkill /T は生存中の親からプロセスツリーを列挙して全体を停止する
  const treeKill = childProc.pid ? getTreeKillCommand(childProc.pid) : null;
  if (treeKill) {
    const killer = spawn(treeKill.command, treeKill.args, { stdio: "ignore" });
    // taskkill自体の失敗(既に終ったPID等)で停止処理を壊さない
    killer.once("error", () => {
      // no-op: 上記のとおり taskkill の失敗は無視する
    });
    // 親を taskkill より先に kill すると親が死んで孫を列挙できず遗跡する。
    // taskkill 完了後も親が生きている場合のみ直接 kill にフォールバックする。
    killer.once("close", () => {
      if (!childProc.killed) {
        childProc.kill(signal);
      }
    });
  } else {
    // POSIXではkillのみ
    childProc.kill(signal);
  }
}

export function killTerminalProcess(toolCallId: string): Promise<void> {
  const processInfo = processTerminalForegroundStates.get(toolCallId);
  if (processInfo && !processInfo.process.killed) {
    const { process } = processInfo;

    killProcessTree(process, "SIGTERM");

    // Force kill after 5 seconds if still running
    setTimeout(() => {
      if (!process.killed) {
        killProcessTree(process, "SIGKILL");
      }
    }, 5000);

    processTerminalForegroundStates.delete(toolCallId);
  }
  return Promise.resolve();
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
