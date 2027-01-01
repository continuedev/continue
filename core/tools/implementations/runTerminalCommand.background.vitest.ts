import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { IDE, ToolExtras } from "../..";
import { fullText } from "../../util/commandOutputBuffer";
import { findCommand } from "../../util/commandOutputStore";
import {
  isProcessBackgrounded,
  isProcessRunning,
  killTerminalProcess,
  markProcessAsBackgrounded,
} from "../../util/processTerminalStates";
import { runTerminalCommandImpl } from "./runTerminalCommand";

vi.unmock("node:child_process");

describe("runTerminalCommand: move to background", () => {
  const mockGetIdeInfo = vi.fn();
  const mockGetWorkspaceDirs = vi.fn();
  const tempDir = fs.mkdtempSync(
    path.join(os.tmpdir(), "terminal-background-test-"),
  );
  let toolCallId = "bg-call";

  beforeEach(() => {
    vi.resetAllMocks();
    mockGetIdeInfo.mockReturnValue(Promise.resolve({ remoteName: "local" }));
    mockGetWorkspaceDirs.mockReturnValue(
      Promise.resolve([`file://${tempDir}`]),
    );
    toolCallId = `bg-call-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  });

  afterEach(async () => {
    if (isProcessRunning(toolCallId) || isProcessBackgrounded(toolCallId)) {
      await killTerminalProcess(toolCallId);
    }
    const started = Date.now();
    while (Date.now() - started < 5_000) {
      const record = findCommand(toolCallId);
      if (!record || record.endedAt !== undefined) break;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  });

  afterAll(() => {
    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
    } catch {
      // Windows can keep the folder while a killed child is still leaving
    }
  });

  const extras = (): ToolExtras =>
    ({
      ide: {
        getIdeInfo: mockGetIdeInfo,
        getWorkspaceDirs: mockGetWorkspaceDirs,
        runCommand: vi.fn(),
        getIdeSettings: vi.fn(),
        getDiff: vi.fn(),
        getClipboardContent: vi.fn(),
        isTelemetryEnabled: vi.fn(),
        readFile: vi.fn(),
        writeFile: vi.fn(),
        renameFile: vi.fn(),
        deleteFile: vi.fn(),
        globFiles: vi.fn(),
        ls: vi.fn(),
      } as unknown as IDE,
      llm: {} as never,
      fetch: vi.fn() as never,
      tool: {} as never,
      toolCallId,
      onPartialOutput: vi.fn(),
    }) as unknown as ToolExtras;

  async function waitUntilRunning() {
    const started = Date.now();
    while (!isProcessRunning(toolCallId)) {
      if (Date.now() - started > 15_000) {
        throw new Error("command did not start");
      }
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }

  it("resolves the tool promise while the process is still running", async () => {
    const command = `node -e "console.log('bg-ready'); setInterval(() => {}, 1000)"`;
    const pending = runTerminalCommandImpl(
      { command, waitForCompletion: true },
      extras(),
    );

    await waitUntilRunning();
    const outputStarted = Date.now();
    while (Date.now() - outputStarted < 15_000) {
      const record = findCommand(toolCallId);
      if (record && (fullText(record.capture) ?? "").includes("bg-ready")) {
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }

    markProcessAsBackgrounded(toolCallId);

    const result = await pending;
    expect(result).toHaveLength(1);
    expect(result[0].status).toMatch(/moved to background/);
    expect(result[0].content).toMatch(/read_command_output/);
    expect(result[0].content).toMatch(/stop_command/);
    expect(result[0].content).toContain("bg-ready");

    expect(isProcessRunning(toolCallId)).toBe(false);
    expect(isProcessBackgrounded(toolCallId)).toBe(true);

    const record = findCommand(result[0].commandOutput!.id!);
    expect(record?.endedAt).toBeUndefined();
    expect(record?.process?.exitCode ?? null).toBeNull();
    expect(record?.background).toBe(true);

    await killTerminalProcess(toolCallId);
  }, 30_000);

  it("registers a waitForCompletion false command as backgrounded", async () => {
    const command = `node -e "setInterval(() => {}, 1000)"`;
    const result = await runTerminalCommandImpl(
      { command, waitForCompletion: false },
      extras(),
    );
    expect(result[0].status).toMatch(/running in the background/);
    expect(isProcessBackgrounded(toolCallId)).toBe(true);
    expect(isProcessRunning(toolCallId)).toBe(false);
    await killTerminalProcess(toolCallId);
  }, 30_000);

  it("drops a finished background command from the background map", async () => {
    const command = `node -e "console.log('bg-done')"`;
    const result = await runTerminalCommandImpl(
      { command, waitForCompletion: false },
      extras(),
    );
    expect(result[0].status).toMatch(/running in the background/);
    const started = Date.now();
    while (isProcessBackgrounded(toolCallId) && Date.now() - started < 15_000) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    expect(isProcessBackgrounded(toolCallId)).toBe(false);
    const record = findCommand(toolCallId);
    expect(record?.endedAt).toBeDefined();
  }, 30_000);

  it("is a no-op when the call has already finished", async () => {
    const result = await runTerminalCommandImpl(
      { command: `node -e "console.log('done')"`, waitForCompletion: true },
      extras(),
    );
    expect(result[0].status).toBe("Command completed");
    expect(() => markProcessAsBackgrounded(toolCallId)).not.toThrow();
    expect(isProcessBackgrounded(toolCallId)).toBe(false);
    expect(isProcessRunning(toolCallId)).toBe(false);
  }, 30_000);
});
