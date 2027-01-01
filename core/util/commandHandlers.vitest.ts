import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  clearCommandsForTests,
  finishCommand,
  recordOutput,
  registerCommand,
  setCommandOutputFolderForTests,
} from "./commandOutputStore";
import {
  commandOutputOf,
  commandsEndNotices,
  commandsList,
  stopCommandById,
  watchCommands,
} from "./commandHandlers";
import { subagentStoreId } from "./web/contentStoreIds";
import { readCommandOutputImpl } from "../tools/implementations/commandOutputTools";

let folder: string;
beforeEach(() => {
  folder = fs.mkdtempSync(path.join(os.tmpdir(), "cmd-handlers-"));
  setCommandOutputFolderForTests(folder);
  clearCommandsForTests();
});
afterEach(() => {
  vi.useRealTimers();
  clearCommandsForTests();
  fs.rmSync(folder, { recursive: true, force: true });
});

describe("commandsEndNotices", () => {
  it("answers with the ended commands of the session and the ids core still knows", () => {
    const a = registerCommand({
      toolCallId: "call_a",
      command: "a",
      background: true,
    });
    registerCommand({ toolCallId: "call_b", command: "b", background: true });
    finishCommand(a, 0);
    const answer = commandsEndNotices(undefined, [
      "call_a",
      "call_b",
      "call_gone",
    ]);
    expect(answer.ended.map((e) => e.key)).toEqual(["call_a"]);
    expect(answer.known.sort()).toEqual(["call_a", "call_b"]);
  });
});

describe("commandOutputOf", () => {
  it("gives the last lines, plain and scrubbed, and says how many are not shown", () => {
    const r = registerCommand({ toolCallId: "c", command: "x" });
    recordOutput(
      r,
      Array.from({ length: 300 }, (_, i) => `\u001b[1mrow ${i}\u001b[0m`).join(
        "\n",
      ) + "\n",
      3000,
    );
    const out = commandOutputOf(undefined, r.id, 100)!;
    expect(out.lines).toHaveLength(100);
    expect(out.lines[99]).toBe("row 299");
    expect(out.moreLines).toBe(200);
    expect(commandOutputOf(undefined, "cmd-99")).toBeUndefined();
  });
});

describe("stopCommandById", () => {
  it("stops a running command as the person and says whether it was running", async () => {
    const child = Object.assign(new EventEmitter(), { kill: vi.fn() });
    const r = registerCommand({
      toolCallId: "c",
      command: "serve",
      background: true,
      process: child as never,
    });
    const p = stopCommandById(undefined, r.id);
    child.emit("close", null);
    expect(await p).toEqual({ stopped: true });
    expect(r.stoppedBy).toBe("person");
    finishCommand(r, null, undefined, { signal: "SIGTERM" });
    expect(await stopCommandById(undefined, r.id)).toEqual({ stopped: false });
    expect(await stopCommandById(undefined, "cmd-404")).toEqual({
      stopped: false,
    });
  });
});

describe("watchCommands", () => {
  it("tells the webview at once, then at most four times a second", () => {
    vi.useFakeTimers();
    const send = vi.fn();
    const off = watchCommands(send);
    const r = registerCommand({ toolCallId: "c", command: "x" });
    expect(send).toHaveBeenCalledTimes(1);
    for (let i = 0; i < 20; i++)
      registerCommand({ toolCallId: `c${i}`, command: "y" });
    expect(send).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(300);
    expect(send).toHaveBeenCalledTimes(2);
    finishCommand(r, 0);
    vi.advanceTimersByTime(1000);
    expect(send).toHaveBeenCalledTimes(3);
    off();
    registerCommand({ toolCallId: "z", command: "z" });
    vi.advanceTimersByTime(1000);
    expect(send).toHaveBeenCalledTimes(3);
  });
});

