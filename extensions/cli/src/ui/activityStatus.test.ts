import type { ChatHistoryItem } from "core/index.js";
import { BOUNDARY_REPORT_SOURCE } from "core/util/boundaryReports.js";
import { describe, expect, it } from "vitest";

import {
  describeActivity,
  formatActivityLine,
  formatCount,
  formatElapsed,
  toolCallsArriveWhole,
  toolTarget,
  turnTools,
  type ActivityInput,
  type StepInfo,
} from "./activityStatus.js";
import { ActivityStore } from "./activityStore.js";

const T0 = 1_000_000;
const step = (over: Partial<StepInfo> = {}): StepInfo => ({
  kind: "waiting",
  since: T0,
  chars: 0,
  ...over,
});
const input = (over: Partial<ActivityInput> = {}): ActivityInput => ({
  now: T0,
  turnStart: T0,
  running: [],
  step: step(),
  ...over,
});
const line = (over: Partial<ActivityInput>, width = 200, extra?: string) =>
  formatActivityLine(describeActivity(input(over)), { width, extra });

describe("formatting", () => {
  it("counts and times", () => {
    expect(formatCount(900)).toBe("900");
    expect(formatCount(1200)).toBe("1.2k");
    expect(formatCount(34_000)).toBe("34k");
    expect(formatElapsed(12_900)).toBe("12 s");
    expect(formatElapsed(125_000)).toBe("2 min 5 s");
  });
});

describe("toolTarget", () => {
  it("gives a path, and the first word of a command", () => {
    expect(toolTarget({ filepath: "src/a.ts" })).toBe("src/a.ts");
    expect(toolTarget({ command: "git push --force origin main" })).toBe("git");
  });

  it("skips environment assignments and never shows a secret", () => {
    expect(toolTarget({ command: "FOO=bar npm test" })).toBe("npm");
    const t = toolTarget({
      command: "API_KEY=sk-abcdefghijklmnopqrstuvwxyz123456 curl x",
    });
    expect(t).toBe("curl");
    const masked = toolTarget({
      filepath: "token sk-abcdefghijklmnopqrstuvwxyz123456",
    });
    expect(masked ?? "").not.toContain("abcdefghijklmnopqrstuvwxyz123456");
  });

  it("keeps the end of a long path", () => {
    const t = toolTarget({ path: `${"d/".repeat(40)}file.ts` }, 20)!;
    expect(t.length).toBe(20);
    expect(t.startsWith("…")).toBe(true);
    expect(t.endsWith("file.ts")).toBe(true);
  });

  it("is undefined when there is nothing to show", () => {
    expect(toolTarget({})).toBeUndefined();
    expect(toolTarget(undefined)).toBeUndefined();
  });
});

