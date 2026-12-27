// Modified in the "Continue非公式日本語版" fork (© Schwarzemona) - see FORK_CHANGES.md
// File name: processTerminalStates.vitest.ts
// © 2026 Schwarzemona All rights reserved.
import type { ChildProcess } from "child_process";
import { vi, type Mocked } from "vitest";
import {
  appendBackgroundOutput,
  clearAllBackgroundProcesses,
  completeBackgroundProcess,
  getAllBackgroundedProcessIds,
  getAllRunningProcessIds,
  getBackgroundProcess,
  getRunningProcess,
  isProcessBackgrounded,
  isProcessRunning,
  killAllRunningTerminalProcesses,
  killMultipleTerminalProcesses,
  killTerminalProcess,
  markProcessAsBackgrounded,
  markProcessAsRunning,
  removeBackgroundedProcess,
  removeRunningProcess,
  updateProcessOutput,
} from "./processTerminalStates";

// killProcessTreeはWindowsでpid付きの子プロセスに対してtaskkillを発火させる。
// このテスト群は停止経路の状態管理のみを検証するため、pid なしのモックで
// 直接 kill の経路を通し、実 taskkill を発火させない。
// ツリー停止挙動自体は processTerminalStates.vitest.ts で検証する。

// Mock ChildProcess
const createMockProcess = (
  pid?: number,
  killed = false,
): Mocked<ChildProcess> => {
  const mockProcess = {
    pid,
    killed,
    kill: vi.fn(),
  } as unknown as Mocked<ChildProcess>;

  // Make kill() update the killed property
  mockProcess.kill.mockImplementation(() => {
    (mockProcess as any).killed = true;
    return true;
  });

  return mockProcess;
};

