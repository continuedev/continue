import type { ChatHistoryItem } from "core/index.js";
import { isBoundaryReport } from "core/util/boundaryReports.js";
import { beforeEach, describe, expect, it } from "vitest";

import { summaryItem } from "../compaction.js";
import {
  BackgroundJob,
  BackgroundJobService,
} from "../services/BackgroundJobService.js";
import { ChatHistoryService } from "../services/ChatHistoryService.js";

import { endedCommandOfJob, withJobReports } from "./backgroundReports.js";
import { checkpointIndex } from "./checkpoint.js";

const user = (content: string): ChatHistoryItem =>
  ({ message: { role: "user", content }, contextItems: [] }) as ChatHistoryItem;
/** A notice for the person, as ChatHistoryService.addSystemMessage stores it. */
const notice = (content: string): ChatHistoryItem =>
  ({
    message: { role: "system", content },
    contextItems: [],
  }) as ChatHistoryItem;
/**
 * One tool round as ChatHistoryService stores it: the result sits on the
 * assistant item's call state, and no `tool` item is ever made.
 */
function toolRound(
  output: string | undefined,
  name = "Bash",
  args: object = { command: "npm run dev" },
): ChatHistoryItem {
  const history = new ChatHistoryService();
  history.setHistory([]);
  history.addAssistantMessage("", [
    {
      id: "t1",
      type: "function",
      function: { name, arguments: JSON.stringify(args) },
    },
  ]);
  if (output !== undefined) history.addToolResult("t1", output);
  return history.getHistory()[0];
}

let service: BackgroundJobService;
beforeEach(() => {
  service = new BackgroundJobService();
  service.sessionId = () => "s1";
});

function endedJob(
  command = "npm test",
  over: Partial<BackgroundJob> = {},
  code: number | null = 1,
) {
  const job = service.createJob(command)!;
  job.status = "running";
  job.output = over.output ?? "one\ntwo\nFAIL\n";
  service.completeJob(job.id, code);
  Object.assign(job, over);
  return job;
}

const opts = (idle = false) => ({
  jobs: () => service.getAllJobs(),
  sessionId: "s1",
  knows: (id: string) => !!service.getJob(id),
  idle,
});

describe("endedCommandOfJob", () => {
  it("describes the job in the words the editor uses", () => {
    const job = endedJob();
    const e = endedCommandOfJob(job);
    expect(e).toMatchObject({
      key: job.id,
      id: job.id,
      command: "npm test",
      kind: "exited",
      exitCode: 1,
      tail: ["one", "two", "FAIL"],
      moreLines: 0,
      readWith: "CheckBackgroundJob",
    });
  });

  it("bounds a chatty job and scrubs secrets and colour codes", () => {
    const secret = "ghp_" + "aB3dE6gH9jK2mN5pQ8sT1vW4yZ7bC0eF3hJ6";
    const lines = Array.from({ length: 400 }, (_, i) => `row ${i}`);
    lines.push(`\u001b[31mtoken ${secret}\u001b[0m`);
    const e = endedCommandOfJob(endedJob("x", { output: lines.join("\n") }));
    expect(e.tail).toHaveLength(10);
    expect(e.tail.at(-1)).not.toContain(secret);
    expect(e.tail.at(-1)).not.toContain("\u001b");
    expect(e.moreLines).toBe(401 - 10);
  });

  it("names a stop by the person, a signal and a job that did not start", () => {
    const job = service.createJob("serve")!;
    job.status = "running";
    service.cancelJob(job.id);
    expect(endedCommandOfJob(job).kind).toBe("stopped-by-person");
    const sig = endedJob("a", {}, null);
    sig.signal = "SIGKILL";
    expect(endedCommandOfJob(sig)).toMatchObject({
      kind: "signal",
      signal: "SIGKILL",
    });
    const bad = service.createJob("b")!;
    service.failJob(bad.id, "spawn bash ENOENT", true);
    expect(endedCommandOfJob(bad)).toMatchObject({
      kind: "failed-to-start",
      message: "spawn bash ENOENT",
    });
  });
});

