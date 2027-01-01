import type { ToolCallState } from "core";
import { newOutputMeter, noteOutput } from "core/llm/outputRate";
import { describe, expect, it } from "vitest";
import type {
  ChatHistoryItemWithMessageId,
  RetryNoticeState,
} from "../redux/slices/sessionSlice";
import {
  activityKey,
  activityPhase,
  describeActivity,
  formatCount,
  formatElapsed,
  runningText,
  SILENCE_HINT_MS,
  toolCallProgress,
  toolCallsArriveWhole,
  type ActivityInput,
} from "./streamActivity";

const T0 = 1_000_000;

function input(over: Partial<ActivityInput> = {}): ActivityInput {
  return {
    stream: { sentAt: T0, silenceLimitMs: 120_000 },
    running: [],
    generated: 0,
    done: 0,
    ...over,
  };
}

function assistant(
  content: string,
  extra: Partial<ChatHistoryItemWithMessageId> = {},
): ChatHistoryItemWithMessageId {
  return {
    message: { id: "a", role: "assistant", content },
    contextItems: [],
    createdAt: T0,
    ...extra,
  };
}

function call(
  name: string,
  args: string,
  parsedArgs: Record<string, unknown>,
  over: Partial<ToolCallState> = {},
): ToolCallState {
  return {
    toolCallId: `id-${name}`,
    status: "generating",
    toolCall: {
      id: `id-${name}`,
      type: "function",
      function: { name, arguments: args },
    },
    parsedArgs,
    ...over,
  };
}

describe("formatting", () => {
  it("counts at a glance and keeps seconds whole", () => {
    expect(formatCount(900)).toBe("900");
    expect(formatCount(1200)).toBe("1.2k");
    expect(formatCount(2000)).toBe("2k");
    expect(formatCount(34_400)).toBe("34k");
    expect(formatCount(1_250_000)).toBe("1.3M");
    expect(formatElapsed(12_900)).toBe("12 s");
    expect(formatElapsed(125_000)).toBe("2 min 5 s");
    expect(formatElapsed(120_000)).toBe("2 min");
  });
});

