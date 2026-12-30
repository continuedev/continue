import type { ChatHistoryItem, LoopState, ToolCallState } from "core";
import { describe, expect, it } from "vitest";
import { INITIAL_SESSION_STATE } from "../slices/sessionSlice";
import type { SessionRuntime } from "./runtime";
import { extractRuntime } from "./runtime";
import { deriveStatus, NO_LIVE_WORK } from "./status";

function runtime(over: Partial<SessionRuntime> = {}): SessionRuntime {
  return {
    ...extractRuntime({
      ...INITIAL_SESSION_STATE,
      streamAborter: new AbortController(),
    }),
    id: "s",
    ...over,
  };
}

const user = (text = "hi"): SessionRuntime["history"][number] =>
  ({
    message: { role: "user", content: text },
    contextItems: [],
  }) as unknown as SessionRuntime["history"][number];

const assistant = (
  over: Partial<ChatHistoryItem> = {},
  calls?: ToolCallState[],
): SessionRuntime["history"][number] =>
  ({
    message: { role: "assistant", content: "ok" },
    contextItems: [],
    ...(calls && { toolCallStates: calls }),
    ...over,
  }) as unknown as SessionRuntime["history"][number];

const call = (
  status: ToolCallState["status"],
  name = "read_file",
  extra: Partial<ToolCallState> = {},
): ToolCallState =>
  ({
    toolCallId: `c-${status}-${name}`,
    toolCall: {
      id: "x",
      type: "function",
      function: { name, arguments: "{}" },
    },
    status,
    ...extra,
  }) as ToolCallState;

const loop = (status: LoopState["status"], extra = {}): LoopState =>
  ({ status, items: [], questions: [], ...extra }) as unknown as LoopState;

const status = (rt: SessionRuntime, live = NO_LIVE_WORK) =>
  deriveStatus(rt, live);

describe("deriveStatus: one test per row of the table", () => {
  it("1 needs-you: a generated tool call", () => {
    const rt = runtime({
      history: [user(), assistant({}, [call("generated")])],
    });
    expect(status(rt)).toBe("needs-you");
  });

  it("1 needs-you: an open loop question", () => {
    const q = { id: "q" };
    expect(status(runtime({ loop: loop("running", { questions: [q] }) }))).toBe(
      "needs-you",
    );
    // A stopped loop keeps its questions for a resume, and waits for nobody
    expect(status(runtime({ loop: loop("stopped", { questions: [q] }) }))).toBe(
      "new",
    );
    // answered, or decided alone: not open
    const closed = [
      { id: "a", answerId: "x" },
      { id: "b", decidedAlone: true },
    ];
    expect(
      status(runtime({ loop: loop("stopped", { questions: closed }) })),
    ).toBe("new");
  });

  it("1 needs-you: a presented plan awaiting Build", () => {
    const plan = call("done", "present_plan", {
      output: [{ uri: { type: "file", value: "file:///p.md" } }],
    } as never);
    const history = [user(), assistant({}, [plan])];
    expect(status(runtime({ history }))).toBe("needs-you");
    // once the person has said something since, it is decided
    expect(status(runtime({ history: [...history, user("go")] }))).toBe("done");
  });

  it("1 needs-you: loop status waiting", () => {
    expect(status(runtime({ loop: loop("waiting") }))).toBe("needs-you");
  });

  it("1 needs-you: a compaction hold", () => {
    const rt = runtime({ compactionHold: { reason: "x" } as never });
    expect(status(rt)).toBe("needs-you");
  });

  it("2 queued: waiting for a request slot", () => {
    expect(status(runtime({ run: { waitingForSlotSince: 5 } }))).toBe("queued");
  });

  it("3 working: streaming", () => {
    expect(status(runtime({ isStreaming: true }))).toBe("working");
  });

  it("3 working: the request is being prepared, or waits to be sent again", () => {
    const history = [user(), assistant()];
    expect(status(runtime({ history, preparing: { since: 1 } }))).toBe(
      "working",
    );
    const waiting = { local: true } as SessionRuntime["retryNotice"];
    expect(status(runtime({ history, retryNotice: waiting }))).toBe("working");
    // The provider's own notice while a reply streams is not a turn by itself
    const notice = {} as SessionRuntime["retryNotice"];
    expect(status(runtime({ history, retryNotice: notice }))).toBe("done");
  });

  it("3 working: a call generating or calling", () => {
    for (const s of ["generating", "calling"] as const) {
      const rt = runtime({ history: [user(), assistant({}, [call(s)])] });
      expect(status(rt)).toBe("working");
    }
  });

  it("3 working: loop running or replanning", () => {
    expect(status(runtime({ loop: loop("running") }))).toBe("working");
    expect(status(runtime({ loop: loop("replanning") }))).toBe("working");
  });

  it("3 working: live subagents or loop workers", () => {
    expect(
      status(runtime(), { subagentsLive: true, loopWorkersLive: false }),
    ).toBe("working");
    expect(
      status(runtime(), { subagentsLive: false, loopWorkersLive: true }),
    ).toBe("working");
  });

  it("3 working: pause requested and the boundary not reached", () => {
    expect(status(runtime({ run: { pauseRequested: true } }))).toBe("working");
  });

  it("4 paused: the boundary was reached", () => {
    const run = { pauseRequested: true, pausedAt: 7 };
    expect(status(runtime({ run, history: [user(), assistant()] }))).toBe(
      "paused",
    );
  });

  it("4 paused: a loop that is held takes no step, also before a retry", () => {
    const history = [user(), assistant()];
    const retryNotice = { local: true } as SessionRuntime["retryNotice"];
    for (const state of ["running", "replanning"] as const) {
      const rt = { history, loop: loop(state) };
      expect(status(runtime({ ...rt, run: { pauseRequested: true } }))).toBe(
        "working",
      );
      expect(status(runtime({ ...rt, run: { pausedAt: 7 } }))).toBe("paused");
      const run = { pausedAt: 7, resumeAs: "retry" } as const;
      expect(status(runtime({ ...rt, retryNotice, run }))).toBe("paused");
    }
  });

  it("5 failed: the last item failed, or an inline error", () => {
    const h = [user(), assistant({ interrupted: "failed" })];
    expect(status(runtime({ history: h }))).toBe("failed");
    expect(
      status(
        runtime({ history: [user()], inlineErrorMessage: "boom" as never }),
      ),
    ).toBe("failed");
  });

  it("6 stopped: stopped or reloaded", () => {
    for (const interrupted of ["stopped", "reloaded"] as const) {
      const h = [user(), assistant({ interrupted })];
      expect(status(runtime({ history: h }))).toBe("stopped");
    }
  });

  it("7 done: there is history", () => {
    expect(status(runtime({ history: [user(), assistant()] }))).toBe("done");
  });

  it("8 new: nothing at all", () => {
    expect(status(runtime())).toBe("new");
  });
});