describe("withJobReports", () => {
  it("adds a new message after the tool results and edits no earlier one", () => {
    const job = endedJob();
    const before = [user("run it"), toolRound("moved")];
    const snapshot = JSON.stringify(before);
    const after = withJobReports(before, opts())!;
    expect(JSON.stringify(before)).toBe(snapshot);
    expect(JSON.stringify(after.slice(0, 2))).toBe(snapshot);
    expect(after).toHaveLength(3);
    expect(isBoundaryReport(after[2].message as never)).toBe(true);
    expect(String(after[2].message.content)).toContain(job.id);
    expect(String(after[2].message.content)).toContain("exited with code 1");
  });

  it("waits while a tool call of the round has no result yet", () => {
    endedJob();
    expect(
      withJobReports([user("a"), toolRound(undefined)], opts()),
    ).toBeUndefined();
  });

  it("goes before the person's message that is about to be sent", () => {
    endedJob();
    const after = withJobReports([user("first"), user("and now?")], opts())!;
    expect(after.map((h) => isBoundaryReport(h.message as never))).toEqual([
      false,
      true,
      false,
    ]);
    expect(after[2].message.content).toBe("and now?");
  });

  it("is delivered after a tool round that a notice for the person follows", () => {
    const job = endedJob();
    const before = [user("run it"), toolRound("moved"), notice("hook failed")];
    const after = withJobReports(before, opts())!;
    expect(after.slice(0, 3)).toEqual(before);
    expect(after).toHaveLength(4);
    expect(isBoundaryReport(after[3].message as never)).toBe(true);
    expect(String(after[3].message.content)).toContain(job.id);
  });

  it("still waits for a missing tool result when a notice follows the round", () => {
    endedJob();
    expect(
      withJobReports(
        [user("a"), toolRound(undefined), notice("hook failed")],
        opts(),
      ),
    ).toBeUndefined();
  });

  it("goes before the person's message when a notice follows it", () => {
    endedJob();
    const after = withJobReports(
      [user("first"), user("and now?"), notice("project hooks changed")],
      opts(),
    )!;
    expect(after.map((h) => isBoundaryReport(h.message as never))).toEqual([
      false,
      true,
      false,
      false,
    ]);
    expect(after[2].message.content).toBe("and now?");
    expect(after[3].message.role).toBe("system");
  });

  it.each([false, true])(
    "goes after a compaction summary the history ends in, where it is sent (idle %s)",
    (idle) => {
      const job = endedJob();
      const before = [user("go"), toolRound("done"), summaryItem("summary", 3)];
      const after = withJobReports(before, opts(idle))!;
      const reportAt = after.findIndex((h) =>
        isBoundaryReport(h.message as never),
      );
      expect(reportAt).toBeGreaterThan(checkpointIndex(after));
      expect(after.slice(0, 3)).toEqual(before);
      const sent = after.slice(checkpointIndex(after));
      expect(sent.map((h) => String(h.message.content)).join("\n")).toContain(
        job.id,
      );
    },
  );

  it("goes between a compaction summary and the person's message after it", () => {
    endedJob();
    const after = withJobReports(
      [user("go"), summaryItem("summary", 1), user("and now?")],
      opts(),
    )!;
    expect(after.map((h) => isBoundaryReport(h.message as never))).toEqual([
      false,
      false,
      true,
      false,
    ]);
    expect(checkpointIndex(after)).toBe(1);
  });

  it("tells each ending once, then nothing", () => {
    endedJob();
    const first = withJobReports([user("a")], opts())!;
    expect(withJobReports(first, opts())).toBeUndefined();
  });

  it("coalesces several endings into one message", () => {
    endedJob("build-alpha");
    endedJob("build-beta");
    const after = withJobReports([user("a")], opts())!;
    expect(
      after.filter((h) => isBoundaryReport(h.message as never)),
    ).toHaveLength(1);
    expect(String(after[0].message.content)).toContain("build-alpha");
    expect(String(after[0].message.content)).toContain("build-beta");
  });

  it("leaves out what the agent already read, and another session's jobs", () => {
    const read = endedJob("read");
    read.seenByAgent = true;
    const other = endedJob("other");
    other.sessionId = "s2";
    expect(withJobReports([user("a")], opts())).toBeUndefined();
  });

  it("waits while a job still runs, and while a reply is being given", () => {
    const job = service.createJob("watch")!;
    job.status = "running";
    expect(withJobReports([user("a")], opts())).toBeUndefined();
    endedJob();
    const midReply = [
      user("a"),
      {
        message: { role: "assistant", content: "x" },
        contextItems: [],
      } as ChatHistoryItem,
    ];
    expect(withJobReports(midReply, opts())).toBeUndefined();
  });

  it("says a job was running when the session closed when this process has no such job", () => {
    const resumed = [
      user("a"),
      toolRound(
        "Command moved to background. Job ID: bg-7-1700000000000\nOutput so far:",
      ),
    ];
    const after = withJobReports(resumed, opts())!;
    expect(String(after.at(-1)!.message.content)).toContain(
      "was running when the session closed, its state is unknown",
    );
    expect(withJobReports(after, opts())).toBeUndefined();
  });

  it("with the agent idle, the report goes at the end whatever the last message is", () => {
    endedJob();
    const idle = [
      user("a"),
      {
        message: { role: "assistant", content: "done" },
        contextItems: [],
      } as ChatHistoryItem,
    ];
    expect(withJobReports(idle, opts(false))).toBeUndefined();
    const after = withJobReports(idle, opts(true))!;
    expect(isBoundaryReport(after.at(-1)!.message as never)).toBe(true);
  });
});

describe("a restarted job", () => {
  const told = (id: string) =>
    ({
      message: {
        role: "user",
        content: "earlier",
        metadata: {
          source: "background-commands",
          keys: [`command-ended:${id}`],
        },
      },
      contextItems: [],
    }) as unknown as ChatHistoryItem;

  it("is told again under its next generation, and a key without one still counts", () => {
    const job = endedJob();
    const history = [told(job.id), user("a")];
    expect(withJobReports(history, opts())).toBeUndefined();
    job.generation = 2;
    expect(withJobReports(history, opts())).toBeDefined();
  });
});
