import type { ChatHistoryItem } from "core";
import type { EndedCommand } from "core/util/backgroundNotice";
import { isBoundaryReport } from "core/util/boundaryReports";
import { describe, expect, it, vi } from "vitest";
import { getEmptyRootState } from "../../util/test/mockStore";
import sessionReducer, { boundaryReportIndex } from "../slices/sessionSlice";
import type { RootState } from "../store";
import { deliverBackgroundReports } from "./backgroundReports";
import { freshUserItem } from "./turnContext";

const user = (id: string, content: string) =>
  ({
    message: { id, role: "user", content },
    contextItems: [],
  }) as ChatHistoryItem;
const reply = (id: string, content: string, calls: string[] = []) =>
  ({
    message: {
      id,
      role: "assistant",
      content,
      ...(calls.length
        ? {
            toolCalls: calls.map((c) => ({
              id: c,
              type: "function",
              function: { name: "run_terminal_command", arguments: "{}" },
            })),
          }
        : {}),
    },
    contextItems: [],
    ...(calls.length
      ? { toolCallStates: calls.map((c) => ({ toolCallId: c })) }
      : {}),
  }) as unknown as ChatHistoryItem;
const toolResult = (call: string, content: string) =>
  ({
    message: { id: `t-${call}`, role: "tool", toolCallId: call, content },
    contextItems: [],
  }) as unknown as ChatHistoryItem;
const placeholder = () => reply("p", "");

const ended = (over: Partial<EndedCommand> = {}): EndedCommand => ({
  key: "call_1",
  id: "cmd-1",
  command: "npm test",
  kind: "exited",
  exitCode: 1,
  ranMs: 5000,
  tail: ["1 failed"],
  moreLines: 3,
  readWith: "read_command_output",
  ...over,
});

function harness(
  history: ChatHistoryItem[],
  answer: { ended: EndedCommand[]; known: string[] },
  sessionId = "s1",
) {
  const base = getEmptyRootState();
  let state: RootState = {
    ...base,
    session: { ...base.session, id: sessionId, history: history as never },
  };
  const request = vi.fn(async (_t: string, _d: unknown) => ({
    status: "success" as const,
    content: answer,
  }));
  const dispatch = vi.fn((action: never) => {
    state = { ...state, session: sessionReducer(state.session, action) };
  });
  const run = (options?: { idle?: boolean }) =>
    deliverBackgroundReports(
      () => state,
      dispatch as never,
      { request } as never,
      options,
    );
  return { run, request, history: () => state.session.history };
}

const started = [
  user("u1", "start the tests"),
  reply("a1", "", ["call_1"]),
  toolResult(
    "call_1",
    "Command is running in the background (id cmd-1). Its output is kept",
  ),
];