describe("describeActivity", () => {
  it("says Generating with no number when the request set no clock", () => {
    const a = describeActivity(input({ stream: undefined }), T0 + 60_000);
    expect(a.phase).toBe("generating");
    expect(a.text).toBe("Generating");
  });

  it("waits for the first token, with seconds only from 3 s on", () => {
    const i = input({ last: assistant("") });
    expect(describeActivity(i, T0 + 2_900).text).toBe(
      "Waiting for the first token",
    );
    expect(describeActivity(i, T0 + 12_000).text).toBe(
      "Waiting for the first token, 12 s",
    );
  });

  it("never gives a silence hint before the first data: reading a prompt can take minutes", () => {
    const a = describeActivity(input({ last: assistant("") }), T0 + 600_000);
    expect(a.hint).toBeUndefined();
  });

  it("shows the server's prompt progress while it reads", () => {
    const a = describeActivity(
      input({
        promptProgress: {
          total: 300_000,
          cache: 120_000,
          processed: 180_000,
          timeMs: 20_000,
        },
      }),
      T0 + 5_000,
    );
    expect(a.phase).toBe("reading");
    expect(a.text).toContain("Reading the prompt: 60k of 180k tokens");
  });

  it("thinks, timed from the thinking block's start", () => {
    const thinking: ChatHistoryItemWithMessageId = {
      message: { id: "t", role: "thinking", content: "hmm" },
      contextItems: [],
      createdAt: T0 + 1_000,
    };
    const a = describeActivity(
      input({
        stream: { sentAt: T0, lastDataAt: T0 + 9_000 },
        last: thinking,
      }),
      T0 + 9_000,
    );
    expect(a.phase).toBe("thinking");
    expect(a.text).toBe("Thinking, 8 s");
    expect(a.announcement).toBe("Thinking");
  });

  it("thinks inside <think> tags, timed from the reasoning start", () => {
    const a = describeActivity(
      input({
        stream: { sentAt: T0, lastDataAt: T0 + 4_000 },
        last: assistant("", {
          reasoning: { active: true, text: "x", startAt: T0 },
        }),
      }),
      T0 + 4_000,
    );
    expect(a.text).toBe("Thinking, 4 s");
  });

  it("writes a reply, counting the characters that arrived", () => {
    const a = describeActivity(
      input({
        stream: { sentAt: T0, lastDataAt: T0 + 2_000 },
        last: assistant("x".repeat(1234)),
      }),
      T0 + 2_000,
    );
    expect(a.phase).toBe("writing");
    expect(a.text).toBe("Writing a reply, 1.2k characters");
  });

  it("writes a tool call: its target once whole, and the lines so far", () => {
    const contents = Array.from({ length: 340 }, (_, i) => `line ${i}`).join(
      "\n",
    );
    const raw = JSON.stringify({ filepath: "src/foo.ts", contents }).slice(
      0,
      -2,
    );
    const a = describeActivity(
      input({
        stream: { sentAt: T0, lastDataAt: T0 + 20_000 },
        last: assistant("", {
          toolCallStates: [
            call("create_new_file", raw, { filepath: "src/foo.ts", contents }),
          ],
        }),
      }),
      T0 + 20_000,
      T0 + 6_000,
    );
    expect(a.phase).toBe("tool-call");
    // The action itself (its kind, path and lines) is on the actions line
    expect(a.text).toBe("Receiving an action, 14 s");
    expect(a.announcement).toBe("New file, writing a file");
  });

  it("does not show a path that is still being written", () => {
    const p = toolCallProgress(
      call("create_new_file", '{"filepath": "src/fo', { filepath: "src/fo" }),
    );
    expect(p.target).toBeUndefined();
    expect(p.complete).toBe(false);
  });

  it("shows a terminal command's first line, masked", () => {
    const command = "API_TOKEN=sk-abcdefghijklmnopqrstuvwx npm test\necho done";
    const raw = JSON.stringify({ command });
    const p = toolCallProgress(call("run_terminal_command", raw, { command }));
    expect(p.target).toContain("npm test");
    expect(p.target).not.toContain("sk-abcdefghijklmnopqrstuvwx");
    expect(p.target).not.toContain("echo done");
    expect(p.complete).toBe(true);
    expect(p.lines).toBe(2);
  });

  it("counts characters for a tool it knows no content of", () => {
    const raw = '{"query": "foo", "limit": 1';
    const p = toolCallProgress(call("grep_search", raw, { query: "foo" }));
    expect(p.chars).toBe(raw.length);
    expect(p.lines).toBeUndefined();
  });

  it("says a call that arrived whole was received, with no running count", () => {
    const raw = JSON.stringify({ filepath: "a.ts", contents: "a\nb" });
    const a = describeActivity(
      input({
        stream: {
          sentAt: T0,
          lastDataAt: T0 + 30_000,
          toolCallsArriveWhole: true,
        },
        last: assistant("", {
          toolCallStates: [
            call("create_new_file", raw, {
              filepath: "a.ts",
              contents: "a\nb",
            }),
          ],
        }),
      }),
      T0 + 30_000,
    );
    expect(a.text).toBe("Received an action");
  });

  it("hints at a silence after the stall threshold, as a hint, with the turn's limit", () => {
    const i = input({
      stream: { sentAt: T0, lastDataAt: T0 + 1_000, silenceLimitMs: 120_000 },
      last: assistant("hello"),
    });
    expect(
      describeActivity(i, T0 + 1_000 + SILENCE_HINT_MS - 1).hint,
    ).toBeUndefined();
    const a = describeActivity(i, T0 + 21_000);
    expect(a.text).toBe("Writing a reply, 5 characters");
    expect(a.hint).toBe("no data for 20 s, the server may be stalled");
    expect(a.hintDetail).toContain("ends on its own after 2 minutes");
    // Never asks for the same thing again
    expect(`${a.hint} ${a.hintDetail}`).not.toMatch(/retry|try again/i);
    // The announcement has no number, so it is said once per silence
    expect(a.announcement).not.toMatch(/\d/);
    expect(describeActivity(i, T0 + 40_000).announcement).toBe(a.announcement);
  });

  it("with a provider that sends tool calls whole, says the silence may be a call being written", () => {
    const a = describeActivity(
      input({
        stream: {
          sentAt: T0,
          lastDataAt: T0 + 1_000,
          toolCallsArriveWhole: true,
        },
        last: assistant("Let me write the file."),
      }),
      T0 + 31_000,
    );
    expect(a.phase).toBe("writing");
    expect(a.hint).toBe("no data for 30 s, actions arrive whole");
    // No size or rate is made up for the call that has not arrived
    expect(a.text).toBe("Writing a reply, 22 characters");
  });

  it("runs a tool, timed from when it started", () => {
    const running = call(
      "read_file",
      "{}",
      {},
      {
        status: "calling",
        startedAt: T0 + 1_000,
      },
    );
    const a = describeActivity(input({ running: [running] }), T0 + 5_000);
    expect(a.phase).toBe("running");
    expect(a.text).toBe("Running an action, 4 s");
    expect(a.hint).toBeUndefined();
  });

  it("checks written calls after the stream ends, then sends their results", () => {
    const ended = { sentAt: T0, lastDataAt: T0 + 1_000, endedAt: T0 + 1_000 };
    expect(
      describeActivity(input({ stream: ended, generated: 2 }), T0 + 2_000).text,
    ).toBe("Checking the actions before they run");
    expect(
      describeActivity(input({ stream: ended, done: 1 }), T0 + 2_000).text,
    ).toBe("Sending the results to the model");
    // A stream that ended is not silent
    expect(
      describeActivity(input({ stream: ended }), T0 + 60_000).hint,
    ).toBeUndefined();
  });

  it("names the step of the check that runs, timed from when that step began", () => {
    const at = (step: string, generated = 1) =>
      describeActivity(
        input({
          stream: {
            sentAt: T0,
            lastDataAt: T0 + 1_000,
            endedAt: T0 + 1_000,
            checkStep: { step: step as never, since: T0 + 2_000 },
          },
          generated,
        }),
        T0 + 14_000,
        T0 + 1_000,
      );
    expect(at("arguments").text).toBe("Checking the action's arguments, 12 s");
    expect(at("edit-file").text).toBe("Reading the file for the edit, 12 s");
    expect(at("rules", 3).text).toBe("Checking your rules for 3 actions, 12 s");
    expect(at("reviewer").text).toBe(
      "Asking the reviewer model about the action, 12 s",
    );
    expect(at("audit").text).toBe("Recording the refused action, 12 s");
    // A call left waiting while nothing checks it keeps the general line,
    // with the time since the stream ended
    expect(
      describeActivity(
        input({
          stream: { sentAt: T0, lastDataAt: T0 + 1_000, endedAt: T0 + 1_000 },
          generated: 1,
        }),
        T0 + 14_000,
        T0 + 9_000,
      ).text,
    ).toBe("Checking the action before it runs, 13 s");
  });

  it("compacts, timed from when the line saw it start", () => {
    const a = describeActivity(input({ compacting: true }), T0 + 9_000, T0);
    expect(a.text).toBe("Compacting the conversation, 9 s");
  });

  it("keeps the recovery hold's line and adds seconds after 10 s", () => {
    const i = input({ recoveryHold: true });
    expect(describeActivity(i, T0 + 9_000, T0).text).toBe(
      "Checking the reply for a tool request",
    );
    expect(describeActivity(i, T0 + 12_000, T0).text).toBe(
      "Checking the reply for a tool request (12 s)",
    );
  });

  describe("a retry wait", () => {
    // A 429 at T0 + 1 s: core waits 8 s before attempt 2 of 5
    const notice: RetryNoticeState = {
      attempt: 2,
      of: 5,
      waitMs: 8_000,
      reason: "rate limited",
      deadline: T0 + 9_000,
    };

    it("counts down to the next try from the deadline, with core's numbers", () => {
      const i = input({ retryNotice: notice });
      expect(activityPhase(i, T0 + 1_000)).toBe("retrying");
      expect(describeActivity(i, T0 + 1_000).text).toBe(
        "Rate limited: retrying in 8 s (attempt 2 of 5)",
      );
      expect(describeActivity(i, T0 + 4_500).text).toBe(
        "Rate limited: retrying in 5 s (attempt 2 of 5)",
      );
      expect(describeActivity(i, T0 + 8_900).text).toBe(
        "Rate limited: retrying in 1 s (attempt 2 of 5)",
      );
    });

    it("returns to the phase line when the wait is over, without core's word", () => {
      const i = input({ retryNotice: notice });
      const after = describeActivity(i, T0 + 9_000);
      expect(after.phase).toBe("waiting");
      expect(after.text).toBe("Waiting for the first token, 9 s");
      expect(activityKey(i, T0 + 9_000)).toBe("waiting");
    });

    it("gives way to what arrives once core clears it", () => {
      const i = input({
        stream: { sentAt: T0, lastDataAt: T0 + 10_000 },
        last: assistant("hello"),
      });
      expect(activityPhase(i, T0 + 5_000)).toBe("writing");
    });

    it("says each reason in fixed words, and is announced without the countdown", () => {
      const at = (reason: RetryNoticeState["reason"]) =>
        describeActivity(
          input({ retryNotice: { ...notice, reason } }),
          T0 + 2_000,
        );
      expect(at("server overloaded").text).toBe(
        "Server overloaded: retrying in 7 s (attempt 2 of 5)",
      );
      expect(at("connection lost").text).toMatch(/^Connection lost: /);
      expect(at("server error").text).toMatch(/^Server error: /);
      const a = at("rate limited");
      expect(a.announcement).toBe("Rate limited, retrying (attempt 2 of 5)");
      expect(
        describeActivity(input({ retryNotice: notice }), T0 + 6_000)
          .announcement,
      ).toBe(a.announcement);
      expect(a.hint).toBeUndefined();
    });

    it("changes its key with the attempt, not with the countdown", () => {
      const i = input({ retryNotice: notice });
      expect(activityKey(i, T0 + 1_000)).toBe(activityKey(i, T0 + 5_000));
      expect(
        activityKey(input({ retryNotice: { ...notice, attempt: 3 } }), T0),
      ).not.toBe(activityKey(i, T0));
    });

    it("a wait of nothing shows no countdown", () => {
      const i = input({
        retryNotice: { ...notice, waitMs: 0, deadline: T0 + 1_000 },
      });
      expect(activityPhase(i, T0 + 1_000)).toBe("waiting");
    });
  });

  it("changes its key when the phase or the call being written changes, not as it grows", () => {
    const one = call("create_new_file", '{"a', {});
    const grown = { ...one, toolCall: { ...one.toolCall } };
    grown.toolCall.function = { name: "create_new_file", arguments: '{"ab' };
    const base = { stream: { sentAt: T0, lastDataAt: T0 } };
    const k1 = activityKey(
      input({ ...base, last: assistant("", { toolCallStates: [one] }) }),
    );
    const k2 = activityKey(
      input({ ...base, last: assistant("", { toolCallStates: [grown] }) }),
    );
    const k3 = activityKey(input({ ...base, last: assistant("hi") }));
    expect(k1).toBe(k2);
    expect(k3).not.toBe(k1);
    expect(activityPhase(input({ ...base, last: assistant("hi") }))).toBe(
      "writing",
    );
  });
});