describe("describeActivity", () => {
  it("waits for the model, and shows seconds only from 3 s", () => {
    expect(line({ now: T0 + 2000 })).toBe(
      "Waiting for the model (esc to interrupt)",
    );
    expect(line({ now: T0 + 7000 })).toBe(
      "Waiting for the model, 7 s (esc to interrupt)",
    );
  });

  it("shows thinking and writing with the characters that arrived", () => {
    const s = step({ kind: "writing", chars: 1234, lastDataAt: T0 + 9000 });
    expect(line({ now: T0 + 10_000, step: s })).toContain(
      "Writing a reply, 1.2k characters, 10 s",
    );
    const t = step({ kind: "thinking", chars: 340, lastDataAt: T0 + 4000 });
    expect(line({ now: T0 + 5000, step: t })).toContain(
      "Thinking, 340 characters",
    );
  });

  it("names a tool call being written", () => {
    const s = step({
      kind: "tool-call",
      callName: "create_new_file",
      chars: 20_000,
      lastDataAt: T0,
    });
    expect(line({ now: T0 + 1000, step: s })).toContain(
      "Writing a create_new_file call, 20k characters",
    );
  });

  it("names the oldest running tool, its target, and how many more", () => {
    const running = [
      {
        id: "b",
        name: "read_file",
        args: { filepath: "b.ts" },
        startedAt: T0 + 5000,
      },
      {
        id: "a",
        name: "run_terminal_command",
        args: { command: "pytest -x" },
        startedAt: T0 + 1000,
      },
      { id: "c", name: "grep_search", startedAt: T0 + 6000 },
    ];
    const text = line({ now: T0 + 21_000, running, turnStart: T0 - 30_000 });
    expect(text).toContain(
      "Running run_terminal_command pytest and 2 more, 20 s",
    );
    // The step timer is the tool's own, the turn's is separate
    expect(text).toContain("turn 51 s");
  });

  it("times a running tool from its own start, not the turn's", () => {
    const running = [{ id: "a", name: "read_file", startedAt: T0 + 90_000 }];
    const text = line({ now: T0 + 95_000, running });
    expect(text).toContain("Running read_file, 5 s");
    expect(text).toContain("turn 1 min 35 s");
  });

  it("does not count a wait for the person as agent time", () => {
    const base = {
      turnStart: T0,
      approvalMs: 20_000,
      approval: {
        kind: "permission" as const,
        toolName: "run_terminal_command",
        since: T0 + 50_000,
      },
    };
    const early = describeActivity(input({ ...base, now: T0 + 60_000 }));
    const later = describeActivity(input({ ...base, now: T0 + 90_000 }));
    expect(early.label).toBe("Waiting for your approval: run_terminal_command");
    expect(early.stepTime).toBe("10 s");
    expect(later.stepTime).toBe("40 s");
    // 50 s of the turn passed before the prompt, less 20 s answered earlier
    expect(early.turnMs).toBe(30_000);
    expect(later.turnMs).toBe(30_000);
  });

  it("leaves the tool's name out of the approval label when the row below names it", () => {
    const approval = {
      kind: "permission" as const,
      toolName: "lookup_issue",
      since: T0,
    };
    const text = line({ approval, toolsNamedBelow: true, now: T0 + 5000 });
    expect(text).toContain("Waiting for your approval, 5 s");
    expect(text).not.toContain("lookup_issue");
    expect(line({ approval })).toContain(
      "Waiting for your approval: lookup_issue",
    );
  });

  it("says a question waits for an answer", () => {
    expect(
      describeActivity(input({ approval: { kind: "question", since: T0 } }))
        .label,
    ).toBe("Waiting for your answer");
  });

  it("describes the moments between requests", () => {
    const between = step({ kind: "between", since: T0 });
    expect(line({ step: between, generated: 1 })).toContain(
      "Checking the tool call before it runs",
    );
    expect(line({ step: between, generated: 2 })).toContain("before they run");
    expect(line({ step: between, done: 2 })).toContain(
      "Sending the tool results to the model",
    );
    expect(line({ step: between })).toContain("Finishing the reply");
  });

  it("keeps the recovery hold and prompt reading lines", () => {
    expect(line({ recoveryHold: true })).toContain(
      "Checking the reply for a tool request...",
    );
    expect(
      line({
        promptProgress: {
          processed: 10_000,
          total: 20_000,
          cache: 0,
          timeMs: 1000,
        },
      }),
    ).toContain("Reading the prompt");
  });
});

describe("the stall hint", () => {
  const writing = (lastDataAt: number, over: Partial<StepInfo> = {}) =>
    step({ kind: "writing", chars: 10, since: T0, lastDataAt, ...over });

  it("appears after 15 s without data and names the silence", () => {
    expect(line({ now: T0 + 14_000, step: writing(T0) })).not.toContain(
      "no data for",
    );
    expect(line({ now: T0 + 20_000, step: writing(T0) })).toContain(
      "no data for 20 s, the server may be stalled",
    );
  });

  it("restarts when data arrives", () => {
    expect(
      line({ now: T0 + 20_000, step: writing(T0 + 19_000) }),
    ).not.toContain("no data for");
  });

  it("says tool calls arrive whole for a provider that sends them so", () => {
    const text = line({
      now: T0 + 30_000,
      step: writing(T0, { toolCallsArriveWhole: true }),
    });
    expect(text).toContain("no data for 30 s, tool calls arrive whole");
  });

  it("is silent about a running tool and a wait for the person", () => {
    const running = [{ id: "a", name: "read_file", startedAt: T0 }];
    expect(line({ now: T0 + 90_000, running })).not.toContain("no data for");
    expect(
      line({
        now: T0 + 90_000,
        approval: { kind: "permission", toolName: "x", since: T0 },
      }),
    ).not.toContain("no data for");
  });

  it("leaves the tool's name and time to the row below when one names it", () => {
    const one = [
      {
        id: "a",
        name: "read_file",
        args: { filepath: "src/a.ts" },
        startedAt: T0,
      },
    ];
    const text = line({
      now: T0 + 20_000,
      turnStart: T0 - 10_000,
      running: one,
      toolsNamedBelow: true,
    });
    expect(text).toBe("Running a tool (turn 30 s • esc to interrupt)");
    const two = [...one, { id: "b", name: "grep", startedAt: T0 }];
    expect(line({ now: T0, running: two, toolsNamedBelow: true })).toContain(
      "Running 2 tools",
    );
  });

  it("puts the output rate last, and never beside a silence", () => {
    const d = describeActivity(
      input({ now: T0 + 5000, step: writing(T0 + 5000) }),
    );
    d.rate = "about 42 tok/s";
    expect(formatActivityLine(d, { width: 200 })).toMatch(
      /esc to interrupt\) about 42 tok\/s$/,
    );
    const quiet = describeActivity(
      input({ now: T0 + 20_000, step: writing(T0) }),
    );
    quiet.rate = "about 42 tok/s";
    expect(formatActivityLine(quiet, { width: 200 })).not.toContain("tok/s");
  });

  it("never tells anyone to repeat a call", () => {
    const text = line({ now: T0 + 300_000, step: writing(T0) }).toLowerCase();
    for (const word of ["retry", "try again", "repeat", "resend", "again"]) {
      expect(text).not.toContain(word);
    }
  });
});

