import { execFileSync } from "child_process";
import { EventEmitter } from "events";
import fs from "fs";
import os from "os";
import path from "path";
import { PassThrough } from "stream";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { backgroundJobService } from "../services/BackgroundJobService.js";
import { backgroundSignalManager } from "../util/backgroundSignalManager.js";

import { runTerminalCommandTool } from "./runTerminalCommand.js";
import * as stop from "./stopCommand.js";

/** What Stop says, and does not do, when the command's end is in question. */

const fake = vi.hoisted(() => ({ child: undefined as any }));

vi.mock("core/util/commandSpawn.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("core/util/commandSpawn.js")>();
  return {
    ...actual,
    spawnAgentCommand: (
      ...args: Parameters<typeof actual.spawnAgentCommand>
    ) =>
      fake.child
        ? Promise.resolve(fake.child)
        : actual.spawnAgentCommand(...args),
  };
});

const fakeChild = () =>
  Object.assign(new EventEmitter(), {
    pid: 999999999,
    exitCode: null as number | null,
    signalCode: null as NodeJS.Signals | null,
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    kill: vi.fn(),
    unref: vi.fn(),
  });

const context = (abortSignal: AbortSignal) => ({
  toolCallId: "stop-2",
  parallelToolCallCount: 1,
  abortSignal,
});

const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));

describe("Bash: how a stop ends", () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "cn-stop2-"));
  });

  afterEach(() => {
    fake.child = undefined;
    vi.restoreAllMocks();
    fs.rmSync(dir, {
      recursive: true,
      force: true,
      maxRetries: 10,
      retryDelay: 200,
    });
  });

  it("does not say the command ended when that cannot be confirmed", async () => {
    // A process that never closes its pipes and that nothing can find
    fake.child = fakeChild();
    const abort = new AbortController();
    const result = runTerminalCommandTool.run(
      { command: "node job.js" },
      context(abort.signal),
    );
    await tick();
    abort.abort();

    const output = await result;
    expect(output).toContain("may still be running");
    expect(output).not.toContain("It did not complete");
  }, 30000);

  it.each([
    ["container", "docker", "docker kill"],
    ["wsl", "wsl.exe", "kill <pid>"],
  ] as const)(
    "never claims a %s command ended",
    async (kind, executable, how) => {
      const child = fakeChild();
      const outcome = stop.stopCommandTree(child as any, kind);
      child.exitCode = 1;
      child.emit("exit", 1, null);
      child.emit("close", 1, null);

      const result = await outcome;
      expect(result.confirmed).toBe(false);
      const text = stop.stoppedResult("", result, { kind, executable });
      expect(text).toContain("may still be running");
      expect(text).toContain(how);
    },
    30000,
  );

  it("reports a command whose shell had exited as it ended, signalling nothing", async () => {
    const child = (fake.child = fakeChild());
    const stopTree = vi.spyOn(stop, "stopCommandTree");
    const abort = new AbortController();
    const result = runTerminalCommandTool.run(
      { command: "git push" },
      context(abort.signal),
    );
    await tick();
    child.stdout.write("pushed\n");
    await tick();
    child.exitCode = 0;
    child.emit("exit", 0, null);
    abort.abort();

    expect(await result).toContain("pushed");
    expect(stopTree).not.toHaveBeenCalled();
  }, 30000);

  it("keeps what is printed after the shell exits while it is being stopped", async () => {
    const child = (fake.child = fakeChild());
    let finishStop = () => {};
    vi.spyOn(stop, "stopCommandTree").mockReturnValue(
      new Promise((resolve) => {
        finishStop = () => resolve({ confirmed: true, survivors: [] });
      }),
    );
    const abort = new AbortController();
    const result = runTerminalCommandTool.run(
      { command: "node server.js" },
      context(abort.signal),
    );
    await tick();
    abort.abort();
    child.signalCode = "SIGTERM";
    child.emit("exit", null, "SIGTERM");
    await tick(300);
    child.stdout.write("closing connections\n");
    await tick();
    finishStop();

    expect(await result).toContain("closing connections");
  }, 30000);

  it("stays stoppable when the move to the background is refused", async () => {
    const child = (fake.child = fakeChild());
    vi.spyOn(backgroundJobService, "createJobWithProcess").mockReturnValue(
      null,
    );
    vi.spyOn(stop, "stopCommandTree").mockResolvedValue({
      confirmed: true,
      survivors: [],
    });
    const abort = new AbortController();
    const result = runTerminalCommandTool.run(
      { command: "node sixth.js" },
      context(abort.signal),
    );
    await tick();
    backgroundSignalManager.signalBackground();
    child.stdout.write("still here\n");
    await tick();
    abort.abort();

    const output = await result;
    expect(output).toContain("Stopped by the person");
    expect(output).toContain("still here");
    // The key did something the person and the model can see
    expect(output).toContain("Not moved to the background");
    expect(output).toContain("/jobs");
  }, 30000);

  // Its own session would take the terminal away: no /dev/tty, and no Ctrl+C
  it.skipIf(process.platform === "win32")(
    "runs the command in the CLI's process group",
    async () => {
      const group = (pid: string) =>
        execFileSync("ps", ["-o", "pgid=", "-p", pid]).toString().trim();
      const output = await runTerminalCommandTool.run(
        { command: "ps -o pgid= -p $$" },
        context(new AbortController().signal),
      );
      expect(output.trim()).toBe(group(String(process.pid)));
    },
    30000,
  );
});