describe("deliverBackgroundReports", () => {
  it("adds a new message after the tool results and edits no earlier one", async () => {
    const h = harness([...started, placeholder()], {
      ended: [ended()],
      known: ["call_1"],
    });
    const before = JSON.stringify(h.history().slice(0, 3));
    expect(await h.run()).toBe(true);
    const items = h.history();
    expect(items).toHaveLength(5);
    expect(JSON.stringify(items.slice(0, 3))).toBe(before);
    expect(isBoundaryReport(items[3].message)).toBe(true);
    expect(items[4].message.role).toBe("assistant"); // the placeholder is still last
    expect(items[3].message.content).toContain("exited with code 1");
    expect(items[3].message.content).toContain("read_command_output id=cmd-1");
  });

  it("tells each ending once: a second request adds nothing", async () => {
    const h = harness([...started, placeholder()], {
      ended: [ended()],
      known: ["call_1"],
    });
    expect(await h.run()).toBe(true);
    expect(await h.run()).toBe(false);
    expect(h.history().filter((i) => isBoundaryReport(i.message))).toHaveLength(
      1,
    );
  });

  it("puts the report before the person's message that is about to be sent", async () => {
    const h = harness(
      [
        ...started,
        reply("a2", "waiting"),
        user("u2", "and now?"),
        placeholder(),
      ],
      {
        ended: [ended()],
        known: ["call_1"],
      },
    );
    expect(await h.run()).toBe(true);
    const roles = h.history().map((i) => (i.message as { id?: string }).id);
    expect(roles).toEqual([
      "u1",
      "a1",
      "t-call_1",
      "a2",
      expect.any(String),
      "u2",
      "p",
    ]);
    expect(isBoundaryReport(h.history()[4].message)).toBe(true);
    // the person's message is still the one a turn answers
    expect((freshUserItem(h.history())?.message as { id?: string })?.id).toBe(
      "u2",
    );
  });

  it("coalesces several endings into one message", async () => {
    const h = harness(
      [
        user("u1", "go"),
        reply("a1", "", ["call_1", "call_2"]),
        toolResult(
          "call_1",
          "Command is running in the background (id cmd-1).",
        ),
        toolResult(
          "call_2",
          "Command is running in the background (id cmd-2).",
        ),
        placeholder(),
      ],
      {
        ended: [
          ended(),
          ended({ key: "call_2", id: "cmd-2", command: "lint" }),
        ],
        known: ["call_1", "call_2"],
      },
    );
    await h.run();
    const reports = h.history().filter((i) => isBoundaryReport(i.message));
    expect(reports).toHaveLength(1);
    expect(reports[0].message.content).toContain("cmd-1");
    expect(reports[0].message.content).toContain("cmd-2");
  });

  it("does nothing while the reply is still being given (an assistant answer is last)", async () => {
    const h = harness([...started, reply("a2", "working on it")], {
      ended: [ended()],
      known: ["call_1"],
    });
    expect(await h.run()).toBe(false);
    expect(h.request).not.toHaveBeenCalled();
  });

  it("asks core only about this session's own tool calls", async () => {
    const h = harness([...started, placeholder()], { ended: [], known: [] });
    await h.run();
    expect(h.request).toHaveBeenCalledWith("commands/endNotices", {
      sessionId: expect.any(String),
      toolCallIds: ["call_1"],
    });
  });

  it("says a command was running when the session closed when core no longer has it", async () => {
    const h = harness([...started, placeholder()], { ended: [], known: [] });
    expect(await h.run()).toBe(true);
    const text = String(h.history()[3].message.content);
    expect(text).toContain(
      "was running when the session closed, its state is unknown",
    );
    // and says it once
    expect(await h.run()).toBe(false);
  });

  it("does not say it for a command core still runs", async () => {
    const h = harness([...started, placeholder()], {
      ended: [],
      known: ["call_1"],
    });
    expect(await h.run()).toBe(false);
  });
});

describe("boundaryReportIndex", () => {
  it("is after the tool results and before the empty reply", () => {
    expect(boundaryReportIndex([...started, placeholder()])).toBe(3);
    expect(boundaryReportIndex([user("u", "x"), placeholder()])).toBe(0);
  });
});

describe("a reused tool call id", () => {
  const legacy = {
    message: {
      id: "rep",
      role: "user",
      content: "earlier report",
      metadata: {
        source: "background-commands",
        keys: ["command-ended:call_1"],
      },
    },
    contextItems: [],
  } as unknown as ChatHistoryItem;

  it("is told again, under the next generation, once", async () => {
    const h = harness(
      [
        user("u", "go"),
        reply("a1", "", ["call_1"]),
        toolResult("call_1", "ok"),
        legacy,
        reply("a2", "", ["call_1"]),
        toolResult("call_1", "ok"),
        placeholder(),
      ],
      { ended: [ended()], known: ["call_1"] },
    );
    expect(await h.run()).toBe(true);
    expect(await h.run()).toBe(false);
  });

  it("stays told when the call was made once", async () => {
    const h = harness(
      [
        user("u", "go"),
        reply("a1", "", ["call_1"]),
        toolResult("call_1", "ok"),
        legacy,
        placeholder(),
      ],
      { ended: [ended()], known: ["call_1"] },
    );
    expect(await h.run()).toBe(false);
  });
});

describe("an idle report, which starts a turn of its own", () => {
  const withState = (status: string) =>
    [
      ...started,
      {
        ...reply("a2", "", ["call_2"]),
        toolCallStates: [{ toolCallId: "call_2", status }],
      },
    ] as ChatHistoryItem[];

  it("is not added after a call that still waits for approval or runs", async () => {
    for (const status of ["generating", "generated", "calling"]) {
      const h = harness(withState(status), {
        ended: [ended()],
        known: ["call_1"],
      });
      expect(await h.run({ idle: true })).toBe(false);
      expect(h.history()).toHaveLength(4);
    }
  });

  it("is added once the call is over", async () => {
    const h = harness(withState("canceled"), {
      ended: [ended()],
      known: ["call_1"],
    });
    expect(await h.run({ idle: true })).toBe(true);
  });
});
