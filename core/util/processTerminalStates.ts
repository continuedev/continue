// Modified in the "Continue非公式日本語版" fork (© Schwarzemona) - see FORK_CHANGES.md
import type { ChildProcess } from "child_process";
import { spawn } from "node:child_process";

// background 化後の出力と完了状態を保持する
// （get_terminal_output で入手するための足場。UI へは流さない）
export interface BackgroundCompletion {
  succeeded: boolean;
  status: string;
  reason: string;
}

export interface BackgroundProcessInfo {
  toolCallId: string;
  command?: string;
  childProc?: ChildProcess;
  output: string;
  droppedFrontBytes: number;
  completion?: BackgroundCompletion;
  startedAt: number;
  endedAt?: number;
}

// 保持上限。runTerminalCommand の返却上限 DEFAULT_MAX_OUTPUT_BYTES と揃える。
// 超過時は末尾を残して先頭を捨てる（filterOutput と同じ「重要なのは末尾」思想）。
// バイト境界でマルチバイト文字を分割し得る点は filterOutput と同じ許容。
const MAX_BACKGROUND_OUTPUT_BYTES = 8_192;

// 完走後の保持期間。定期タイマーは作らず、登録と完走のタイミングで期限切れを sweep する。
const BACKGROUND_RETENTION_MS = 30 * 60 * 1000;

const processTerminalBackgroundStates = new Map<
  string,
  BackgroundProcessInfo
>();

function sweepExpiredBackgroundProcesses(now: number = Date.now()): void {
  for (const [toolCallId, info] of processTerminalBackgroundStates) {
    if (
      info.endedAt !== undefined &&
      now - info.endedAt > BACKGROUND_RETENTION_MS
    ) {
      processTerminalBackgroundStates.delete(toolCallId);
    }
  }
}

// Track which foreground processes are currently running
interface RunningProcessInfo {
  process: ChildProcess;
  command?: string;
  startedAt: number;
  onPartialOutput?: (params: {
    toolCallId: string;
    contextItems: unknown[];
  }) => void;
  currentOutput: string;
}

const processTerminalForegroundStates = new Map<string, RunningProcessInfo>();

// Background process functions
/** foreground の実行状態を background へ移す。foreground に無い場合は空で開始する */
export function markProcessAsBackgrounded(
  toolCallId: string,
  command?: string,
): void {
  if (processTerminalBackgroundStates.has(toolCallId)) {
    return;
  }
  sweepExpiredBackgroundProcesses();
  const foreground = processTerminalForegroundStates.get(toolCallId);
  processTerminalBackgroundStates.set(toolCallId, {
    toolCallId,
    command: foreground?.command ?? command,
    childProc: foreground?.process,
    output: foreground?.currentOutput ?? "",
    droppedFrontBytes: 0,
    startedAt: Date.now(),
  });
  if (foreground) {
    processTerminalForegroundStates.delete(toolCallId);
  }
}

export function isProcessBackgrounded(toolCallId: string): boolean {
  return processTerminalBackgroundStates.has(toolCallId);
}

export function removeBackgroundedProcess(toolCallId: string): void {
  processTerminalBackgroundStates.delete(toolCallId);
}

/** background 化後の出力を蓄積する。上限超過では先頭を捨てる */
export function appendBackgroundOutput(
  toolCallId: string,
  chunk: string,
): void {
  const info = processTerminalBackgroundStates.get(toolCallId);
  if (!info) {
    return;
  }
  info.output += chunk;
  const byteLength = Buffer.byteLength(info.output, "utf8");
  if (byteLength > MAX_BACKGROUND_OUTPUT_BYTES) {
    const excess = byteLength - MAX_BACKGROUND_OUTPUT_BYTES;
    info.output = Buffer.from(info.output, "utf8")
      .subarray(excess)
      .toString("utf8");
    info.droppedFrontBytes += excess;
  }
}

/** 完走で完了状態を記録し、保持寿命を開始する */
export function completeBackgroundProcess(
  toolCallId: string,
  completion?: BackgroundCompletion,
): void {
  const info = processTerminalBackgroundStates.get(toolCallId);
  if (!info) {
    return;
  }
  if (completion) {
    info.completion = completion;
  }
  info.endedAt = Date.now();
  sweepExpiredBackgroundProcesses();
}

export function getBackgroundProcess(
  toolCallId: string,
): BackgroundProcessInfo | undefined {
  return processTerminalBackgroundStates.get(toolCallId);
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
  command?: string,
): void {
  processTerminalForegroundStates.set(toolCallId, {
    process,
    command,
    startedAt: Date.now(),
    onPartialOutput,
    currentOutput,
  });
}

export function getRunningProcessCommand(
  toolCallId: string,
): string | undefined {
  return processTerminalForegroundStates.get(toolCallId)?.command;
}

export function getRunningProcessOutput(toolCallId: string): string {
  return processTerminalForegroundStates.get(toolCallId)?.currentOutput ?? "";
}

export function getRunningProcessStartedAt(toolCallId: string): number {
  return processTerminalForegroundStates.get(toolCallId)?.startedAt ?? 0;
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

function isChildProcessRunning(childProc: ChildProcess): boolean {
  // モックや生成直後の子プロセスでは exitCode / signalCode が未設定のことがあるため、
  // `== null` で null / undefined をまとめて「まだ終了していない」と扱う。
  return (
    !childProc.killed &&
    childProc.exitCode == null &&
    childProc.signalCode == null
  );
}

function killChildProcessTree(childProc: ChildProcess): void {
  if (!isChildProcessRunning(childProc)) {
    return;
  }

  killProcessTree(childProc, "SIGTERM");
  setTimeout(() => {
    if (isChildProcessRunning(childProc)) {
      killProcessTree(childProc, "SIGKILL");
    }
  }, 5000);
}

export function killTerminalProcess(toolCallId: string): Promise<void> {
  const foreground = processTerminalForegroundStates.get(toolCallId);
  if (foreground) {
    killChildProcessTree(foreground.process);
    processTerminalForegroundStates.delete(toolCallId);
    return Promise.resolve();
  }

  const background = processTerminalBackgroundStates.get(toolCallId);
  if (background?.childProc) {
    killChildProcessTree(background.childProc);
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
  return runningIds;
}

/** foreground / background を問わず、生存中のターミナル実行を停止する */
export async function killAllTerminalProcesses(): Promise<string[]> {
  const runningIds = getAllRunningProcessIds();
  const backgroundIds = getAllBackgroundedProcessIds().filter((toolCallId) => {
    const info = processTerminalBackgroundStates.get(toolCallId);
    return Boolean(info?.childProc && isChildProcessRunning(info.childProc));
  });
  const ids = [...new Set([...runningIds, ...backgroundIds])];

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

export function isBackgroundProcessRunning(toolCallId: string): boolean {
  const info = processTerminalBackgroundStates.get(toolCallId);
  if (!info) {
    return false;
  }
  if (info.completion) {
    return false;
  }
  return info.childProc ? isChildProcessRunning(info.childProc) : true;
}

// Utility function for testing - clears all background process states
export function clearAllBackgroundProcesses(): void {
  processTerminalBackgroundStates.clear();
}