describe("the live output rate on the line", () => {
  /** `perSecond` characters a second from T0 + `from` to T0 + `to` */
  function meter(from: number, to: number, perSecond = 400) {
    const m = newOutputMeter();
    for (let t = from; t <= to; t += 100) noteOutput(m, T0 + t, perSecond / 10);
    return m;
  }
  const writing = (to: number, over: object = {}) =>
    input({
      stream: {
        sentAt: T0,
        lastDataAt: T0 + to,
        silenceLimitMs: 120_000,
        output: meter(1_000, to),
        ...over,
      },
      last: assistant("hello"),
    });

  it("adds the rate to a reply being written, as an estimate said with about", () => {
    const a = describeActivity(writing(6_000), T0 + 6_000);
    expect(a.text).toMatch(
      /^Writing a reply, 5 characters, about 1\d\d tok\/s$/,
    );
  });

  it("gives no rate in the first second of output", () => {
    const a = describeActivity(writing(1_800), T0 + 1_800);
    expect(a.text).toBe("Writing a reply, 5 characters");
  });

  it("says a measured rate without about when the provider counts as it streams", () => {
    const output = newOutputMeter();
    for (let i = 0; i <= 40; i++) {
      noteOutput(output, T0 + 1_000 + i * 100, 40, 1 + i * 5);
    }
    const a = describeActivity(
      input({
        stream: { sentAt: T0, lastDataAt: T0 + 5_000, output },
        last: assistant("hello"),
      }),
      T0 + 5_000,
    );
    expect(a.text).toBe("Writing a reply, 5 characters, 50 tok/s");
  });

  it("adds it to thinking and to a tool call being written", () => {
    const thinking = describeActivity(
      input({
        stream: {
          sentAt: T0,
          lastDataAt: T0 + 6_000,
          output: meter(1_000, 6_000),
        },
        last: {
          message: { id: "t", role: "thinking", content: "hm" },
          contextItems: [],
          createdAt: T0 + 1_000,
        },
      }),
      T0 + 6_000,
    );
    expect(thinking.text).toMatch(/^Thinking, 5 s, about 1\d\d tok\/s$/);

    const tool = describeActivity(
      input({
        stream: {
          sentAt: T0,
          lastDataAt: T0 + 6_000,
          output: meter(1_000, 6_000),
        },
        last: assistant("", {
          toolCallStates: [
            call("create_new_file", '{"filepath": "a.ts", "contents": "x', {
              filepath: "a.ts",
              contents: "x",
            }),
          ],
        }),
      }),
      T0 + 6_000,
    );
    expect(tool.text).toMatch(/^Receiving an action, about 1\d\d tok\/s$/);
  });

  it("gives a call that has arrived whole no rate: nothing is being written", () => {
    const a = describeActivity(
      input({
        stream: {
          sentAt: T0,
          lastDataAt: T0 + 6_000,
          output: meter(1_000, 6_000),
        },
        last: assistant("", {
          toolCallStates: [
            call("create_new_file", '{"filepath": "a.ts", "contents": "x"}', {
              filepath: "a.ts",
              contents: "x",
            }),
          ],
        }),
      }),
      T0 + 6_000,
    );
    expect(a.text).not.toContain("tok/s");
  });

  it("lets the rate fall and go when the stream is quiet, then says no data instead", () => {
    const i = writing(6_000);
    const rateAt = (ms: number) =>
      Number(/about ([\d.]+) tok/.exec(describeActivity(i, T0 + ms).text)?.[1]);
    expect(rateAt(7_500)).toBeLessThan(rateAt(6_000));
    // The window is empty: no rate, and not yet a stall
    const quiet = describeActivity(i, T0 + 12_000);
    expect(quiet.text).toBe("Writing a reply, 5 characters");
    expect(quiet.hint).toBeUndefined();
    // A stall: the silence, and never a rate beside it
    const stalled = describeActivity(i, T0 + 6_000 + SILENCE_HINT_MS);
    expect(stalled.hint).toBe("no data for 15 s, the server may be stalled");
    expect(stalled.text).toBe("Writing a reply, 5 characters");
    const later = describeActivity(i, T0 + 18_000 + SILENCE_HINT_MS);
    expect(later.hint).toBe("no data for 27 s, the server may be stalled");
    expect(`${later.text} ${later.hint}`).not.toContain("tok/s");
  });

  it("shows no rate once the stream has ended or a tool runs", () => {
    const ended = describeActivity(
      writing(6_000, { endedAt: T0 + 6_100 }),
      T0 + 6_200,
    );
    expect(ended.text).not.toContain("tok/s");
  });
});