describe("deriveStatus: precedence", () => {
  const generated = [
    user(),
    assistant({}, [call("generated"), call("calling", "b")]),
  ];

  it("needs-you beats working: one call runs, one waits", () => {
    expect(status(runtime({ history: generated, isStreaming: true }))).toBe(
      "needs-you",
    );
  });

  it("needs-you beats queued", () => {
    const rt = runtime({ history: generated, run: { waitingForSlotSince: 1 } });
    expect(status(rt)).toBe("needs-you");
  });

  it("queued beats working", () => {
    const rt = runtime({ isStreaming: true, run: { waitingForSlotSince: 1 } });
    expect(status(rt)).toBe("queued");
  });

  it("working beats paused (a call still runs after the boundary)", () => {
    const rt = runtime({
      history: [user(), assistant({}, [call("calling")])],
      run: { pausedAt: 3 },
    });
    expect(status(rt)).toBe("working");
  });

  it("paused beats failed and stopped", () => {
    const h = [user(), assistant({ interrupted: "failed" })];
    expect(status(runtime({ history: h, run: { pausedAt: 3 } }))).toBe(
      "paused",
    );
  });

  it("failed beats stopped: an inline error on a stopped item", () => {
    const h = [user(), assistant({ interrupted: "stopped" })];
    expect(
      status(runtime({ history: h, inlineErrorMessage: "e" as never })),
    ).toBe("failed");
  });

  it("failed and stopped beat done", () => {
    const h = [user(), assistant({ interrupted: "stopped" })];
    expect(status(runtime({ history: h }))).toBe("stopped");
  });

  it("an interrupted item that is not the last does not count", () => {
    const h = [
      assistant({ interrupted: "failed" }),
      user("again"),
      assistant(),
    ];
    expect(status(runtime({ history: h }))).toBe("done");
  });

  it("calls of an older turn are not current", () => {
    const h = [assistant({}, [call("generated")]), user("next"), assistant()];
    expect(status(runtime({ history: h }))).toBe("done");
  });
});
