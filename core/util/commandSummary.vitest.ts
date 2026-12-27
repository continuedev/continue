import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { RunawayReason } from "./commandOutputBuffer";
import {
  clearCommandsForTests,
  finishCommand,
  markBackground,
  onCommandChange,
  recordOutput,
  registerCommand,
  setCommandOutputFolderForTests,
} from "./commandOutputStore";
import { endedCommands, endedCommandOf, summaryOf } from "./commandSummary";
import {
  readCommandOutputImpl,
  stopCommandRecord,
} from "../tools/implementations/commandOutputTools";

let folder: string;
beforeEach(() => {
  folder = fs.mkdtempSync(path.join(os.tmpdir(), "cmd-summary-"));
  setCommandOutputFolderForTests(folder);
  clearCommandsForTests();
});
afterEach(() => {
  clearCommandsForTests();
  fs.rmSync(folder, { recursive: true, force: true });
});

function bg(command = "npm test", toolCallId = "call_1") {
  return registerCommand({ toolCallId, command, background: true, now: 1000 });
}

describe("command events", () => {
  it("tells listeners when a command starts, ends and moves to the background", () => {
    const seen: string[] = [];
    const off = onCommandChange((change, r) => seen.push(`${change}:${r.id}`));
    const r = registerCommand({ toolCallId: "c", command: "ls" });
    markBackground(r);
    markBackground(r); // already: no second event
    finishCommand(r, 0);
    off();
    finishCommand(registerCommand({ toolCallId: "d", command: "x" }), 0);
    expect(seen).toEqual(["started:cmd-1", "changed:cmd-1", "ended:cmd-1"]);
  });

  it("does not let a failing listener stop the command's end", () => {
    onCommandChange(() => {
      throw new Error("boom");
    });
    const r = registerCommand({ toolCallId: "c", command: "ls" });
    finishCommand(r, 0);
    expect(r.endedAt).toBeDefined();
  });
});

describe("endedCommandOf", () => {
  it("gives the exit code, how long it ran and the last lines", () => {
    const r = bg();
    recordOutput(r, "one\ntwo\nFAIL here\n", 18, 1500);
    finishCommand(r, 1, 126_000);
    const e = endedCommandOf(r);
    expect(e).toMatchObject({
      key: "call_1",
      id: "cmd-1",
      command: "npm test",
      kind: "exited",
      exitCode: 1,
      ranMs: 125_000,
      tail: ["one", "two", "FAIL here"],
      moreLines: 0,
      readWith: "read_command_output",
    });
  });

  it("bounds a chatty command: the last 10 lines and a count of the rest", () => {
    const r = bg();
    const text = Array.from({ length: 5000 }, (_, i) => `line ${i}`).join("\n");
    recordOutput(r, text + "\n", text.length, 1500);
    finishCommand(r, 0, 2000);
    const e = endedCommandOf(r);
    expect(e.tail).toHaveLength(10);
    expect(e.tail.at(-1)).toBe("line 4999");
    expect(e.moreLines).toBe(5000 - 10);
  });

  it("strips colour codes and scrubs secrets from the lines and the command", () => {
    const secret = "ghp_" + "aB3dE6gH9jK2mN5pQ8sT1vW4yZ7bC0eF3hJ6";
    const r = bg(`deploy --key ${secret}`);
    recordOutput(r, `\u001b[31mfailed\u001b[0m key ${secret}\n`, 60, 1500);
    finishCommand(r, 1, 2000);
    const e = endedCommandOf(r);
    expect(e.tail[0]).not.toContain("\u001b");
    expect(e.tail[0]).not.toContain(secret);
    expect(e.command).not.toContain(secret);
  });

  it("names each way it ended", () => {
    const stopped = bg("a", "c1");
    stopped.stoppedFor = "stopped";
    stopped.stoppedBy = "person";
    finishCommand(stopped, null, 2000, { signal: "SIGTERM" });
    expect(endedCommandOf(stopped).kind).toBe("stopped-by-person");

    const byAgent = bg("a", "c2");
    byAgent.stoppedFor = "stopped";
    byAgent.stoppedBy = "agent";
    finishCommand(byAgent, null, 2000);
    expect(endedCommandOf(byAgent).kind).toBe("stopped-by-agent");

    const runaway = bg("a", "c3");
    runaway.stoppedFor = RunawayReason.Flood;
    finishCommand(runaway, null, 2000);
    const rw = endedCommandOf(runaway);
    expect(rw.kind).toBe("runaway");
    expect(rw.message).toBeTruthy();

    const timed = bg("a", "c4");
    finishCommand(timed, null, 2000, { timedOut: true });
    expect(endedCommandOf(timed).kind).toBe("timed-out");

    const sig = bg("a", "c5");
    finishCommand(sig, null, 2000, { signal: "SIGKILL" });
    expect(endedCommandOf(sig)).toMatchObject({
      kind: "signal",
      signal: "SIGKILL",
    });

    const failed = bg("a", "c6");
    finishCommand(failed, null, 2000, { error: "spawn bash ENOENT" });
    expect(endedCommandOf(failed)).toMatchObject({
      kind: "failed-to-start",
      message: "spawn bash ENOENT",
    });
  });
});

describe("endedCommands for a session", () => {
  it("lists only this session's ended background commands the agent has not seen", () => {
    const mine = bg("mine", "call_mine");
    const theirs = bg("theirs", "call_theirs");
    const fg = registerCommand({ toolCallId: "call_fg", command: "fg" });
    const running = bg("running", "call_run");
    const seen = bg("seen", "call_seen");
    for (const r of [mine, theirs, fg, seen]) finishCommand(r, 0, 2000);
    seen.seenByAgent = true;
    const own = new Set(["call_mine", "call_fg", "call_run", "call_seen"]);
    expect(endedCommands(own, undefined).map((e) => e.key)).toEqual([
      "call_mine",
    ]);
    expect(running.endedAt).toBeUndefined();
  });

  it("does not tell the agent what its own read_command_output already showed", async () => {
    const r = bg("x", "call_x");
    finishCommand(r, 0, 2000);
    expect(endedCommands(new Set(["call_x"]), undefined)).toHaveLength(1);
    await readCommandOutputImpl({ id: r.id }, {} as never);
    expect(endedCommands(new Set(["call_x"]), undefined)).toHaveLength(0);
  });

  it("does not tell the agent what its own stop_command showed, but does tell it of a stop by the person", async () => {
    const child = Object.assign(new EventEmitter(), {
      pid: undefined,
      kill: vi.fn(),
    });
    const r = registerCommand({
      toolCallId: "call_p",
      command: "serve",
      background: true,
      process: child as never,
    });
    const stopping = stopCommandRecord(r, "person");
    child.emit("close", null);
    await stopping;
    expect(r.stoppedBy).toBe("person");
    finishCommand(r, null, 3000, { signal: "SIGTERM" });
    expect(endedCommands(new Set(["call_p"]), undefined)[0].kind).toBe(
      "stopped-by-person",
    );
  });
});

describe("summaryOf", () => {
  it("is a list row: state, last line, running time", () => {
    const r = bg("npm run dev");
    recordOutput(r, "ready\nlistening on 3000\n", 24, 1500);
    expect(summaryOf(r, 4000)).toMatchObject({
      id: "cmd-1",
      toolCallId: "call_1",
      command: "npm run dev",
      state: "running",
      lastLine: "listening on 3000",
      startedAt: 1000,
      background: true,
    });
    finishCommand(r, 2, 6000);
    expect(summaryOf(r, 9000)).toMatchObject({
      state: "exited",
      exitCode: 2,
      endedAt: 6000,
    });
  });
});