describe("toolCallsArriveWhole", () => {
  it("knows the providers whose adapters send a call only when it is whole", () => {
    expect(toolCallsArriveWhole({ provider: "ollama", model: "qwen3" })).toBe(
      true,
    );
    expect(toolCallsArriveWhole({ provider: "gemini", model: "x" })).toBe(true);
    expect(
      toolCallsArriveWhole({ provider: "vertexai", model: "gemini-2.5-pro" }),
    ).toBe(true);
    expect(
      toolCallsArriveWhole({ provider: "vertexai", model: "claude-sonnet" }),
    ).toBe(false);
    expect(toolCallsArriveWhole({ provider: "anthropic", model: "x" })).toBe(
      false,
    );
    expect(toolCallsArriveWhole({ provider: "openai", model: "x" })).toBe(
      false,
    );
    expect(toolCallsArriveWhole(undefined)).toBe(false);
  });
});

describe("runningText", () => {
  const running = (id: string, name: string, startedAt?: number, args = {}) =>
    call(name, JSON.stringify(args), args, {
      toolCallId: id,
      status: "calling",
      startedAt,
    });

  it("counts the actions and times the one that started first", () => {
    const text = runningText(
      [
        running("b", "grep_search", T0 + 5_000),
        running("a", "code_navigation", T0),
        running("c", "fetch_url_content", T0 + 9_000),
      ],
      T0 + 42_000,
    );
    expect(text).toBe("Running 3 actions, 42 s");
  });

  it("gives no seconds before 3 s, and uses the line's own start when a call has no startedAt", () => {
    expect(runningText([running("a", "read_file", T0)], T0 + 2_000)).toBe(
      "Running an action",
    );
    expect(
      runningText([running("a", "read_file", undefined)], T0 + 9_000, T0),
    ).toBe("Running an action, 9 s");
  });

  it("says how long read_command_output may wait, and only when it says so", () => {
    expect(
      runningText(
        [running("r", "read_command_output", T0, { waitSeconds: 60 })],
        T0 + 12_000,
      ),
    ).toBe("Waiting up to 60 s for the command to finish, 12 s");
    expect(
      runningText(
        [running("r", "read_command_output", T0, { waitSeconds: "300" })],
        T0 + 1_000,
      ),
    ).toBe("Waiting up to 5 min for the command to finish");
    expect(
      runningText([running("r", "read_command_output", T0)], T0 + 1_000),
    ).toBe("Running an action");
  });
});