describe("formatActivityLine", () => {
  const running = [
    {
      id: "a",
      name: "read_file",
      args: { filepath: `${"packages/deep/".repeat(5)}file.ts` },
      startedAt: T0,
    },
  ];
  const at = (width: number, extra?: string) =>
    line({ now: T0 + 65_000, running, turnStart: T0 - 20_000 }, width, extra);

  it("is one line that fits every width", () => {
    for (let width = 10; width <= 160; width += 3) {
      const text = at(width, "ctrl+b to background");
      expect([...text].length).toBeLessThanOrEqual(width);
      expect(text).not.toContain("\n");
    }
  });

  it("gives up the target before the timer and the interrupt hint", () => {
    const text = at(70);
    expect(text).toContain("esc to interrupt");
    expect(text).toContain("1 min 5 s");
  });

  it("shows the screen's own hint when there is room", () => {
    expect(at(200, "ctrl+b to background")).toContain("ctrl+b to background");
  });

  it("keeps the screen's own hint on a narrow terminal, and gives up the rate and the turn's time first", () => {
    const bash = [{ id: "a", name: "Bash", startedAt: T0 }];
    const narrow = (width: number) =>
      line(
        { now: T0 + 30_000, running: bash, toolsNamedBelow: true },
        width,
        "ctrl+b to background",
      );
    expect(narrow(68)).toBe(
      "Running a tool (turn 30 s • esc to interrupt • ctrl+b to background)",
    );
    expect(narrow(60)).toBe(
      "Running a tool (esc to interrupt • ctrl+b to background)",
    );
    // No room for both hints: the way to stop stays whole
    expect(narrow(50)).toBe("Running a tool (esc to interrupt)");

    const writing = describeActivity(
      input({
        now: T0 + 30_000,
        step: step({ kind: "writing", chars: 500, lastDataAt: T0 + 30_000 }),
      }),
    );
    writing.rate = "about 42 tok/s";
    const fit = (width: number) =>
      formatActivityLine(writing, { width, extra: "ctrl+b to background" });
    expect(fit(200)).toBe(
      "Writing a reply, 500 characters, 30 s (esc to interrupt • ctrl+b to background) about 42 tok/s",
    );
    expect(fit(85)).toBe(
      "Writing a reply, 500 characters, 30 s (esc to interrupt • ctrl+b to background)",
    );
  });

  it("does not repeat the turn timer when the step says the same number", () => {
    const text = line({ now: T0 + 8000 });
    expect(text.match(/8 s/g)).toHaveLength(1);
  });
});

