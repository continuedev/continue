import type { AgentView } from "core/agents/project";
import type { CommandSummary } from "core/util/commandSummary";
import { describe, expect, it } from "vitest";
import {
  backgroundTasks,
  runningTaskCount,
  taskSummary,
} from "./backgroundTasks";
import { FINISHED_LISTED_MS } from "./commandRows";
import type { WindowCommand } from "./commandsStore";

const command = (over: Partial<WindowCommand>): WindowCommand => ({
  id: "cmd-1",
  toolCallId: "call_1",
  command: "npm test",
  state: "running",
  startedAt: 1000,
  lastLine: "",
  background: true,
  untold: false,
  sessionId: "s1",
  ...over,
});

const agent = (over: Partial<AgentView>): AgentView => ({
  id: "sub-tc1",
  rootId: "main-s1",
  kind: "subagent",
  role: "explore",
  state: "running",
  cost: { self: "unknown", subtree: "unknown" },
  needsYou: false,
  startedAt: 2000,
  ...over,
});

const chats = [
  {
    sessionId: "s1",
    title: "Shown",
    status: "working" as const,
    canStop: true,
  },
  {
    sessionId: "s2",
    title: "Parked",
    status: "working" as const,
    canStop: true,
  },
];

describe("backgroundTasks", () => {
  it("lists a parked chat that is still going, and not the chat on screen", () => {
    const rows = backgroundTasks({
      shownId: "s1",
      chats,
      agents: [],
      commands: [],
      now: 5000,
    });
    expect(rows.map((r) => r.key)).toEqual(["chat:s2"]);
    expect(rows[0]?.chatTitle).toBe("Parked");
    expect(rows[0]?.canOpen).toBe(true);
    expect(rows[0]?.canStop).toBe(true);
  });

  it("does not list a parked chat that has finished", () => {
    const rows = backgroundTasks({
      shownId: "s1",
      chats: [
        chats[0]!,
        { sessionId: "s2", title: "Parked", status: "done", canStop: false },
      ],
      agents: [],
      commands: [],
      now: 5000,
    });
    expect(rows).toEqual([]);
  });

  it("lists commands of every live chat, with the chat that owns them", () => {
    const rows = backgroundTasks({
      shownId: "s1",
      chats,
      agents: [],
      commands: [
        command({}),
        command({
          id: "cmd-2",
          sessionId: "s2",
          command: "npm run dev",
          startedAt: 1500,
        }),
      ],
      now: 5000,
    });
    expect(rows.map((r) => r.key)).toEqual([
      "chat:s2",
      "command:s1:cmd-1",
      "command:s2:cmd-2",
    ]);
    expect(rows.find((r) => r.command?.id === "cmd-2")?.chatTitle).toBe(
      "Parked",
    );
    expect(rows.find((r) => r.command?.id === "cmd-1")?.canOpen).toBe(false);
    expect(rows.find((r) => r.command?.id === "cmd-2")?.canOpen).toBe(true);
  });

  it("drops a finished command after a while, and keeps a running one", () => {
    const ended: CommandSummary["state"] = "exited";
    const rows = backgroundTasks({
      shownId: "s1",
      chats: [chats[0]!],
      agents: [],
      commands: [
        command({
          state: ended,
          exitCode: 0,
          endedAt: 1000,
        }),
        command({ id: "cmd-run", startedAt: 1100 }),
      ],
      now: 1000 + FINISHED_LISTED_MS + 1,
    });
    expect(rows.map((r) => r.command?.id)).toEqual(["cmd-run"]);
  });

  it("lists a subagent and a Loop worker, and puts Needs you first", () => {
    const rows = backgroundTasks({
      shownId: "s1",
      chats: [chats[0]!],
      agents: [
        {
          sessionId: "s1",
          chatTitle: "Shown",
          live: true,
          agent: agent({ startedAt: 3000 }),
        },
        {
          sessionId: "s1",
          chatTitle: "Shown",
          live: true,
          agent: agent({
            id: "worker-3",
            kind: "loop-worker",
            role: "build parser",
            state: "waiting-approval",
            needsYou: true,
            startedAt: 2500,
          }),
        },
      ],
      commands: [],
      now: 5000,
    });
    expect(rows.map((r) => r.kind)).toEqual(["loop-worker", "subagent"]);
    expect(rows[0]?.state).toBe("Needs you");
    expect(rows[0]?.canStop).toBe(true);
    expect(runningTaskCount(rows)).toBe(2);
    expect(taskSummary(rows)).toBe("2 background tasks");
  });

  it("does not list a subagent that has ended", () => {
    const rows = backgroundTasks({
      shownId: "s1",
      chats: [chats[0]!],
      agents: [
        {
          sessionId: "s1",
          chatTitle: "Shown",
          live: false,
          agent: agent({ state: "done", endedAt: 4000 }),
        },
      ],
      commands: [],
      now: 5000,
    });
    expect(rows).toEqual([]);
  });

  it("does not list a foreground command", () => {
    const rows = backgroundTasks({
      shownId: "s1",
      chats: [chats[0]!],
      agents: [],
      commands: [command({ background: false })],
      now: 5000,
    });
    expect(rows).toEqual([]);
  });

  it("does not offer Stop for an agent that is not live in this window", () => {
    const rows = backgroundTasks({
      shownId: "s1",
      chats: [chats[0]!],
      agents: [
        {
          sessionId: "s1",
          chatTitle: "Shown",
          live: false,
          agent: agent({}),
        },
      ],
      commands: [],
      now: 5000,
    });
    expect(rows[0]?.canStop).toBe(false);
    expect(rows[0]?.canOpen).toBe(true);
  });
});
