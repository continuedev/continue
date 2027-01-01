import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  clearCommandsForTests,
  registerCommand,
  setWindowTagForTests,
} from "./commandOutputStore";
import {
  clearAllBackgroundProcesses,
  killSessionCommands,
  killTerminalProcess,
  markProcessStartedInBackground,
} from "./processTerminalStates";
import { subagentStoreId } from "./web/contentStoreIds";

function fakeProcess() {
  const child = new EventEmitter() as EventEmitter & {
    kill: (signal?: string) => boolean;
    killed: boolean;
    exitCode: number | null;
    signalCode: string | null;
  };
  child.killed = false;
  child.exitCode = null;
  child.signalCode = null;
  child.kill = vi.fn(() => {
    child.killed = true;
    return true;
  });
  return child;
}

beforeEach(() => {
  clearCommandsForTests();
  setWindowTagForTests("");
  clearAllBackgroundProcesses();
});

afterEach(() => {
  clearCommandsForTests();
  clearAllBackgroundProcesses();
});

describe("killSessionCommands", () => {
  it("kills a subagent background command when the parent session is stopped", async () => {
    const child = fakeProcess();
    const run = subagentStoreId("parent", "run-1");
    registerCommand({
      toolCallId: "call_sub",
      sessionId: run,
      command: "sleep 600",
      process: child as never,
      background: true,
    });
    markProcessStartedInBackground("call_sub", child as never);

    expect(await killSessionCommands("parent")).toEqual(["call_sub"]);
    expect(child.kill).toHaveBeenCalled();
  });

  it("does not kill another session's command", async () => {
    const child = fakeProcess();
    registerCommand({
      toolCallId: "call_other",
      sessionId: "other",
      command: "sleep 600",
      process: child as never,
      background: true,
    });
    markProcessStartedInBackground("call_other", child as never);

    expect(await killSessionCommands("parent")).toEqual([]);
    expect(child.kill).not.toHaveBeenCalled();
  });
});

describe("killTerminalProcess", () => {
  it("kills a command that is only on the command store", async () => {
    const child = fakeProcess();
    registerCommand({
      toolCallId: "call_store",
      sessionId: "s1",
      command: "sleep 600",
      process: child as never,
      background: true,
    });

    await killTerminalProcess("call_store");
    expect(child.kill).toHaveBeenCalled();
  });
});
