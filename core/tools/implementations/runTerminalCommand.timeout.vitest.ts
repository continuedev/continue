import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IDE, ToolExtras } from "../..";
import { fullText } from "../../util/commandOutputBuffer";
import {
  clearCommandsForTests,
  findCommand,
  onCommandChange,
} from "../../util/commandOutputStore";
import {
  clearAllBackgroundProcesses,
  markProcessAsBackgrounded,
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
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let mockChildProc: any;
  let mockGetIdeInfo: ReturnType<typeof vi.fn>;
  let mockGetWorkspaceDirs: ReturnType<typeof vi.fn>;
  let mockOnPartialOutput: ReturnType<typeof vi.fn>;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let setTimeoutSpy: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let clearTimeoutSpy: any;
  let toolCallSeq = 0;

  beforeEach(() => {
    vi.resetAllMocks();
    vi.clearAllTimers();
    vi.useFakeTimers();
    toolCallSeq += 1;
    clearAllBackgroundProcesses();
    clearCommandsForTests();

    // Spy on setTimeout and clearTimeout
    setTimeoutSpy = vi.spyOn(global, "setTimeout");
    clearTimeoutSpy = vi.spyOn(global, "clearTimeout");

    // Create mock child process with EventEmitter behavior
    mockChildProc = new EventEmitter();
    mockChildProc.stdout = new EventEmitter();
    mockChildProc.stderr = new EventEmitter();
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

    // Reports that it started, as a real process does: the executor waits for it
    mockSpawn.mockImplementation(() => {
      queueMicrotask(() => mockChildProc.emit("spawn"));
      return mockChildProc;
    });

    mockGetIdeInfo = vi.fn().mockResolvedValue({ remoteName: "local" });
    mockGetWorkspaceDirs = vi
      .fn()
      .mockResolvedValue(["file:///tmp/test-workspace"]);
    mockOnPartialOutput = vi.fn();
  });

  afterEach(() => {
    // Background starts and "move to background" leave the mock child running.
    // Finish it so its close handler drops the tracking maps, then clear
    // anything still keyed by this test's toolCallId.
    if (
      mockChildProc &&
      mockChildProc.exitCode === null &&
      mockChildProc.signalCode === null
    ) {
      mockChildProc.exitCode = 0;
      mockChildProc.emit("close", 0);
    }
    clearAllBackgroundProcesses();
    clearCommandsForTests();
    vi.restoreAllMocks();
    vi.useRealTimers();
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
      isTelemetryEnabled: vi.fn(),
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
      getEditorState: vi.fn(),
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
      onPartialOutput: mockOnPartialOutput as any,
      toolCallId: `test-tool-call-id-${toolCallSeq}`,
      ...overrides,
    };
  };

  it("should set up timeout when waitForCompletion is true", async () => {
    const extras = createMockExtras();
    const args = { command: "echo test", waitForCompletion: true };
    const resultPromise = runTerminalCommandImpl(args, extras);
    await vi.runOnlyPendingTimersAsync();
    expect(setTimeoutSpy).toHaveBeenCalledWith(expect.any(Function), 120_000);
    mockChildProc.exitCode = 0;
    mockChildProc.emit("close", 0);
    await resultPromise;
    expect(clearTimeoutSpy).toHaveBeenCalled();
  });

  it("should NOT set up timeout when waitForCompletion is false", async () => {
    const extras = createMockExtras();
    const args = { command: "sleep 10", waitForCompletion: false };
    const result = await runTerminalCommandImpl(args, extras);
    const timeoutCalls = setTimeoutSpy.mock.calls.filter(
      (call: any[]) => call[1] === 120_000,
    );
    expect(timeoutCalls.length).toBe(0);
    expect(result[0].status).toContain("background");
  });

  it("moves a waiting command to the background when the 2-minute limit fires", async () => {
    const extras = createMockExtras();
    const args = { command: "sleep 300", waitForCompletion: true };
    const resultPromise = runTerminalCommandImpl(args, extras);
    await vi.runOnlyPendingTimersAsync();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(mockChildProc.kill).not.toHaveBeenCalled();
    const result = await resultPromise;
    expect(result[0].status).toMatch(/moved to background/);
    expect(result[0].content).toMatch(/read_command_output/);
    expect(result[0].commandOutput?.id).toBeDefined();
    expect(result[0].content).toContain(result[0].commandOutput!.id!);
    expect(findCommand(extras.toolCallId!)?.background).toBe(true);
  });

  it("notifies the commands list when the 2-minute limit moves a command to the background", async () => {
    const seen: string[] = [];
    const off = onCommandChange((change, record) => {
      seen.push(`${change}:${record.background}`);
    });
    try {
      const extras = createMockExtras();
      const resultPromise = runTerminalCommandImpl(
        { command: "sleep 300", waitForCompletion: true },
        extras,
      );
      await vi.advanceTimersByTimeAsync(0);
      await vi.advanceTimersByTimeAsync(120_000);
      await resultPromise;
      expect(seen).toContain("changed:true");
    } finally {
      off();
    }
  });

  it("does not kill a command the person moved to the background", async () => {
    const extras = createMockExtras({
      toolCallId: `moved-call-${toolCallSeq}`,
    });
    const args = { command: "npm run dev", waitForCompletion: true };
    void runTerminalCommandImpl(args, extras);
    await vi.advanceTimersByTimeAsync(0);
    // What the editor's "move to background" does (core.ts process/markAsBackgrounded)
    markProcessAsBackgrounded(`moved-call-${toolCallSeq}`);
    const record = findCommand(`moved-call-${toolCallSeq}`);
    expect(record).toBeDefined();
    await vi.advanceTimersByTimeAsync(130_000);
    expect(mockChildProc.kill).not.toHaveBeenCalled();
    expect(record?.timedOut).toBeFalsy();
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

  it("does not kill a command that finishes just before the 2-minute limit", async () => {
    const extras = createMockExtras();
    const args = { command: "sleep 119", waitForCompletion: true };
    const resultPromise = runTerminalCommandImpl(args, extras);
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(119_000);
    mockChildProc.stdout.emit("data", Buffer.from("done\n"));
    mockChildProc.exitCode = 0;
    mockChildProc.emit("close", 0);
    const result = await resultPromise;
    expect(result[0].status).toBe("Command completed");
    expect(result[0].content).toContain("done");
    expect(mockChildProc.kill).not.toHaveBeenCalled();
  });

  describe("a child that keeps the pipes open", () => {
    /** A shell that dies on kill while something it started holds its pipes. */
    const pipesStayOpen = () => {
      mockChildProc.kill = vi.fn((signal?: NodeJS.Signals) => {
        mockChildProc.killed = true;
        mockChildProc.exitCode = null;
        mockChildProc.signalCode = null;
        return signal ? true : true;
      });
      mockChildProc.stdout.destroy = vi.fn();
      mockChildProc.stderr.destroy = vi.fn();
    };

    it("moves a still-running command to the background even if the pipes stay open", async () => {
      pipesStayOpen();
      const extras = createMockExtras();
      const resultPromise = runTerminalCommandImpl(
        { command: "pytest | tail -45", waitForCompletion: true },
        extras,
      );
      await vi.advanceTimersByTimeAsync(0);
      await vi.advanceTimersByTimeAsync(120_000);
      expect(mockChildProc.kill).not.toHaveBeenCalled();
      const result = await resultPromise;
      expect(result[0].status).toMatch(/moved to background/);
    });

    it("a late close after the move to background does not change the returned result", async () => {
      pipesStayOpen();
      const resultPromise = runTerminalCommandImpl(
        { command: "pytest", waitForCompletion: true },
        createMockExtras(),
      );
      await vi.advanceTimersByTimeAsync(0);
      await vi.advanceTimersByTimeAsync(120_000);
      const result = await resultPromise;
      mockChildProc.emit("close", 143);
      expect(result[0].status).toMatch(/moved to background/);
    });

    it("moves a waiting command to the background without streaming too", async () => {
      pipesStayOpen();
      const finished = runTerminalCommandImpl(
        { command: "pytest", waitForCompletion: true },
        createMockExtras({ onPartialOutput: undefined }),
      );
      await vi.advanceTimersByTimeAsync(0);
      await vi.advanceTimersByTimeAsync(120_000);
      const result = await finished;
      expect(result[0].status).toMatch(/moved to background/);
      expect(result[0].commandOutput?.id).toBeDefined();
      expect(result[0].content).toContain(result[0].commandOutput!.id!);
      const record = findCommand(result[0].commandOutput!.id!);
      expect(record?.background).toBe(true);
      mockChildProc.stdout.emit("data", Buffer.from("later\n"));
      expect(fullText(record!.capture)).toContain("later");
      mockChildProc.exitCode = 0;
      mockChildProc.emit("close", 0);
      expect(record?.endedAt).toBeDefined();
    });

    it("finishes shortly after the shell exits even if the pipes never close", async () => {
      const resultPromise = runTerminalCommandImpl(
        { command: "start-server", waitForCompletion: true },
        createMockExtras(),
      );
      await vi.advanceTimersByTimeAsync(0);
      mockChildProc.stdout.destroy = vi.fn();
      mockChildProc.stderr.destroy = vi.fn();
      mockChildProc.stdout.emit("data", Buffer.from("listening\n"));
      mockChildProc.exitCode = 0;
      mockChildProc.emit("exit", 0);
      await vi.advanceTimersByTimeAsync(2_000);
      const result = await resultPromise;
      expect(result[0].content).toContain("listening");
      expect(result[0].status).toBe("Command completed");
    });

    it("a normal close right after exit does not wait for the grace period", async () => {
      const resultPromise = runTerminalCommandImpl(
        { command: "echo hi", waitForCompletion: true },
        createMockExtras(),
      );
      await vi.advanceTimersByTimeAsync(0);
      mockChildProc.stdout.emit("data", Buffer.from("hi\n"));
      mockChildProc.exitCode = 0;
      mockChildProc.emit("exit", 0);
      mockChildProc.emit("close", 0);
      const result = await resultPromise;
      expect(result[0].content).toContain("hi");
    });
  });
});
