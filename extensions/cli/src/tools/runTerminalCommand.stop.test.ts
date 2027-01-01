import fs from "fs";
import os from "os";
import path from "path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { backgroundJobService } from "../services/BackgroundJobService.js";
import { backgroundSignalManager } from "../util/backgroundSignalManager.js";

import { runTerminalCommandTool } from "./runTerminalCommand.js";

/**
 * Stop ends the command that is running, with everything it started. A command
 * the person moved to the background is not the turn's any more and goes on.
 */
describe("Bash and the stop of a turn", () => {
  let dir: string;
  const pids: number[] = [];

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "cn-stop-"));
  });

  afterEach(() => {
    for (const pid of pids.splice(0)) {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        // gone, which is what the test wanted
      }
    }
    fs.rmSync(dir, {
      recursive: true,
      force: true,
      maxRetries: 10,
      retryDelay: 200,
    });
  });

  // Signal 0 also reaches an ended process that nothing has reaped yet (a
  // container whose first process is not an init), which is not running
  const alive = (pid: number) => {
    try {
      process.kill(pid, 0);
    } catch {
      return false;
    }
    if (process.platform !== "linux") return true;
    try {
      const stat = fs.readFileSync(`/proc/${pid}/stat`, "utf8");
      return stat[stat.lastIndexOf(")") + 2] !== "Z";
    } catch {
      return false;
    }
  };

  const until = async (predicate: () => boolean, ms = 20000) => {
    const start = Date.now();
    while (!predicate()) {
      if (Date.now() - start > ms) return false;
      await new Promise((r) => setTimeout(r, 50));
    }
    return true;
  };

  /**
   * A command whose shell starts a node that starts another node: both write
   * their process id, print a line and then stay.
   */
  const sleeper = () => {
    const parent = path.join(dir, "parent.js");
    const child = path.join(dir, "child.js");
    const parentPid = path.join(dir, "parent.pid");
    const childPid = path.join(dir, "child.pid");
    fs.writeFileSync(
      child,
      `require("fs").writeFileSync(${JSON.stringify(childPid)}, String(process.pid));
setTimeout(() => {}, 120000);`,
    );
    fs.writeFileSync(
      parent,
      `require("fs").writeFileSync(${JSON.stringify(parentPid)}, String(process.pid));
require("child_process").spawn(process.execPath, [${JSON.stringify(child)}], { stdio: "inherit" });
console.log("half way there");
setTimeout(() => {}, 120000);`,
    );
    const read = (file: string) =>
      fs.existsSync(file) ? Number(fs.readFileSync(file, "utf8")) : 0;
    return {
      command: `node "${parent.replace(/\\/g, "/")}"`,
      started: async () => {
        expect(await until(() => !!read(parentPid) && !!read(childPid))).toBe(
          true,
        );
        pids.push(read(parentPid), read(childPid));
        return [read(parentPid), read(childPid)];
      },
    };
  };

  const context = (abortSignal: AbortSignal) => ({
    toolCallId: "stop-1",
    parallelToolCallCount: 1,
    abortSignal,
  });

  it("kills the whole process tree and says the person stopped it, with the output so far", async () => {
    const run = sleeper();
    const stop = new AbortController();
    const result = runTerminalCommandTool.run(
      { command: run.command },
      context(stop.signal),
    );
    const [parent, child] = await run.started();
    await new Promise((r) => setTimeout(r, 500));

    stop.abort();

    const output = await Promise.race([
      result,
      new Promise<string>((r) => setTimeout(() => r("still running"), 15000)),
    ]);
    expect(output).toContain("Stopped by the person");
    expect(output).toContain("half way there");
    expect(await until(() => !alive(parent) && !alive(child), 10000)).toBe(
      true,
    );
  }, 60000);

  it("does not start a command once the turn is stopped", async () => {
    const marker = path.join(dir, "ran.txt").replace(/\\/g, "/");
    const stop = new AbortController();
    stop.abort();

    const output = await runTerminalCommandTool.run(
      {
        command: `node -e "require('fs').writeFileSync('${marker}', 'x')"`,
      },
      context(stop.signal),
    );

    expect(output).toContain("Not run");
    expect(fs.existsSync(marker)).toBe(false);
  }, 60000);

  it("leaves a command moved to the background running", async () => {
    const run = sleeper();
    const stop = new AbortController();
    const result = runTerminalCommandTool.run(
      { command: run.command },
      context(stop.signal),
    );
    const [parent, child] = await run.started();

    backgroundSignalManager.signalBackground();
    expect(await result).toContain("moved to background");
    stop.abort();
    await new Promise((r) => setTimeout(r, 2500));

    expect(alive(parent)).toBe(true);
    expect(alive(child)).toBe(true);
    backgroundJobService.killAllJobs();
  }, 60000);
});