describe("processTerminalStates", () => {
  beforeEach(() => {
    // Clear all running processes
    const runningIds = getAllRunningProcessIds();
    runningIds.forEach((id) => {
      removeRunningProcess(id);
    });

    // Clear all backgrounded processes
    const backgroundedIds = getAllBackgroundedProcessIds();
    backgroundedIds.forEach((id) => {
      removeBackgroundedProcess(id);
    });

    // Clear all timers
    vi.clearAllTimers();
  });

  test("should mark a process as backgrounded", () => {
    const toolCallId = "test-123";
    markProcessAsBackgrounded(toolCallId);
    expect(isProcessBackgrounded(toolCallId)).toBe(true);
  });

  test("should correctly identify non-backgrounded processes", () => {
    const toolCallId = "test-123";
    const anotherToolCallId = "test-456";

    markProcessAsBackgrounded(toolCallId);

    expect(isProcessBackgrounded(toolCallId)).toBe(true);
    expect(isProcessBackgrounded(anotherToolCallId)).toBe(false);
  });

  test("should remove a process from backgrounded state", () => {
    const toolCallId = "test-123";

    markProcessAsBackgrounded(toolCallId);
    expect(isProcessBackgrounded(toolCallId)).toBe(true);

    removeBackgroundedProcess(toolCallId);
    expect(isProcessBackgrounded(toolCallId)).toBe(false);
  });

  test("should handle removing non-existent processes", () => {
    const toolCallId = "test-123";

    // Should not throw an error
    removeBackgroundedProcess(toolCallId);
    expect(isProcessBackgrounded(toolCallId)).toBe(false);
  });

  test("markProcessAsBackgrounded carries over the foreground output", () => {
    const toolCallId = "test-123";
    const mockProcess = createMockProcess();
    markProcessAsRunning(toolCallId, mockProcess, undefined, "done so far");

    markProcessAsBackgrounded(toolCallId);

    const background = getBackgroundProcess(toolCallId);
    expect(background?.output).toBe("done so far");
    expect(background?.childProc).toBe(mockProcess);
    expect(isProcessRunning(toolCallId)).toBe(false);
  });

  test("markProcessAsBackgrounded keeps an existing background entry", () => {
    const toolCallId = "test-123";
    markProcessAsBackgrounded(toolCallId);
    appendBackgroundOutput(toolCallId, "kept");

    markProcessAsBackgrounded(toolCallId);

    expect(getBackgroundProcess(toolCallId)?.output).toBe("kept");
  });

  test("appendBackgroundOutput accumulates output after backgrounding", () => {
    const toolCallId = "test-123";
    markProcessAsBackgrounded(toolCallId);

    appendBackgroundOutput(toolCallId, "first\n");
    appendBackgroundOutput(toolCallId, "second\n");

    expect(getBackgroundProcess(toolCallId)?.output).toBe("first\nsecond\n");
  });

  test("appendBackgroundOutput drops the head beyond the retention cap", () => {
    const toolCallId = "test-123";
    markProcessAsBackgrounded(toolCallId);
    const chunk = "x".repeat(5_000);

    for (let i = 0; i < 3; i++) {
      appendBackgroundOutput(toolCallId, chunk);
    }

    const background = getBackgroundProcess(toolCallId);
    // 保持上限は MAX_BACKGROUND_OUTPUT_BYTES の 8_192
    expect(
      Buffer.byteLength(background?.output ?? "", "utf8"),
    ).toBeLessThanOrEqual(8_192);
    expect(background?.droppedFrontBytes).toBeGreaterThan(0);
    // 切り捨ては先頭側で、末尾は残る
    expect(background?.output.endsWith("x".repeat(5_000))).toBe(true);
  });

  test("appendBackgroundOutput ignores an untracked toolCallId", () => {
    expect(() => appendBackgroundOutput("non-existent", "text")).not.toThrow();
    expect(getBackgroundProcess("non-existent")).toBeUndefined();
  });

  test("completeBackgroundProcess records completion and starts retention", () => {
    const toolCallId = "test-123";
    markProcessAsBackgrounded(toolCallId);

    completeBackgroundProcess(toolCallId, {
      succeeded: true,
      status: "実行完了",
      reason: "完了",
    });

    const background = getBackgroundProcess(toolCallId);
    expect(background?.completion?.status).toBe("実行完了");
    expect(background?.endedAt).toBeTypeOf("number");
  });

  test("completeBackgroundProcess sweeps entries past the retention period", () => {
    vi.useFakeTimers();
    try {
      const agedToolCallId = "aged-123";
      const freshToolCallId = "fresh-456";
      markProcessAsBackgrounded(agedToolCallId);
      completeBackgroundProcess(agedToolCallId);
      expect(getBackgroundProcess(agedToolCallId)?.endedAt).toBeTypeOf(
        "number",
      );

      // 保持期間 30分を過たせ、次の登録時に sweep させる
      vi.advanceTimersByTime(31 * 60 * 1000);
      markProcessAsBackgrounded(freshToolCallId);

      expect(getBackgroundProcess(agedToolCallId)).toBeUndefined();
      expect(getBackgroundProcess(freshToolCallId)).toBeDefined();
    } finally {
      vi.useRealTimers();
    }
  });

  test("should handle multiple processes", () => {
    const toolCallId1 = "test-123";
    const toolCallId2 = "test-456";
    const toolCallId3 = "test-789";

    markProcessAsBackgrounded(toolCallId1);
    markProcessAsBackgrounded(toolCallId2);

    expect(isProcessBackgrounded(toolCallId1)).toBe(true);
    expect(isProcessBackgrounded(toolCallId2)).toBe(true);
    expect(isProcessBackgrounded(toolCallId3)).toBe(false);

    removeBackgroundedProcess(toolCallId1);

    expect(isProcessBackgrounded(toolCallId1)).toBe(false);
    expect(isProcessBackgrounded(toolCallId2)).toBe(true);
  });

  describe("foreground process functions", () => {
    test("should mark a process as running", () => {
      const toolCallId = "test-123";
      const mockProcess = createMockProcess();
      const mockCallback = vi.fn();
      const initialOutput = "initial output";

      markProcessAsRunning(
        toolCallId,
        mockProcess,
        mockCallback,
        initialOutput,
      );

      expect(isProcessRunning(toolCallId)).toBe(true);
      expect(getRunningProcess(toolCallId)).toBe(mockProcess);
    });

    test("should handle process without callback or initial output", () => {
      const toolCallId = "test-123";
      const mockProcess = createMockProcess();

      markProcessAsRunning(toolCallId, mockProcess);

      expect(isProcessRunning(toolCallId)).toBe(true);
      expect(getRunningProcess(toolCallId)).toBe(mockProcess);
    });

    test("should correctly identify non-running processes", () => {
      const toolCallId = "test-123";
      const anotherToolCallId = "test-456";
      const mockProcess = createMockProcess();

      markProcessAsRunning(toolCallId, mockProcess);

      expect(isProcessRunning(toolCallId)).toBe(true);
      expect(isProcessRunning(anotherToolCallId)).toBe(false);
    });

    test("should update process output", () => {
      const toolCallId = "test-123";
      const mockProcess = createMockProcess();
      const initialOutput = "initial";
      const updatedOutput = "updated output";

      markProcessAsRunning(toolCallId, mockProcess, undefined, initialOutput);
      updateProcessOutput(toolCallId, updatedOutput);

      // We can't directly test the output value, but we can ensure the function doesn't throw
      expect(() => {
        updateProcessOutput(toolCallId, updatedOutput);
      }).not.toThrow();
    });

    test("should handle updating output for non-existent process", () => {
      const toolCallId = "non-existent";

      expect(() => {
        updateProcessOutput(toolCallId, "some output");
      }).not.toThrow();
    });

    test("should remove a process from running state", () => {
      const toolCallId = "test-123";
      const mockProcess = createMockProcess();

      markProcessAsRunning(toolCallId, mockProcess);
      expect(isProcessRunning(toolCallId)).toBe(true);

      removeRunningProcess(toolCallId);
      expect(isProcessRunning(toolCallId)).toBe(false);
      expect(getRunningProcess(toolCallId)).toBeUndefined();
    });

    test("should handle removing non-existent running processes", () => {
      const toolCallId = "test-123";

      expect(() => {
        removeRunningProcess(toolCallId);
      }).not.toThrow();
      expect(isProcessRunning(toolCallId)).toBe(false);
    });

    test("should return undefined for non-existent running process", () => {
      const toolCallId = "non-existent";

      expect(getRunningProcess(toolCallId)).toBeUndefined();
    });
  });

  describe("terminal command cancellation", () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    test("should cancel a running terminal command", async () => {
      const toolCallId = "test-123";
      const mockProcess = createMockProcess();

      markProcessAsRunning(toolCallId, mockProcess);
      expect(isProcessRunning(toolCallId)).toBe(true);

      await killTerminalProcess(toolCallId);

      expect(mockProcess.kill).toHaveBeenCalledWith("SIGTERM");
      expect(isProcessRunning(toolCallId)).toBe(false);
    });

    test("should handle cancelling non-existent process", async () => {
      const toolCallId = "non-existent";

      await expect(killTerminalProcess(toolCallId)).resolves.not.toThrow();
    });

    test("should handle cancelling already killed process", async () => {
      const toolCallId = "test-123";
      const mockProcess = createMockProcess(undefined, true); // Already killed

      markProcessAsRunning(toolCallId, mockProcess);

      await killTerminalProcess(toolCallId);

      expect(mockProcess.kill).not.toHaveBeenCalled();
    });

    test("should send SIGKILL after timeout if process not killed", async () => {
      const toolCallId = "test-123";
      const mockProcess = createMockProcess();

      // Mock kill to not actually set killed=true for SIGTERM
      mockProcess.kill.mockImplementation((signal) => {
        if (signal === "SIGKILL") {
          (mockProcess as any).killed = true;
        }
        return true;
      });

      markProcessAsRunning(toolCallId, mockProcess);

      const cancelPromise = killTerminalProcess(toolCallId);

      // Fast-forward time to trigger the timeout
      vi.advanceTimersByTime(5000);

      await cancelPromise;

      expect(mockProcess.kill).toHaveBeenCalledWith("SIGTERM");
      expect(mockProcess.kill).toHaveBeenCalledWith("SIGKILL");
    });

    test("should not send SIGKILL if process was already killed", async () => {
      const toolCallId = "test-123";
      const mockProcess = createMockProcess();

      markProcessAsRunning(toolCallId, mockProcess);

      const cancelPromise = killTerminalProcess(toolCallId);

      // Fast-forward time to trigger the timeout
      vi.advanceTimersByTime(5000);

      await cancelPromise;

      expect(mockProcess.kill).toHaveBeenCalledWith("SIGTERM");
      expect(mockProcess.kill).toHaveBeenCalledTimes(1); // Only SIGTERM, no SIGKILL
    });
  });

  describe("utility functions", () => {
    test("should get all running process IDs", () => {
      const toolCallId1 = "test-123";
      const toolCallId2 = "test-456";
      const mockProcess1 = createMockProcess();
      const mockProcess2 = createMockProcess();

      markProcessAsRunning(toolCallId1, mockProcess1);
      markProcessAsRunning(toolCallId2, mockProcess2);

      const runningIds = getAllRunningProcessIds();
      expect(runningIds).toContain(toolCallId1);
      expect(runningIds).toContain(toolCallId2);
      expect(runningIds).toHaveLength(2);
    });

    test("should get all backgrounded process IDs", () => {
      const toolCallId1 = "test-123";
      const toolCallId2 = "test-456";

      markProcessAsBackgrounded(toolCallId1);
      markProcessAsBackgrounded(toolCallId2);

      const backgroundedIds = getAllBackgroundedProcessIds();
      expect(backgroundedIds).toContain(toolCallId1);
      expect(backgroundedIds).toContain(toolCallId2);
      expect(backgroundedIds).toHaveLength(2);
    });

    test("should return empty arrays when no processes", () => {
      expect(getAllRunningProcessIds()).toEqual([]);
      expect(getAllBackgroundedProcessIds()).toEqual([]);
    });

    test("should cancel multiple terminal commands", async () => {
      const toolCallId1 = "test-123";
      const toolCallId2 = "test-456";
      const mockProcess1 = createMockProcess();
      const mockProcess2 = createMockProcess();

      markProcessAsRunning(toolCallId1, mockProcess1);
      markProcessAsRunning(toolCallId2, mockProcess2);

      await killMultipleTerminalProcesses([toolCallId1, toolCallId2]);

      expect(mockProcess1.kill).toHaveBeenCalledWith("SIGTERM");
      expect(mockProcess2.kill).toHaveBeenCalledWith("SIGTERM");
      expect(isProcessRunning(toolCallId1)).toBe(false);
      expect(isProcessRunning(toolCallId2)).toBe(false);
    });

    test("should cancel all running terminal commands", async () => {
      const toolCallId1 = "test-123";
      const toolCallId2 = "test-456";
      const mockProcess1 = createMockProcess();
      const mockProcess2 = createMockProcess();

      markProcessAsRunning(toolCallId1, mockProcess1);
      markProcessAsRunning(toolCallId2, mockProcess2);

      const cancelledIds = await killAllRunningTerminalProcesses();

      expect(cancelledIds).toContain(toolCallId1);
      expect(cancelledIds).toContain(toolCallId2);
      expect(cancelledIds).toHaveLength(2);
      expect(mockProcess1.kill).toHaveBeenCalledWith("SIGTERM");
      expect(mockProcess2.kill).toHaveBeenCalledWith("SIGTERM");
      expect(isProcessRunning(toolCallId1)).toBe(false);
      expect(isProcessRunning(toolCallId2)).toBe(false);
    });

    test("should return empty array when no running commands to cancel", async () => {
      const cancelledIds = await killAllRunningTerminalProcesses();
      expect(cancelledIds).toEqual([]);
    });

    test("should clear all background processes", () => {
      const toolCallId1 = "test-123";
      const toolCallId2 = "test-456";

      markProcessAsBackgrounded(toolCallId1);
      markProcessAsBackgrounded(toolCallId2);

      expect(getAllBackgroundedProcessIds()).toHaveLength(2);

      clearAllBackgroundProcesses();

      expect(getAllBackgroundedProcessIds()).toEqual([]);
      expect(isProcessBackgrounded(toolCallId1)).toBe(false);
      expect(isProcessBackgrounded(toolCallId2)).toBe(false);
    });
  });
});
