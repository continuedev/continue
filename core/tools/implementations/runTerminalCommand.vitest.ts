// Modified in the "Continue非公式日本語版" fork (© Schwarzemona) - see FORK_CHANGES.md
import * as childProcess from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { type Mock, vi } from "vitest";
import type { IDE, ToolExtras } from "../..";
import * as processTerminalStates from "../../util/processTerminalStates";
import { runTerminalCommandTool } from "../definitions/runTerminalCommand";
import { runTerminalCommandImpl } from "./runTerminalCommand";

// We're using real child processes, so ensure these aren't mocked
vi.unmock("node:child_process");
vi.unmock("node:util");

describe("runTerminalCommandImpl", () => {
  // Setup mocks and spies
  const mockGetIdeInfo = vi.fn();
  const mockGetWorkspaceDirs = vi.fn();
  const mockRunCommand = vi.fn();

  // Use a simple approach to ensure background processes are terminated
  let testPid: number | null = null;

  // Create a temp directory for our tests
  const tempDir = fs.mkdtempSync(
    path.join(os.tmpdir(), "terminal-command-test-"),
  );

  beforeEach(() => {
    vi.resetAllMocks();

    // Setup backgrounded processes handling - don't mock, just make sure it's empty
    // Clear any processes that might be already tracked
    processTerminalStates.clearAllBackgroundProcesses();

    // Setup IDE mocks
    mockGetIdeInfo.mockReturnValue(Promise.resolve({ remoteName: "local" }));
    mockGetWorkspaceDirs.mockReturnValue(
      Promise.resolve([`file://${tempDir}`]),
    );
  });

  afterEach(async () => {
    // Clean up any lingering test processes
    if (testPid !== null) {
      try {
        // Platform-independent way to kill a process
        if (process.platform === "win32") {
          await new Promise((resolve) => {
            childProcess.exec(`taskkill /F /PID ${testPid}`, () => {
              resolve(null);
            });
          });
        } else {
          process.kill(testPid);
        }
      } catch (_e) {
        // Process might already be gone, ignore
      }
      testPid = null;
    }
  });

  afterAll(async () => {
    try {
      // tempDir はコマンドの cwd として spawn される。Windows では完走直後のプロセスが
      // ハンドルを離さず即削除が EPERM になるため、短時間でリトライする。
      for (let attempt = 0; attempt < 5; attempt++) {
        try {
          fs.rmSync(tempDir, { recursive: true, force: true });
          break;
        } catch (error) {
          const isLastAttempt = attempt === 4;
          if (
            isLastAttempt ||
            (error as NodeJS.ErrnoException).code !== "EPERM"
          ) {
            throw error;
          }
          await new Promise((resolve) => setTimeout(resolve, 200));
        }
      }
    } finally {
      // background 実行の保持状態をテストプロセスへ残さない
      processTerminalStates.clearAllBackgroundProcesses();
    }
  });

  // Helper function to create a ToolExtras object
  const createMockExtras = (
    overrides: Partial<{
      onPartialOutput?: any;
      remoteName?: string;
      fileExists?: (uri: string) => Promise<boolean>;
    }> = {},
  ): ToolExtras => {
    // Update IDE info if remoteName is provided
    if (overrides.remoteName) {
      mockGetIdeInfo.mockReturnValue(
        Promise.resolve({ remoteName: overrides.remoteName }),
      );
    }

    // Create a minimally compliant IDE mock
    const mockIde = {
      getIdeInfo: mockGetIdeInfo,
      getWorkspaceDirs: mockGetWorkspaceDirs,
      runCommand: mockRunCommand,
      // Add stubs for other required IDE methods
      getIdeSettings: vi.fn(),
      getDiff: vi.fn(),
      getClipboardContent: vi.fn(),
      readFile: vi.fn(),
      writeFile: vi.fn(),
      renameFile: vi.fn(),
      deleteFile: vi.fn(),
      globFiles: vi.fn(),
      ls: vi.fn(),
      fileExists:
        overrides.fileExists === undefined
          ? vi.fn().mockResolvedValue(true)
          : vi.fn().mockImplementation(overrides.fileExists),
    };

    // Create a base ToolExtras object with required properties
    const baseExtras = {
      ide: mockIde as unknown as IDE,
      llm: {} as any,
      fetch: {} as any,
      tool: {} as any,
      toolCallId: "test-tool-call",
    } as ToolExtras;

    // Apply overrides
    if (overrides.onPartialOutput) {
      baseExtras.onPartialOutput = overrides.onPartialOutput;
    }

    return baseExtras;
  };

  // 実の子プロセスを使うテストは完了時刻が環境負荷でブレる。固定待ちは flaky の原因に
  // なるため、条件が成立するまで polling する。
  const waitForCondition = async (
    condition: () => boolean,
    timeoutMs = 8000,
  ): Promise<boolean> => {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      if (condition()) {
        return true;
      }
      if (Date.now() > deadline) {
        return false;
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  };

  // streaming の partial output は content に現在の全出力、status に状態を積む
  interface PartialOutputItem {
    content: string;
    status: string;
  }

  const collectPartialItems = (mockOutputFn: Mock): PartialOutputItem[] =>
    mockOutputFn.mock.calls.map((call) => {
      const firstArg = call[0] as
        | { contextItems?: { content?: unknown; status?: unknown }[] }
        | undefined;
      const item = firstArg?.contextItems?.[0];
      return {
        content: typeof item?.content === "string" ? item.content : "",
        status: typeof item?.status === "string" ? item.status : "",
      };
    });

  const waitForPartialItems = async (
    mockOutputFn: Mock,
    isDone: (items: PartialOutputItem[]) => boolean,
  ): Promise<PartialOutputItem[]> => {
    const deadline = Date.now() + 8000;
    for (;;) {
      const items = collectPartialItems(mockOutputFn);
      if (isDone(items) || Date.now() > deadline) {
        return items;
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  };

  it("should execute a command synchronously and capture output", async () => {
    // Use Node.js for cross-platform output generation
    const command = `node -e "console.log('real test output')"`;
    const args = { command, waitForCompletion: true };
    const extras = createMockExtras();

    const result = await runTerminalCommandImpl(args, extras);

    // Verify real command output
    expect(result).toHaveLength(1);
    expect(result[0].name).toBe("端末");
    expect(result[0].description).toBe("端末コマンドの出力");
    expect(result[0].content).toContain("real test output");
    // Verify status field indicates successful completion
    expect(result[0].status).toBe("実行完了");
  });

  it("should stream output when onPartialOutput is provided", async () => {
    // This test uses Node to create a command that outputs data incrementally
    const command = `node -e "
      console.log('first output');
      setTimeout(() => { 
        console.log('second output'); 
        console.error('error output');
      }, 50);
    "`;

    const args = { command, waitForCompletion: true };
    const mockOutputFn = vi.fn();
    const extras = createMockExtras({ onPartialOutput: mockOutputFn });

    // Execute the command with streaming
    const result = await runTerminalCommandImpl(args, extras);

    // Verify onPartialOutput was called with increasing content
    expect(mockOutputFn).toHaveBeenCalled();

    // Verify final result has all output
    expect(result[0].content).toContain("first output");
    expect(result[0].content).toContain("second output");
    expect(result[0].content).toContain("error output");
    // Verify status field indicates successful completion
    expect(result[0].status).toBe("実行完了");

    // Verify that initial streaming updates have empty status for regular commands
    const firstCall = mockOutputFn.mock.calls[0][0];
    if (firstCall && typeof firstCall === "object") {
      const contextItems = firstCall.contextItems;
      if (contextItems && Array.isArray(contextItems) && contextItems[0]) {
        // For commands with waitForCompletion=true, status should be empty while streaming
        expect(contextItems[0].status).toBe("");
      }
    }
  });

  it("should run commands in background when waitForCompletion is false", async () => {
    // Create a self-identifying background process that writes its PID
    // to a file we can access to kill it later
    const pidFile = path.join(tempDir, "test-pid.txt");
    // node 側の JS 文字列リテラルへ埋め込むため、Windows のバックスラッシュは
    // エスケープ（`\t` 等）として解釈されてパスが壊れる。node はスラッシュ区切りも
    // 受け付けるので正規化する。
    const pidFileForScript = pidFile.split(path.sep).join("/");

    // This script creates a long-running process and writes its PID to our file
    // Using a fixed duration timeout so we can be sure to clean it up
    const command = `node -e "
      const fs = require('fs');
      console.log('starting background process with PID: ' + process.pid);
      fs.writeFileSync('${pidFileForScript}', process.pid.toString());
      setTimeout(() => { 
        console.log('background process completed'); 
      }, 500);
    "`;

    const args = { command, waitForCompletion: false };
    const mockOutputFn = vi.fn();
    const extras = createMockExtras({ onPartialOutput: mockOutputFn });

    const result = await runTerminalCommandImpl(args, extras);

    // Result should indicate background running in either content or status
    expect(result[0].content || result[0].status).toContain(
      "コマンドはバックグラウンドで実行中",
    );
    // Verify status field indicates background running
    expect(result[0].status).toBe("コマンドはバックグラウンドで実行中……");

    // Initial notification should indicate background running
    expect(mockOutputFn).toHaveBeenCalled();
    // Check the first call contains background running message
    const firstCallData = mockOutputFn.mock.calls[0][0];
    if (firstCallData && typeof firstCallData === "object") {
      const contextItems = firstCallData.contextItems;
      if (contextItems && Array.isArray(contextItems) && contextItems[0]) {
        expect(contextItems[0].content).toContain("");
        expect(contextItems[0].status).toMatch(/バックグラウンドで実行中/);
      }
    }

    // 実プロセスを使うため PID ファイルの生成時刻は環境負荷でブレる。固定待ちをやめ polling で待つ
    expect(await waitForCondition(() => fs.existsSync(pidFile))).toBe(true);
    testPid = Number(fs.readFileSync(pidFile, "utf-8"));

    // core はバックグラウンド完走時に status へ "\nバックグラウンド処理完了" を送る。
    // 英語文言の assert は ADR 025 の差し戻しで日本語文言と永久不一致になっていたため、
    // 実効のある判定へ戻す。
    const isCompleted = (items: PartialOutputItem[]) =>
      items.some((item) => item.status.includes("バックグラウンド処理完了"));
    const items = await waitForPartialItems(mockOutputFn, isCompleted);

    expect(isCompleted(items)).toBe(true);
    // partial output は content に現在の全出力を積む。GUI の history 上の tool メッセージが
    // 更新されるため、モデルは次ターンで実行結果を得られる（core の保持とは独立の経路）
    expect(items.at(-1)?.content).toContain("background process completed");
  });

  it("should keep streaming output after a foreground command is moved to background", async () => {
    // GUI の「バックグラウンドへ」操作で core が出力を捨てないこと（回帰テスト）
    const command = `node -e "console.log('first line'); setTimeout(() => console.log('second line'), 400);"`;
    const args = { command, waitForCompletion: true };
    const mockOutputFn = vi.fn();
    const extras = createMockExtras({ onPartialOutput: mockOutputFn });

    // background 化された待機呼び出しは resolve されないため待たない
    void runTerminalCommandImpl(args, extras);

    // GUI の「バックグラウンドへ」操作を模す。foreground 登録を待ってから切り替える
    expect(
      await waitForCondition(() =>
        processTerminalStates.isProcessRunning("test-tool-call"),
      ),
    ).toBe(true);
    // background 化前に送られた partial output の数（移動時点まで GUI へ流れている）
    const callsAtBackground = mockOutputFn.mock.calls.length;
    processTerminalStates.markProcessAsBackgrounded("test-tool-call");

    expect(
      await waitForCondition(
        () =>
          processTerminalStates.getBackgroundProcess("test-tool-call")
            ?.completion !== undefined,
      ),
    ).toBe(true);

    const background =
      processTerminalStates.getBackgroundProcess("test-tool-call");
    // background 化前に得ていた出力も引き継がれている
    expect(background?.output).toContain("first line");
    // background 化後に増えた出力も core が蓄積している
    expect(background?.output).toContain("second line");
    expect(background?.completion?.status).toBe("実行完了");

    // background 化後も partial output は流れ続ける（GUI のカードと次ターンの入力へ届く）。
    // waitForCompletion: false と同じ挙動であり、core の保持はそれに加算される
    const partialItems = collectPartialItems(mockOutputFn);
    expect(partialItems.length).toBeGreaterThan(callsAtBackground);
    expect(partialItems.at(-1)?.content).toContain("second line");
    expect(partialItems.at(-1)?.status).toContain("バックグラウンド処理完了");
  });

  it("should record waitForCompletion: false runs for get_terminal_output", async () => {
    // 回帰テスト: 待機しない実行が core の保持マップに記録され、
    // get_terminal_output が参照できること（登録漏れ時は常に空だった）
    const command = `node -e "console.log('bg retained output'); setTimeout(() => console.log('bg done'), 300);"`;
    const args = { command, waitForCompletion: false };
    const extras = createMockExtras({ onPartialOutput: vi.fn() });

    await runTerminalCommandImpl(args, extras);

    // spawn 直後から background 登録されている
    expect(
      await waitForCondition(() =>
        processTerminalStates.isProcessBackgrounded("test-tool-call"),
      ),
    ).toBe(true);

    // 完走後に完了状態が記録される
    expect(
      await waitForCondition(
        () =>
          processTerminalStates.getBackgroundProcess("test-tool-call")
            ?.completion !== undefined,
      ),
    ).toBe(true);

    const background =
      processTerminalStates.getBackgroundProcess("test-tool-call");
    expect(background?.output).toContain("bg retained output");
    expect(background?.output).toContain("bg done");
    expect(background?.completion?.succeeded).toBe(true);
    expect(background?.completion?.status).toBe("実行完了");
  });

  it("should handle remote environments", async () => {
    // We'll keep mocking for remote environments as we can't test those directly
    const args = { command: "echo 'test'", waitForCompletion: true };
    const extras = createMockExtras({ remoteName: "ssh" });

    const result = await runTerminalCommandImpl(args, extras);

    // In remote environments, it should use the IDE's runCommand
    expect(mockRunCommand).toHaveBeenCalledWith("echo 'test'");
    expect(result[0].content).toContain("リモート端末でコマンドを実行");
    expect(result[0].status).toBe("実行");
  });

  it("should handle errors when executing invalid commands", async () => {
    // Use a command that should fail on any platform
    const args = {
      command: "non-existent-command-xyz",
      waitForCompletion: true,
    };
    const extras = createMockExtras();

    const result = await runTerminalCommandImpl(args, extras);

    expect(result[0].name).toBe("端末");
    expect(result[0].description).toBe("端末コマンドの出力");

    // The exact error message varies by platform and OS display language,
    // so assert the echoed command name instead of shell wording.
    expect(result[0].content).toContain("non-existent-command-xyz");

    // Verify status field indicates command failure
    expect(result[0].status).toContain("コマンドが失敗しました:");
  });

  it("should handle error situations gracefully", async () => {
    // Use Node.js script that writes to stderr for cross-platform testing
    const command = `node -e "process.stderr.write('This is an error message'); process.exit(1)"`;
    const args = { command, waitForCompletion: true };
    const extras = createMockExtras();

    const result = await runTerminalCommandImpl(args, extras);

    // Verify we still get a result with a name and description
    expect(result).toHaveLength(1);
    expect(result[0].name).toBe("端末");
    expect(result[0].description).toBe("端末コマンドの出力");

    // The command should have executed and returned content
    expect(result[0].content).toBeDefined();

    // We should see the error message we wrote to stderr
    expect(result[0].content).toContain("This is an error message");

    // Verify status field indicates command failure - the exact message format can vary
    // between different node versions and platforms
    expect(result[0].status).toContain("コマンドが失敗しました:");
  });

  it("should set appropriate status when a command completes successfully", async () => {
    // Use a simple command that will succeed
    const command = `node -e "console.log('success test')"`;
    const args = { command, waitForCompletion: true };
    const extras = createMockExtras();

    const result = await runTerminalCommandImpl(args, extras);

    expect(result).toHaveLength(1);
    expect(result[0].name).toBe("端末");
    expect(result[0].content).toContain("success test");
    // Verify status field for successful command
    expect(result[0].status).toBe("実行完了");
  });

  it("should include status info for background commands in non-streaming mode", async () => {
    // Use a simple background command
    const command = `node -e "setTimeout(() => console.log('done'), 300)"`;
    const args = { command, waitForCompletion: false };
    // No streaming in this test (no onPartialOutput)
    const extras = createMockExtras();

    const result = await runTerminalCommandImpl(args, extras);

    expect(result).toHaveLength(1);
    expect(result[0].name).toBe("端末");
    // Verify both content and status fields for background commands
    expect(result[0].content).toBe("コマンドはバックグラウンドで実行中……");
    expect(result[0].status).toBe("コマンドはバックグラウンドで実行中……");
  });

  it("should handle missing workspace directory gracefully", async () => {
    // Mock IDE to return empty workspace directories
    const mockEmptyWorkspace = vi.fn().mockReturnValue(Promise.resolve([]));

    // Create IDE mock with empty workspace
    const mockIde = {
      getIdeInfo: vi
        .fn()
        .mockReturnValue(Promise.resolve({ remoteName: "local" })),
      getWorkspaceDirs: mockEmptyWorkspace,
      runCommand: vi.fn(),
      getIdeSettings: vi.fn(),
      getDiff: vi.fn(),
      getClipboardContent: vi.fn(),
      readFile: vi.fn(),
      writeFile: vi.fn(),
      renameFile: vi.fn(),
      deleteFile: vi.fn(),
      globFiles: vi.fn(),
      ls: vi.fn(),
    };

    const extras = {
      ide: mockIde as unknown as IDE,
      llm: {} as any,
      fetch: {} as any,
      tool: {} as any,
      toolCallId: "test-tool-call",
    } as ToolExtras;

    const command = `node -e "console.log('no workspace test')"`;
    const args = { command, waitForCompletion: true };

    const result = await runTerminalCommandImpl(args, extras);

    // Should still work - falling back to HOME or cwd
    expect(result).toHaveLength(1);
    expect(result[0].name).toBe("端末");
    expect(result[0].description).toBe("端末コマンドの出力");
    expect(result[0].content).toContain("no workspace test");
    expect(result[0].status).toBe("実行完了");

    // Verify workspace dirs was called but returned empty
    expect(mockEmptyWorkspace).toHaveBeenCalled();
  });

  it("should handle case where cwd fallbacks all fail", async () => {
    // Mock IDE to return empty workspace directories
    const mockEmptyWorkspace = vi.fn().mockReturnValue(Promise.resolve([]));

    // Save original environment variables and process.cwd
    const originalHome = process.env.HOME;
    const originalUserProfile = process.env.USERPROFILE;
    const originalCwd = process.cwd;

    try {
      // Mock all fallbacks to fail
      delete process.env.HOME;
      delete process.env.USERPROFILE;
      process.cwd = vi.fn().mockImplementation(() => {
        throw new Error("Current directory unavailable");
      }) as any;

      // Create IDE mock with empty workspace
      const mockIde = {
        getIdeInfo: vi
          .fn()
          .mockReturnValue(Promise.resolve({ remoteName: "local" })),
        getWorkspaceDirs: mockEmptyWorkspace,
        runCommand: vi.fn(),
        getIdeSettings: vi.fn(),
        getDiff: vi.fn(),
        getClipboardContent: vi.fn(),

        readFile: vi.fn(),
        writeFile: vi.fn(),
        renameFile: vi.fn(),
        deleteFile: vi.fn(),
        globFiles: vi.fn(),
        ls: vi.fn(),
      };

      const extras = {
        ide: mockIde as unknown as IDE,
        llm: {} as any,
        fetch: {} as any,
        tool: {} as any,
        toolCallId: "test-tool-call",
      } as ToolExtras;

      const command = `node -e "console.log('fallback test')"`;
      const args = { command, waitForCompletion: true };

      // This should now handle the case gracefully by falling back to temp directory
      const result = await runTerminalCommandImpl(args, extras);

      // Should work using the temp directory as fallback
      expect(result).toHaveLength(1);
      expect(result[0].name).toBe("端末");
      expect(result[0].content).toContain("fallback test");
      expect(result[0].status).toBe("実行完了");

      console.log(
        "Successfully handled cwd fallback to temp directory:",
        result[0].status,
      );
    } finally {
      // Always restore original values
      if (originalHome !== undefined) {
        process.env.HOME = originalHome;
      }
      if (originalUserProfile !== undefined) {
        process.env.USERPROFILE = originalUserProfile;
      }
      process.cwd = originalCwd;
    }
  });

  describe("output filtering and workingDir options", () => {
    it("should return only the last N lines when tailLines is set", async () => {
      const command = `node -e "for (let i = 1; i <= 6; i++) console.log('line' + i)"`;
      const result = await runTerminalCommandImpl(
        { command, waitForCompletion: true, tailLines: 2 },
        createMockExtras(),
      );

      expect(result[0].content).toContain("line6");
      expect(result[0].content).toContain("line5");
      expect(result[0].content).not.toContain("line4");
      // 省略 occurred を返り値に明示する
      expect(result[0].content).toContain("省略");
      expect(result[0].status).toBe("実行完了");
    });

    it("should keep only matching lines when includePattern is set", async () => {
      const command = `node -e "console.log('noise1'); console.log('ok alpha'); console.log('noise2'); console.log('ok beta')"`;
      const result = await runTerminalCommandImpl(
        { command, waitForCompletion: true, includePattern: "^ok" },
        createMockExtras(),
      );

      expect(result[0].content).toContain("ok alpha");
      expect(result[0].content).toContain("ok beta");
      expect(result[0].content).not.toContain("noise");
    });

    it("should state no matching lines when includePattern matches nothing", async () => {
      const command = `node -e "console.log('alpha')"`;
      const result = await runTerminalCommandImpl(
        { command, waitForCompletion: true, includePattern: "^zzz" },
        createMockExtras(),
      );

      expect(result[0].content).toContain("一致する行はありません");
      // 絞り込みの失敗はコマンド自体の成败を変えない
      expect(result[0].status).toBe("実行完了");
    });

    it("should throw before executing for an invalid includePattern", async () => {
      await expect(
        runTerminalCommandImpl(
          {
            command: `node -e "console.log('boom')"`,
            waitForCompletion: true,
            includePattern: "(",
          },
          createMockExtras(),
        ),
      ).rejects.toThrow(/includePattern/);
    });

    it("should truncate the head but keep the tail beyond maxOutputBytes", async () => {
      const command = `node -e "console.log('head'.repeat(200)); console.log('unique-tail-end')"`;
      const result = await runTerminalCommandImpl(
        { command, waitForCompletion: true, maxOutputBytes: 64 },
        createMockExtras(),
      );

      expect(result[0].content).toContain("unique-tail-end");
      expect(result[0].content).toContain("先頭を切り捨て");
      const originalBytes = Buffer.byteLength(
        "head".repeat(200) + "\nunique-tail-end\n",
        "utf8",
      );
      expect(Buffer.byteLength(result[0].content, "utf8")).toBeLessThan(
        originalBytes,
      );
    });

    it("should cap partial output at maxOutputBytes while streaming", async () => {
      // partial output は history の tool メッセージへ入るため、返却と同じ上限で切れること
      const mockOutputFn = vi.fn();
      const result = await runTerminalCommandImpl(
        {
          command: `node -e "console.log('head'.repeat(200)); console.log('unique-tail-end')"`,
          waitForCompletion: true,
          maxOutputBytes: 64,
        },
        createMockExtras({ onPartialOutput: mockOutputFn }),
      );

      const partialItems = collectPartialItems(mockOutputFn).filter(
        (item) => item.content.length > 0,
      );
      expect(partialItems.length).toBeGreaterThan(0);

      const last = partialItems.at(-1)?.content ?? "";
      expect(last).toContain("unique-tail-end");
      expect(last).toContain("先頭を切り捨て");
      // 全量（800字 + tail）には届かない
      expect(Buffer.byteLength(last, "utf8")).toBeLessThan(
        "head".repeat(200).length + "unique-tail-end".length,
      );
      expect(result[0].status).toBe("実行完了");
    });

    it("should run the command in workingDir resolved relative to the workspace", async () => {
      const subDir = path.join(tempDir, "cwd-sub");
      fs.mkdirSync(subDir, { recursive: true });
      // 実 workspace dir と Same の file:// URI 形式にしない joinPathsToUri が不正な URI を返す
      mockGetWorkspaceDirs.mockResolvedValue([pathToFileURL(tempDir).href]);

      const result = await runTerminalCommandImpl(
        {
          command: `node -e "console.log(process.cwd())"`,
          waitForCompletion: true,
          workingDir: "cwd-sub",
        },
        createMockExtras(),
      );

      expect(result[0].content.trim()).toContain("cwd-sub");
      expect(result[0].status).toBe("実行完了");
    });

    it("should throw DirectoryNotFound for an unresolvable workingDir", async () => {
      await expect(
        runTerminalCommandImpl(
          {
            command: `node -e "console.log('x')"`,
            waitForCompletion: true,
            workingDir: "no-such-dir-xyz",
          },
          createMockExtras({
            fileExists: () => Promise.resolve(false),
          }),
        ),
      ).rejects.toThrow(/workingDir/);
    });

    it("should apply a short custom timeout via timeoutSeconds", async () => {
      const command = `node -e "setTimeout(() => console.log('late'), 30000)"`;
      const result = await runTerminalCommandImpl(
        { command, waitForCompletion: true, timeoutSeconds: 1 },
        createMockExtras(),
      );

      expect(result[0].content).toContain("[タイムアウト: 1秒経過しました]");
      expect(result[0].status).toContain("タイムアウト");
      expect(result[0].status).not.toBe("実行完了");
      // タイムアウト(1s) + stdio 破棄のエスカレーション猶予(5s) を含むため個別に長くする
    }, 12_000);
  });

  describe("waitForCompletion derived from timeoutSeconds", () => {
    it("waits by default when timeoutSeconds is omitted", async () => {
      const command = `node -e "setTimeout(() => console.log('waited'), 300)"`;
      const result = await runTerminalCommandImpl(
        { command },
        createMockExtras(),
      );

      expect(result[0].content).toContain("waited");
      expect(result[0].status).toBe("実行完了");
    }, 15_000);

    it("backgrounds without waiting when timeoutSeconds exceeds the default", async () => {
      const command = `node -e "setTimeout(() => console.log('later'), 3000)"`;
      const mockOutputFn = vi.fn();
      const extras = createMockExtras({ onPartialOutput: mockOutputFn });

      const result = await runTerminalCommandImpl(
        { command, timeoutSeconds: 40 },
        extras,
      );

      // 待機せず即解決し、完了待機の status を返す
      expect(result[0].status).toBe("コマンドはバックグラウンドで実行中……");

      // 完走後の出力は partial output で toolCallStates.output に書き戻る。
      // これが次ターンの tool メッセージに載るため、取り出しの追加ターンは不要。
      const items = await waitForPartialItems(mockOutputFn, (collected) =>
        collected.some((item) => item.content.includes("later")),
      );
      expect(items.some((item) => item.content.includes("later"))).toBe(true);
    }, 20_000);

    it("honors an explicit waitForCompletion: false with the default timeout", async () => {
      const command = `node -e "setTimeout(() => console.log('detached'), 300)"`;
      const result = await runTerminalCommandImpl(
        { command, waitForCompletion: false },
        createMockExtras(),
      );

      expect(result[0].status).toBe("コマンドはバックグラウンドで実行中……");
    }, 15_000);
  });

  describe("cwd handling", () => {
    describe("workspace directory handling", () => {
      it("should use file:// URI when available", async () => {
        const fileUri = "file:///home/user/workspace";
        mockGetWorkspaceDirs.mockResolvedValue([fileUri]);

        // We can't easily test the internal cwd without mocking child_process,
        // but we can verify the function doesn't throw with file URIs
        await expect(
          runTerminalCommandImpl(
            { command: "echo test", waitForCompletion: false },
            createMockExtras(),
          ),
        ).resolves.toBeDefined();
      });

      it("should skip non-file URIs and use the first file:// URI", async () => {
        const workspaceDirs = [
          "vscode-vfs://github/user/repo",
          "untitled:/Untitled-1",
          "file:///home/user/workspace",
          "file:///home/user/other-workspace",
        ];
        mockGetWorkspaceDirs.mockResolvedValue(workspaceDirs);

        await expect(
          runTerminalCommandImpl(
            { command: "echo test", waitForCompletion: false },
            createMockExtras(),
          ),
        ).resolves.toBeDefined();
      });

      it("should handle workspace with only non-file URIs", async () => {
        const workspaceDirs = [
          "vscode-vfs://github/user/repo",
          "untitled:/Untitled-1",
        ];
        mockGetWorkspaceDirs.mockResolvedValue(workspaceDirs);

        // Should fall back to HOME/USERPROFILE or process.cwd() without throwing
        await expect(
          runTerminalCommandImpl(
            { command: "echo test", waitForCompletion: false },
            createMockExtras(),
          ),
        ).resolves.toBeDefined();
      });

      it("should handle empty workspace directories", async () => {
        mockGetWorkspaceDirs.mockResolvedValue([]);

        // Should fall back to HOME/USERPROFILE or process.cwd() without throwing
        await expect(
          runTerminalCommandImpl(
            { command: "echo test", waitForCompletion: false },
            createMockExtras(),
          ),
        ).resolves.toBeDefined();
      });

      it("should properly convert file:// URIs to paths", () => {
        const testPath =
          os.platform() === "win32" ? "C:/test/workspace" : "/test/workspace";

        const fileUri = pathToFileURL(testPath).href;
        const expectedPath = path.normalize(testPath);

        // Test that fileURLToPath works correctly with file:// URIs
        expect(fileURLToPath(fileUri)).toBe(expectedPath);
      });

      it("should throw error when trying to convert non-file URI", () => {
        const nonFileUri = "vscode-vfs://github/user/repo";

        // This demonstrates why the fix is needed - fileURLToPath throws on non-file URIs
        function callFileURLToPath() {
          fileURLToPath(nonFileUri);
        }

        expect(callFileURLToPath).toThrow();
      });

      it("should handle vscode-remote URIs by extracting pathname", async () => {
        // Various remote URI formats that VS Code uses
        const remoteUris = [
          "vscode-remote://wsl+Ubuntu/home/user/project",
          "vscode-remote://ssh-remote+myserver/home/user/project",
          "vscode-remote://dev-container+abc123/workspace",
        ];

        for (const uri of remoteUris) {
          mockGetWorkspaceDirs.mockResolvedValue([uri]);

          // Should not throw - the generic URI handler extracts the pathname
          await expect(
            runTerminalCommandImpl(
              { command: "echo test", waitForCompletion: false },
              createMockExtras(),
            ),
          ).resolves.toBeDefined();
        }
      });

      it("should decode URI-encoded characters in remote workspace paths", async () => {
        // Path with spaces and special characters
        const encodedUri =
          "vscode-remote://wsl+Ubuntu/home/user/my%20project%20%28test%29";
        mockGetWorkspaceDirs.mockResolvedValue([encodedUri]);

        // Should handle without throwing - decodeURIComponent is applied
        await expect(
          runTerminalCommandImpl(
            { command: "echo test", waitForCompletion: false },
            createMockExtras(),
          ),
        ).resolves.toBeDefined();
      });

      it("should prefer file:// URIs over remote URIs when both present", async () => {
        const workspaceDirs = [
          "vscode-remote://wsl+Ubuntu/home/user/remote-project",
          "file:///home/user/local-project",
        ];
        mockGetWorkspaceDirs.mockResolvedValue(workspaceDirs);

        // Should succeed, preferring the file:// URI
        await expect(
          runTerminalCommandImpl(
            { command: "echo test", waitForCompletion: false },
            createMockExtras(),
          ),
        ).resolves.toBeDefined();
      });
    });

    describe("remote environment handling", () => {
      it("should use ide.runCommand for remote environments", async () => {
        const extras = createMockExtras({
          remoteName: "some-unsupported-remote",
        });

        const result = await runTerminalCommandImpl(
          { command: "echo test" },
          extras,
        );

        expect(mockRunCommand).toHaveBeenCalledWith("echo test");
        expect(result[0].content).toContain("リモート端末でコマンドを実行");
      });

      it("should handle local environment with file URIs", async () => {
        mockGetWorkspaceDirs.mockResolvedValue(["file:///home/user/workspace"]);

        await expect(
          runTerminalCommandImpl(
            { command: "echo test", waitForCompletion: false },
            createMockExtras({ remoteName: "local" }),
          ),
        ).resolves.toBeDefined();
      });

      it("should use ide.runCommand for WSL environment", async () => {
        // WSL is a remote — commands should execute in WSL, not on the host
        const extras = createMockExtras({ remoteName: "wsl" });

        const result = await runTerminalCommandImpl(
          { command: "echo test" },
          extras,
        );

        expect(mockRunCommand).toHaveBeenCalledWith("echo test");
        expect(result[0].content).toContain("リモート端末でコマンドを実行");
      });

      it("should use ide.runCommand for dev-container environment", async () => {
        const extras = createMockExtras({ remoteName: "dev-container" });

        const result = await runTerminalCommandImpl(
          { command: "echo test" },
          extras,
        );

        expect(mockRunCommand).toHaveBeenCalledWith("echo test");
        expect(result[0].content).toContain("リモート端末でコマンドを実行");
      });
    });

    describe("fallback behavior", () => {
      it("should use HOME environment variable as fallback", async () => {
        const originalHome = process.env.HOME;
        process.env.HOME = "/home/testuser";

        mockGetWorkspaceDirs.mockResolvedValue([
          "vscode-vfs://github/user/repo",
        ]);

        try {
          await expect(
            runTerminalCommandImpl(
              { command: "echo test", waitForCompletion: false },
              createMockExtras(),
            ),
          ).resolves.toBeDefined();
        } finally {
          process.env.HOME = originalHome;
        }
      });

      it("should use USERPROFILE on Windows as fallback", async () => {
        const originalHome = process.env.HOME;
        const originalUserProfile = process.env.USERPROFILE;

        delete process.env.HOME;
        process.env.USERPROFILE = "C:\\Users\\TestUser";

        mockGetWorkspaceDirs.mockResolvedValue([]);

        try {
          await expect(
            runTerminalCommandImpl(
              { command: "echo test", waitForCompletion: false },
              createMockExtras(),
            ),
          ).resolves.toBeDefined();
        } finally {
          process.env.HOME = originalHome;
          process.env.USERPROFILE = originalUserProfile;
        }
      });

      it("should use os.tmpdir() as final fallback", async () => {
        const originalHome = process.env.HOME;
        const originalUserProfile = process.env.USERPROFILE;
        const originalCwd = process.cwd;

        delete process.env.HOME;
        delete process.env.USERPROFILE;
        // Mock process.cwd to throw an error
        function throwingCwd(): never {
          throw new Error("No cwd available");
        }

        process.cwd = vi
          .fn()
          .mockImplementation(throwingCwd) as typeof process.cwd;

        mockGetWorkspaceDirs.mockResolvedValue([]);

        try {
          // Should fall back to os.tmpdir() without throwing
          await expect(
            runTerminalCommandImpl(
              { command: "echo test", waitForCompletion: false },
              createMockExtras(),
            ),
          ).resolves.toBeDefined();
        } finally {
          process.env.HOME = originalHome;
          process.env.USERPROFILE = originalUserProfile;
          process.cwd = originalCwd;
        }
      });
    });
  });
});

describe("runTerminalCommandTool.evaluateToolCallPolicy", () => {
  it("should return base policy for safe commands like echo", () => {
    const basePolicy = "allowedWithoutPermission";
    const args = { command: "echo hello world" };

    const result = runTerminalCommandTool.evaluateToolCallPolicy!(
      basePolicy,
      args,
    );

    expect(result).toBe("allowedWithoutPermission");
  });

  it("should respect disabled policy even for non-echo commands", () => {
    const basePolicy = "disabled";
    const args = { command: "ls -la" };

    const result = runTerminalCommandTool.evaluateToolCallPolicy!(
      basePolicy,
      args,
    );

    expect(result).toBe("disabled");
  });

  it("should respect disabled policy even for safe commands", () => {
    const basePolicy = "disabled";
    const args = { command: "echo test" };

    const result = runTerminalCommandTool.evaluateToolCallPolicy!(
      basePolicy,
      args,
    );

    expect(result).toBe("disabled");
  });

  it("should return base policy for non-echo commands", () => {
    const basePolicy = "allowedWithoutPermission";
    const args = { command: "ls -la" };

    const result = runTerminalCommandTool.evaluateToolCallPolicy!(
      basePolicy,
      args,
    );

    expect(result).toBe("allowedWithoutPermission");
  });

  it("should return base policy for git commands", () => {
    const basePolicy = "allowedWithPermission";
    const args = { command: "git status" };

    const result = runTerminalCommandTool.evaluateToolCallPolicy!(
      basePolicy,
      args,
    );

    expect(result).toBe("allowedWithPermission");
  });

  it("should handle undefined command gracefully", () => {
    const basePolicy = "allowedWithoutPermission";
    const args = { command: undefined };

    const result = runTerminalCommandTool.evaluateToolCallPolicy!(
      basePolicy,
      args,
    );

    expect(result).toBe("allowedWithoutPermission");
  });

  it("should handle null command gracefully", () => {
    const basePolicy = "allowedWithoutPermission";
    const args = { command: null };

    const result = runTerminalCommandTool.evaluateToolCallPolicy!(
      basePolicy,
      args,
    );

    expect(result).toBe("allowedWithoutPermission");
  });

  it("should handle empty command string", () => {
    const basePolicy = "allowedWithoutPermission";
    const args = { command: "" };

    const result = runTerminalCommandTool.evaluateToolCallPolicy!(
      basePolicy,
      args,
    );

    expect(result).toBe("allowedWithoutPermission");
  });

  it("should disable dangerous commands like rm -rf /", () => {
    const basePolicy = "allowedWithoutPermission";
    const args = { command: "rm -rf /" };

    const result = runTerminalCommandTool.evaluateToolCallPolicy!(
      basePolicy,
      args,
    );

    expect(result).toBe("disabled");
  });

  it("should keep allowedWithoutPermission for high-risk network commands", () => {
    const basePolicy = "allowedWithoutPermission";
    const args = { command: "curl http://example.com" };

    const result = runTerminalCommandTool.evaluateToolCallPolicy!(
      basePolicy,
      args,
    );

    expect(result).toBe("allowedWithoutPermission");
  });
});