describe("turnTools", () => {
  const call = (
    id: string,
    status: string,
    startedAt?: number,
  ): ChatHistoryItem["toolCallStates"] => [
    {
      toolCallId: id,
      toolCall: {
        id,
        type: "function",
        function: { name: `t_${id}`, arguments: "{}" },
      },
      status,
      parsedArgs: { filepath: `${id}.ts` },
      ...(startedAt ? { startedAt } : {}),
    } as any,
  ];
  const item = (
    role: string,
    states?: ChatHistoryItem["toolCallStates"],
  ): ChatHistoryItem =>
    ({
      message: { role, content: "" },
      contextItems: [],
      toolCallStates: states,
    }) as any;

  it("counts only the current turn", () => {
    const history = [
      item("user"),
      item("assistant", call("old", "calling", 1)),
      item("user"),
      item("assistant", [
        ...call("a", "calling", 5)!,
        ...call("b", "generated")!,
        ...call("c", "done")!,
        ...call("d", "errored")!,
      ]),
    ];
    const t = turnTools(history);
    expect(t.running.map((r) => r.id)).toEqual(["a"]);
    expect(t.running[0].startedAt).toBe(5);
    expect(t.generated).toBe(1);
    expect(t.done).toBe(2);
  });

  const between = (history: ChatHistoryItem[]) => {
    const t = turnTools(history);
    return describeActivity(
      input({
        step: step({ kind: "between", since: T0 }),
        running: t.running,
        generated: t.generated,
        done: t.done,
      }),
    ).label;
  };

  it("says the reply is finishing after a final reply, though tools ran earlier in the turn", () => {
    // Where a Stop hook runs: the tool round is over and the reply is whole
    const history = [
      item("user"),
      item("assistant", call("a", "done")),
      item("assistant"),
    ];
    expect(turnTools(history).done).toBe(0);
    expect(between(history)).toBe("Finishing the reply");
  });

  it("does not let a background job's report end the turn", () => {
    const report = {
      message: {
        role: "user",
        content: "A background command ended",
        metadata: { source: BOUNDARY_REPORT_SOURCE },
      },
      contextItems: [],
    } as any as ChatHistoryItem;
    const history = [
      item("user"),
      item("assistant", [...call("a", "done")!, ...call("b", "errored")!]),
      report,
    ];
    expect(turnTools(history).done).toBe(2);
    expect(between(history)).toBe("Sending the tool results to the model");
    // A message the person typed does start a new turn
    expect(turnTools([...history, item("user")]).done).toBe(0);
  });
});

describe("toolCallsArriveWhole", () => {
  it("knows the providers that do", () => {
    expect(toolCallsArriveWhole({ provider: "ollama" })).toBe(true);
    expect(
      toolCallsArriveWhole({ provider: "vertexai", model: "gemini-2" }),
    ).toBe(true);
    expect(
      toolCallsArriveWhole({ provider: "vertexai", model: "claude" }),
    ).toBe(false);
    expect(toolCallsArriveWhole({ provider: "anthropic" })).toBe(false);
    expect(toolCallsArriveWhole(undefined)).toBe(false);
  });
});

describe("ActivityStore", () => {
  it("tells listeners about a step change, not about every chunk", () => {
    const store = new ActivityStore(T0);
    let calls = 0;
    store.subscribe(() => calls++);
    store.begin(T0);
    store.data("writing", 10, T0 + 10);
    store.data("writing", 10, T0 + 20);
    store.data("writing", 10, T0 + 30);
    expect(calls).toBe(2);
    expect(store.snapshot()).toMatchObject({
      kind: "writing",
      chars: 30,
      lastDataAt: T0 + 30,
    });
    store.data("thinking", 5, T0 + 40);
    expect(calls).toBe(3);
    expect(store.snapshot()).toMatchObject({
      kind: "thinking",
      chars: 5,
      since: T0 + 40,
    });
    store.end(T0 + 50);
    expect(store.snapshot().kind).toBe("between");
  });

  it("takes any chunk as data: no silence is said over a prompt read or over chunks without text", () => {
    const store = new ActivityStore(0);
    let calls = 0;
    store.subscribe(() => calls++);
    store.begin(0);
    // A minute of prompt-reading updates, then the reading line clears
    for (let t = 1000; t <= 60_000; t += 1000) store.heard(t);
    expect(calls).toBe(1);
    expect(store.snapshot()).toMatchObject({ kind: "waiting", since: 0 });
    const waiting = line({ now: 61_000, turnStart: 0, step: store.snapshot() });
    expect(waiting).toContain("Waiting for the model, 1 min 1 s");
    expect(waiting).not.toContain("no data for");

    // Output, then 21 s of chunks that carry none (a signature, a usage count)
    store.data("writing", 100, 61_000);
    for (let t = 62_000; t <= 82_000; t += 1000) store.heard(t);
    const writing = line({ now: 82_000, turnStart: 0, step: store.snapshot() });
    expect(writing).toContain("Writing a reply, 100 characters, 21 s");
    expect(writing).not.toContain("no data for");
    // Silence is counted from the last chunk of any kind
    expect(
      line({ now: 102_000, turnStart: 0, step: store.snapshot() }),
    ).toContain("no data for 20 s, the server may be stalled");
  });

  it("does not count a chunk that arrives after the reply has ended", () => {
    const store = new ActivityStore(T0);
    store.end(T0);
    store.heard(T0 + 10);
    expect(store.snapshot().lastDataAt).toBeUndefined();
  });

  it("carries the provider's whole-call note to every step", () => {
    const store = new ActivityStore(T0);
    store.begin(T0, true);
    store.data("writing", 1, T0 + 1);
    expect(store.snapshot().toolCallsArriveWhole).toBe(true);
  });
});
