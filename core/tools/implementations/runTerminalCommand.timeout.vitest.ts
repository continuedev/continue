// Modified in the "Continue非公式日本語版" fork (© Schwarzemona) - see FORK_CHANGES.md
import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { IDE, ToolExtras } from "../..";
import {
  clearAllBackgroundProcesses,
  getAllRunningProcessIds,
  killTerminalProcess,
  removeRunningProcess,
} from "../../util/processTerminalStates";
import { runTerminalCommandImpl } from "./runTerminalCommand";

// Hoist mock function so it can be referenced in vi.mock factory
const { mockSpawn } = vi.hoisted(() => ({
  mockSpawn: vi.fn(),
}));

vi.mock("node:child_process", () => ({
  default: {
    spawn: mockSpawn,
  },
  spawn: mockSpawn,
}));

describe("runTerminalCommand timeout functionality", () => {
  let mockChildProc: any;
  let mockGetIdeInfo: ReturnType<typeof vi.fn>;
  let mockGetWorkspaceDirs: ReturnType<typeof vi.fn>;
  let mockOnPartialOutput: ReturnType<
    typeof vi.fn<(params: { toolCallId: string; contextItems: any[] }) => void>
  >;
  let setTimeoutSpy: any;
  let clearTimeoutSpy: any;

  beforeEach(() => {
    vi.resetAllMocks();
    vi.clearAllTimers();
    vi.useFakeTimers();

    // Spy on setTimeout and clearTimeout
    setTimeoutSpy = vi.spyOn(global, "setTimeout");
    clearTimeoutSpy = vi.spyOn(global, "clearTimeout");

    // Create mock child process with EventEmitter behavior
    mockChildProc = new EventEmitter();
    mockChildProc.stdout = new EventEmitter();
    mockChildProc.stderr = new EventEmitter();
    // 実 ChildProcess と Same に destroy 可能にする（SIGKILL escalation で呼ばれる）
    mockChildProc.stdout.destroy = vi.fn();
    mockChildProc.stderr.destroy = vi.fn();
    // Use exitCode/signalCode to track process state (matches Node.js ChildProcess API)
    mockChildProc.exitCode = null;
    mockChildProc.signalCode = null;
    mockChildProc.killed = false;
    mockChildProc.kill = vi.fn((signal?: NodeJS.Signals) => {
      mockChildProc.killed = true;
      setTimeout(() => {
        mockChildProc.exitCode = signal === "SIGKILL" ? 137 : 143;
        mockChildProc.signalCode = signal ?? null;
        mockChildProc.emit("close", mockChildProc.exitCode);
      }, 100);
      return true;
    });

    mockSpawn.mockReturnValue(mockChildProc);

    mockGetIdeInfo = vi.fn().mockResolvedValue({ remoteName: "local" });
    mockGetWorkspaceDirs = vi
      .fn()
      .mockResolvedValue(["file:///tmp/test-workspace"]);
    mockOnPartialOutput = vi.fn();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
    // プロセス登録はモジュールレベル共有のため、テスト間で "test-tool-call-id"
    // の状態が漏れると close が background 分岐に入り resolve されずハングする。
    // getTerminalOutput.vitest.ts と同じ方針で個別に消す。
    for (const id of getAllRunningProcessIds()) {
      removeRunningProcess(id);
    }
    clearAllBackgroundProcesses();
  });

  const createMockExtras = (
    overrides: Partial<ToolExtras> = {},
  ): ToolExtras => {
    const mockIde = {
      getIdeInfo: mockGetIdeInfo,
      getWorkspaceDirs: mockGetWorkspaceDirs,
      getIdeSettings: vi.fn(),
      getDiff: vi.fn(),
      readFile: vi.fn(),
      readRangeInFile: vi.fn(),
      getProblems: vi.fn(),
      subprocess: vi.fn(),
      getWorkspaceConfigs: vi.fn(),
      showToast: vi.fn(),
      listWorkspaceContents: vi.fn(),
      getTerminalContents: vi.fn(),
      listFolders: vi.fn(),
      getSessionId: vi.fn(),
      runCommand: vi.fn(),
      showLines: vi.fn(),
      saveFile: vi.fn(),
      getBranch: vi.fn(),
      showDiff: vi.fn(),
      getOpenFiles: vi.fn(),
      showVirtualFile: vi.fn(),
      openFile: vi.fn(),
      getRepo: vi.fn(),
      pathSep: vi.fn(),
      fileExists: vi.fn(),
    } as unknown as IDE;

    return {
      ide: mockIde,
      llm: {} as any,
      fetch: vi.fn() as any,
      tool: {} as any,
      config: {} as any,
      onPartialOutput: mockOnPartialOutput,
      toolCallId: "test-tool-call-id",
      ...overrides,
    };
  };

  it("should set up timeout when waitForCompletion is true", async () => {
    const extras = createMockExtras();
    const args = { command: "echo test", waitForCompletion: true };
    const resultPromise = runTerminalCommandImpl(args, extras);
    await vi.runOnlyPendingTimersAsync();
    expect(setTimeoutSpy).toHaveBeenCalledWith(expect.any(Function), 30_000);
    mockChildProc.exitCode = 0;
    mockChildProc.emit("close", 0);
    await resultPromise;
    expect(clearTimeoutSpy).toHaveBeenCalled();
  });

  it("should use timeoutSeconds for the timer duration and messages", async () => {
    const extras = createMockExtras();
    const args = {
      command: "sleep 300",
      waitForCompletion: true,
      timeoutSeconds: 30,
    };
    const resultPromise = runTerminalCommandImpl(args, extras);
    await vi.runOnlyPendingTimersAsync();
    expect(setTimeoutSpy).toHaveBeenCalledWith(expect.any(Function), 30_000);
    await vi.advanceTimersByTimeAsync(30_000);
    await vi.runAllTimersAsync();
    const result = await resultPromise;
    expect(result[0].content).toContain("[タイムアウト: 30秒経過しました]");
    expect(result[0].status).toContain("30秒でタイムアウトして停止");
  });

  it("should NOT set up timeout when waitForCompletion is false", async () => {
    const extras = createMockExtras();
    const args = { command: "sleep 10", waitForCompletion: false };
    const result = await runTerminalCommandImpl(args, extras);
    const timeoutCalls = setTimeoutSpy.mock.calls.filter(
      (call: any[]) => call[1] === 30_000,
    );
    expect(timeoutCalls.length).toBe(0);
    expect(result[0].status).toContain("バックグラウンドで実行中");
  });

  it("should kill process when timeout fires (streaming)", async () => {
    const extras = createMockExtras();
    const args = { command: "sleep 300", waitForCompletion: true };
    const resultPromise = runTerminalCommandImpl(args, extras);
    await vi.runOnlyPendingTimersAsync();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(mockChildProc.kill).toHaveBeenCalledWith("SIGTERM");
    await vi.advanceTimersByTimeAsync(5_000);
    await vi.runAllTimersAsync();
    const result = await resultPromise;
    expect(result[0].content).toContain("[タイムアウト: 30秒経過しました]");
  });

  it("should report a timed-out command as stopped, not completed", async () => {
    const extras = createMockExtras();
    const args = { command: "sleep 300", waitForCompletion: true };
    const resultPromise = runTerminalCommandImpl(args, extras);
    await vi.runOnlyPendingTimersAsync();
    await vi.runAllTimersAsync();
    const result = await resultPromise;

    expect(result[0].content).toContain("[タイムアウト: 30秒経過しました]");
    expect(result[0].status).toContain("タイムアウト");
    expect(result[0].status).not.toBe("実行完了");
  });

  it("should report a killed command as stopped when it exits without a code", async () => {
    const extras = createMockExtras();
    const args = { command: "sleep 300", waitForCompletion: true };
    const resultPromise = runTerminalCommandImpl(args, extras);

    await vi.advanceTimersByTimeAsync(0);
    mockChildProc.exitCode = null;
    mockChildProc.signalCode = "SIGTERM";
    mockChildProc.emit("close", null, "SIGTERM");

    const result = await resultPromise;
    expect(result[0].status).toContain("停止");
    expect(result[0].status).not.toBe("実行完了");
  });

  it("should report a user-cancelled command as stopped", async () => {
    const extras = createMockExtras();
    const resultPromise = runTerminalCommandImpl(
      {
        cwd: undefined,
        command: "sleep 30",
        waitForCompletion: true,
      },
      extras,
    );

    // spawnとプロセス登録を待つ
    await vi.advanceTimersByTimeAsync(1);

    // GUIの停止ボタンと同じ経路で登録済みプロセスを止める
    await killTerminalProcess("test-tool-call-id");
    await vi.advanceTimersByTimeAsync(100); // mockのkillがcloseを発火させる遅延

    const result = await resultPromise;
    expect(result[0].status).toContain("停止");
    expect(result[0].status).not.toBe("実行完了");
  });

  it("should not report a killed background command as completed", async () => {
    const extras = createMockExtras();
    const args = { command: "sleep 300", waitForCompletion: false };
    await runTerminalCommandImpl(args, extras);

    mockChildProc.exitCode = null;
    mockChildProc.signalCode = "SIGTERM";
    mockChildProc.emit("close", null, "SIGTERM");

    const lastCall = mockOnPartialOutput.mock.calls.at(-1)?.[0] as any;
    expect(lastCall.contextItems[0].status).toContain("停止");
  });

  it("should report timeout as a failure in the non-streaming path", async () => {
    const extras = createMockExtras({ onPartialOutput: undefined });
    const args = { command: "sleep 300", waitForCompletion: true };
    const resultPromise = runTerminalCommandImpl(args, extras);
    await vi.runOnlyPendingTimersAsync();
    await vi.runAllTimersAsync();
    const result = await resultPromise;

    expect(result[0].status).toContain("タイムアウト");
    expect(result[0].content).toContain("[タイムアウト: 30秒経過しました]");
  });

  it("should clear timeout on normal process exit", async () => {
    const extras = createMockExtras();
    const args = { command: "echo quick", waitForCompletion: true };
    const resultPromise = runTerminalCommandImpl(args, extras);
    // Flush async setup (getIdeInfo, getWorkspaceDirs) without advancing timer time
    await vi.advanceTimersByTimeAsync(0);
    mockChildProc.stdout.emit("data", Buffer.from("quick\n"));
    mockChildProc.exitCode = 0;
    mockChildProc.emit("close", 0);
    await resultPromise;
    expect(clearTimeoutSpy).toHaveBeenCalled();
    expect(mockChildProc.kill).not.toHaveBeenCalled();
  });

  it("should clear SIGKILL timeout when process exits between SIGTERM and SIGKILL grace period", async () => {
    const extras = createMockExtras();
    const args = { command: "sleep 300", waitForCompletion: true };
    const resultPromise = runTerminalCommandImpl(args, extras);

    // Let initial setup complete
    await vi.runOnlyPendingTimersAsync();

    // Advance to trigger main timeout (120s) — SIGTERM sent, SIGKILL timer started
    await vi.advanceTimersByTimeAsync(120_000);
    expect(mockChildProc.kill).toHaveBeenCalledWith("SIGTERM");
    expect(mockChildProc.kill).toHaveBeenCalledTimes(1);

    // Process exits gracefully after 2 seconds (before 5s grace period)
    await vi.advanceTimersByTimeAsync(2_000);
    mockChildProc.exitCode = 143;
    mockChildProc.signalCode = "SIGTERM";
    mockChildProc.emit("close", 143); // SIGTERM exit code

    // Wait for promise to resolve
    await resultPromise;

    // Advance past the SIGKILL grace period (3 more seconds)
    await vi.advanceTimersByTimeAsync(3_000);

    // Verify SIGKILL was NOT called (timer was cleared)
    expect(mockChildProc.kill).toHaveBeenCalledTimes(1); // Only SIGTERM
    expect(mockChildProc.kill).not.toHaveBeenCalledWith("SIGKILL");
  });
});
