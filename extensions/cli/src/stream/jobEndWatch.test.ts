import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const notifyPerson = vi.hoisted(() => vi.fn());
const fireNotification = vi.hoisted(() => vi.fn(async () => ({})));
vi.mock("../notify/attention.js", () => ({ notifyPerson }));
vi.mock("../hooks/fireHook.js", () => ({ fireNotification }));

import { BackgroundJobService } from "../services/BackgroundJobService.js";

import {
  handleJobEnded,
  mainTurnRunning,
  noteMainTurn,
  onWakeRequested,
  startJobEndWatch,
} from "./jobEndWatch.js";

let service: BackgroundJobService;
const addLine = vi.fn();
let wake = false;
const deps = () => ({ wake: () => wake, addLine, sessionId: () => "s1" });

function end(command = "npm test --secret=abc", code = 1) {
  const job = service.createJob(command)!;
  job.status = "running";
  service.completeJob(job.id, code);
  return job;
}

beforeEach(() => {
  service = new BackgroundJobService();
  service.sessionId = () => "s1";
  addLine.mockClear();
  notifyPerson.mockClear();
  fireNotification.mockClear();
  wake = false;
});
afterEach(() => {
  while (mainTurnRunning()) noteMainTurn(false);
});

describe("when a background job ends", () => {
  it("hands the bell the command and how it ended (the notice itself keeps only the name)", () => {
    const stop = startJobEndWatch(service, deps());
    end();
    stop();
    expect(notifyPerson).toHaveBeenCalledTimes(1);
    const event = notifyPerson.mock.calls[0][0];
    expect(event.kind).toBe("command-ended");
    expect(event.name).toContain("npm test");
    expect(event.state).toBe("finished (exit 1)");
  });

  it("fires the Notification hook with a name and a state, not the arguments", () => {
    const stop = startJobEndWatch(service, deps());
    end();
    stop();
    expect(fireNotification).toHaveBeenCalledWith(
      "Background command ended: npm finished (exit 1)",
      "background_command_ended",
      "Background command ended",
    );
  });

  it("with the agent idle, shows a line and starts no turn by default", () => {
    const woke = vi.fn();
    const off = onWakeRequested(woke);
    const stop = startJobEndWatch(service, deps());
    end("npm test");
    stop();
    off();
    expect(addLine).toHaveBeenCalledWith(
      "npm test finished (exit 1). The agent is told at your next message.",
    );
    expect(woke).not.toHaveBeenCalled();
  });

  it("with the setting on, wakes the agent instead of showing the line", () => {
    wake = true;
    const woke = vi.fn();
    const off = onWakeRequested(woke);
    const stop = startJobEndWatch(service, deps());
    end("npm test");
    stop();
    off();
    expect(woke).toHaveBeenCalledTimes(1);
    expect(addLine).not.toHaveBeenCalled();
  });

  it("while a turn runs, shows no line (the agent gets it at its next request)", () => {
    noteMainTurn(true);
    const stop = startJobEndWatch(service, deps());
    end();
    stop();
    expect(addLine).not.toHaveBeenCalled();
    expect(notifyPerson).toHaveBeenCalledTimes(1);
  });

  it("ignores a job of another session", () => {
    const job = end();
    job.sessionId = "s2";
    notifyPerson.mockClear();
    handleJobEnded(job, deps());
    expect(notifyPerson).not.toHaveBeenCalled();
    expect(addLine).not.toHaveBeenCalled();
  });
});