describe("two sessions in one window", () => {
  function twoSessions() {
    const child = Object.assign(new EventEmitter(), { kill: vi.fn() });
    const a = registerCommand({
      toolCallId: "call_a",
      sessionId: "A",
      command: "serve-a",
      background: true,
      process: child as never,
    });
    const b = registerCommand({
      toolCallId: "call_b",
      sessionId: "B",
      command: "serve-b",
      background: true,
    });
    recordOutput(a, "secret of A\n", 12);
    return { a, b, child };
  }

  it("lists only the asking session's commands", () => {
    twoSessions();
    expect(commandsList("B").map((c) => c.command)).toEqual(["serve-b"]);
    expect(commandsList("C")).toEqual([]);
  });

  it("does not stop another session's command, and names none", async () => {
    const { a, child } = twoSessions();
    expect(await stopCommandById("B", a.id)).toEqual({ stopped: false });
    expect(child.kill).not.toHaveBeenCalled();
    expect(a.stoppedFor).toBeUndefined();
    expect(a.endedAt).toBeUndefined();
  });

  it("gives no output of another session's command", () => {
    const { a } = twoSessions();
    expect(commandOutputOf("B", a.id)).toBeUndefined();
    expect(commandOutputOf("A", a.id)?.lines).toEqual(["secret of A"]);
  });

  it("lists, shows and stops a subagent command from the parent session", async () => {
    const child = Object.assign(new EventEmitter(), { kill: vi.fn() });
    const run = subagentStoreId("parent", "run-1");
    const r = registerCommand({
      toolCallId: "call_sub",
      sessionId: run,
      command: "sleep 600",
      background: true,
      process: child as never,
    });
    recordOutput(r, "still going\n", 12);
    expect(commandsList("parent").map((c) => c.command)).toEqual(["sleep 600"]);
    expect(commandsList(run).map((c) => c.command)).toEqual(["sleep 600"]);
    expect(commandsList("other")).toEqual([]);
    expect(commandOutputOf("parent", r.id)?.lines).toEqual(["still going"]);
    expect(commandOutputOf("other", r.id)).toBeUndefined();
    const stopping = stopCommandById("parent", r.id);
    child.emit("close", null);
    expect(await stopping).toEqual({ stopped: true });
    expect(r.stoppedBy).toBe("person");
  });

  it("tells a session nothing of another's endings, even given its call ids", () => {
    const { a } = twoSessions();
    finishCommand(a, 0);
    expect(commandsEndNotices("B", ["call_a", "call_b"])).toEqual({
      ended: [],
      known: ["call_b"],
    });
    expect(commandsEndNotices("A", ["call_a"]).ended).toHaveLength(1);
  });

  it("reports only the newest command of a reused tool call id", () => {
    const first = registerCommand({
      toolCallId: "call_0",
      command: "old",
      background: true,
    });
    finishCommand(first, 0);
    const second = registerCommand({
      toolCallId: "call_0",
      command: "new",
      background: true,
    });
    expect(commandsEndNotices(undefined, ["call_0"]).ended).toEqual([]);
    finishCommand(second, 1);
    expect(
      commandsEndNotices(undefined, ["call_0"]).ended.map((e) => e.command),
    ).toEqual(["new"]);
  });
});

describe("an ended command whose record was dropped for room", () => {
  const endOthers = () => {
    for (let i = 0; i < 60; i++) {
      finishCommand(
        registerCommand({
          toolCallId: `o${i}`,
          command: "o",
          sessionId: "other",
        }),
        0,
      );
    }
  };

  it("is still told how it ended, to its own session only", () => {
    const a = registerCommand({
      toolCallId: "call_a",
      sessionId: "s1",
      command: "npm test",
      background: true,
    });
    recordOutput(a, "1 failed\n", 9);
    finishCommand(a, 1);
    endOthers();
    const answer = commandsEndNotices("s1", ["call_a"]);
    expect(answer.ended).toMatchObject([
      {
        key: "call_a",
        kind: "exited",
        exitCode: 1,
        tail: ["1 failed"],
        // the full output went with the record: nothing left to point at
        moreLines: 0,
      },
    ]);
    expect(answer.known).toEqual(["call_a"]);
    expect(commandsEndNotices("s2", ["call_a"])).toEqual({
      ended: [],
      known: [],
    });
  });

  it("one the agent had read stays dropped", () => {
    const a = registerCommand({
      toolCallId: "call_a",
      sessionId: "s1",
      command: "x",
      background: true,
    });
    finishCommand(a, 1);
    a.seenByAgent = true;
    endOthers();
    expect(commandsEndNotices("s1", ["call_a"]).ended).toEqual([]);
  });
});

describe("read_command_output marks an end as seen only when it says it", () => {
  const read = async (args: object) =>
    (await readCommandOutputImpl(args, {} as never))[0].content;

  it("not when the grep pattern does not compile", async () => {
    const r = registerCommand({
      toolCallId: "c",
      command: "x",
      background: true,
    });
    finishCommand(r, 1);
    expect(await read({ id: r.id, grep: "[" })).toContain("not a valid");
    expect(r.seenByAgent).toBeFalsy();
    expect(await read({ id: r.id, grep: "nothing" })).toContain(
      "exited with code 1",
    );
    expect(r.seenByAgent).toBe(true);
  });

  it("keeps the state line when a long output is cut", async () => {
    const r = registerCommand({ toolCallId: "c", command: "x" });
    const line = `${"y".repeat(500)}\n`;
    for (let i = 0; i < 100; i++) recordOutput(r, line, line.length);
    finishCommand(r, 1);
    const text = await read({ id: r.id });
    expect(text.startsWith(`${r.id}: \`x\` exited with code 1`)).toBe(true);
    expect(text).toContain("cut to the last 30,000 characters");
  });
});
