import { act, fireEvent, screen } from "@testing-library/react";
import { Profiler } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MockIdeMessenger } from "../../../../context/MockIdeMessenger";
import {
  newSession,
  setToolCallCalling,
  updateHistoryItemAtIndex,
  noteStreamEnded,
  noteStreamSent,
  setActive,
  setInactive,
  setPromptProgress,
  setRecoveryHold,
  streamUpdate,
} from "../../../../redux/slices/sessionSlice";
import { useAppSelector } from "../../../../redux/hooks";
import { setupStore } from "../../../../redux/store";
import { renderWithProviders } from "../../../../util/test/render";
import { getAnnouncement, resetAnnouncer } from "../../../a11y/announcer";
import { StreamingToolbar } from "./StreamingToolbar";

async function setup(onStop: (fromKeyboard: boolean) => void = vi.fn()) {
  const ideMessenger = new MockIdeMessenger();
  const store = setupStore({ ideMessenger });
  await renderWithProviders(<StreamingToolbar onStop={onStop} />, {
    store,
    mockIdeMessenger: ideMessenger,
  });
  return store;
}

describe("StreamingToolbar", () => {
  it("says Generating while there is no prompt progress", async () => {
    await setup();
    expect(screen.getByText("Generating")).toBeTruthy();
    expect(screen.queryByTestId("prompt-progress")).toBeNull();
  });

  it("shows how far a local server is in reading the prompt, until it stops", async () => {
    const store = await setup();
    await act(async () => {
      store.dispatch(
        setPromptProgress({
          total: 300_000,
          cache: 120_000,
          processed: 180_000,
          timeMs: 20_000,
        }),
      );
    });
    expect(screen.getByTestId("prompt-progress").textContent).toContain(
      "Reading the prompt: 60k of 180k tokens, 120k from the cache",
    );

    await act(async () => {
      store.dispatch(setInactive());
    });
    expect(screen.queryByTestId("prompt-progress")).toBeNull();
  });

  it("says the reply is being checked while it is held for tool call recovery, and clears when the hold ends", async () => {
    const store = await setup();
    await act(async () => {
      store.dispatch(setRecoveryHold(true));
    });
    expect(screen.getByTestId("recovery-hold").textContent).toContain(
      "Checking the reply for a tool request",
    );
    expect(screen.queryByText("Generating")).toBeNull();

    await act(async () => {
      store.dispatch(setRecoveryHold(false));
    });
    expect(screen.queryByTestId("recovery-hold")).toBeNull();
    expect(screen.getByText("Generating")).toBeTruthy();
  });

  it("clears the hold line when the stream is stopped or fails", async () => {
    const store = await setup();
    await act(async () => {
      store.dispatch(setRecoveryHold(true));
    });
    await act(async () => {
      store.dispatch(setInactive());
    });
    expect(screen.queryByTestId("recovery-hold")).toBeNull();
  });

  it("adds the elapsed seconds to the hold line after 10 s, not before", async () => {
    vi.useFakeTimers();
    try {
      const store = await setup();
      await act(async () => {
        store.dispatch(setRecoveryHold(true));
      });
      await act(async () => {
        vi.advanceTimersByTime(9_000);
      });
      expect(screen.getByTestId("recovery-hold").textContent).not.toContain(
        " s)",
      );
      await act(async () => {
        vi.advanceTimersByTime(3_000);
      });
      expect(screen.getByTestId("recovery-hold").textContent).toContain(
        "(12 s)",
      );
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("StreamingToolbar activity line", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    resetAnnouncer();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const line = () => screen.getByTestId("stream-activity");
  const tick = async (ms: number) => {
    await act(async () => {
      vi.advanceTimersByTime(ms);
    });
  };

  /** A turn with the person's message and an empty reply, request sent */
  async function streaming(
    options: {
      toolCallsArriveWhole?: boolean;
      onStop?: (fromKeyboard: boolean) => void;
    } = {},
  ) {
    const store = await setup(options.onStop);
    await act(async () => {
      store.dispatch(
        newSession({
          sessionId: "s",
          title: "t",
          workspaceDirectory: "",
          history: [
            { message: { role: "user", content: "hi" }, contextItems: [] },
            { message: { role: "assistant", content: "" }, contextItems: [] },
          ],
        } as any),
      );
      store.dispatch(setActive());
      store.dispatch(
        noteStreamSent({
          sentAt: Date.now(),
          silenceLimitMs: 120_000,
          toolCallsArriveWhole: options.toolCallsArriveWhole,
        }),
      );
    });
    return store;
  }

  const toolDelta = (args: string, withName = false) => ({
    role: "assistant" as const,
    content: "",
    toolCalls: [
      {
        ...(withName && { id: "c1" }),
        type: "function" as const,
        function: {
          ...(withName && { name: "create_new_file" }),
          arguments: args,
        },
      },
    ],
  });

  it("waits for the first token and counts the seconds from 3 s on", async () => {
    await streaming();
    expect(line().textContent).toContain("Waiting for the first token");
    await tick(2_000);
    expect(line().textContent).not.toContain(" s");
    await tick(10_000);
    expect(line().textContent).toContain("Waiting for the first token, 12 s");
  });

  it("says an action is arriving while a tool call's arguments stream, and for how long", async () => {
    const store = await streaming();
    await act(async () => {
      store.dispatch(
        streamUpdate([toolDelta('{"filepath": "src/foo.ts", ', true)]),
      );
    });
    expect(line().dataset.phase).toBe("tool-call");
    expect(line().textContent).toContain("Receiving an action");

    // Many deltas between two ticks: the numbers follow the tick, not each one
    await act(async () => {
      store.dispatch(streamUpdate([toolDelta('"contents": "a')]));
      for (let i = 0; i < 9; i++) {
        store.dispatch(streamUpdate([toolDelta("\\nline")]));
      }
    });
    await tick(3_000);
    expect(line().textContent).toContain("Receiving an action, 3 s");
  });

  it("hints at a silence without moving or disabling Stop, and Stop still stops", async () => {
    const onStop = vi.fn();
    const store = await streaming({ onStop });
    await act(async () => {
      store.dispatch(
        streamUpdate([{ role: "assistant", content: "Working on it" }]),
      );
    });
    const stop = screen.getByRole("button", { name: /stop/i });
    await tick(16_000);
    expect(screen.getByTestId("activity-hint").textContent).toContain(
      "No data for 16 s, the server may be stalled",
    );
    // The same button, still there, and a pointer click stops at once
    expect(screen.getByRole("button", { name: /stop/i })).toBe(stop);
    expect(stop.className).toContain("shrink-0");
    fireEvent.click(stop, { detail: 1 });
    expect(onStop).toHaveBeenCalledWith(false);
  });

  it("with a provider that sends tool calls whole, says so instead of a count", async () => {
    const store = await streaming({ toolCallsArriveWhole: true });
    await act(async () => {
      store.dispatch(streamUpdate([{ role: "assistant", content: "Ok." }]));
    });
    await tick(20_000);
    expect(line().textContent).toContain("Writing a reply, 3 characters");
    expect(line().textContent).toContain(
      "No data for 20 s, actions arrive whole",
    );
  });

  /** A reply streaming at 400 characters a second for `ms`, a batch every 50 ms */
  async function write(
    store: Awaited<ReturnType<typeof streaming>>,
    ms: number,
  ) {
    for (let t = 0; t < ms; t += 50) {
      await act(async () => {
        store.dispatch(
          streamUpdate([{ role: "assistant", content: "x".repeat(20) }]),
        );
        vi.advanceTimersByTime(50);
      });
    }
  }

  it("shows the output rate while a reply streams, labelled as an estimate", async () => {
    const store = await streaming();
    await write(store, 500);
    // Under a second of output: no rate yet
    expect(line().textContent).not.toContain("tok/s");
    await write(store, 3_500);
    // 400 characters a second, at four characters a token
    expect(line().textContent).toMatch(
      /Writing a reply, 1\.6k characters, about 1\d\d tok\/s/,
    );
    expect(line().getAttribute("title")).toMatch(/about 1\d\d tok\/s/);
  });

  it("lets the rate fall and clear when the stream goes quiet, then says no data, and resumes", async () => {
    const store = await streaming();
    await write(store, 4_000);
    const rate = () =>
      Number(/about ([\d.]+) tok\/s/.exec(line().textContent ?? "")?.[1]);
    const live = rate();
    expect(live).toBeGreaterThan(90);
    await tick(1_500);
    expect(rate()).toBeLessThan(live);
    await tick(2_000);
    // Nothing in the last three seconds: no rate is shown, not the last one
    expect(line().textContent).not.toContain("tok/s");
    expect(screen.queryByTestId("activity-hint")).toBeNull();
    await tick(11_500);
    expect(screen.getByTestId("activity-hint").textContent).toContain(
      "No data for 15 s",
    );
    expect(line().textContent).not.toContain("tok/s");
    await tick(5_000);
    expect(screen.getByTestId("activity-hint").textContent).toContain(
      "No data for 20 s",
    );
    // Data again: the silence goes and a rate returns
    await write(store, 2_000);
    expect(screen.queryByTestId("activity-hint")).toBeNull();
    expect(line().textContent).toMatch(/about \d+ tok\/s/);
  });

  it("updates the rate on its tick, not on every batch, and never renders the message list", async () => {
    let toolbarRenders = 0;
    let listRenders = 0;
    // What the chat's message list reads: the history's length and each item
    function MessageList() {
      listRenders++;
      const count = useAppSelector((state) => state.session.history.length);
      return <div data-testid="message-list">{count}</div>;
    }
    const ideMessenger = new MockIdeMessenger();
    const store = setupStore({ ideMessenger });
    await renderWithProviders(
      <>
        <MessageList />
        <Profiler id="toolbar" onRender={() => toolbarRenders++}>
          <StreamingToolbar onStop={vi.fn()} />
        </Profiler>
      </>,
      { store, mockIdeMessenger: ideMessenger },
    );
    await act(async () => {
      store.dispatch(
        newSession({
          sessionId: "s",
          title: "t",
          workspaceDirectory: "",
          history: [
            { message: { role: "user", content: "hi" }, contextItems: [] },
            { message: { role: "assistant", content: "" }, contextItems: [] },
          ],
        } as any),
      );
      store.dispatch(setActive());
      store.dispatch(noteStreamSent({ sentAt: Date.now() }));
    });
    await write(store, 2_000);
    toolbarRenders = 0;
    listRenders = 0;

    // Two seconds of a fast stream: 40 batches, each changing the rate
    await write(store, 2_000);
    expect(line().textContent).toMatch(/about 1\d\d tok\/s/);
    // A few times a second at most (the 500 ms tick), not once per batch
    expect(toolbarRenders).toBeGreaterThan(0);
    expect(toolbarRenders).toBeLessThanOrEqual(6);
    expect(listRenders).toBe(0);

    // The rate falling and the silence showing render the line only
    await tick(20_000);
    expect(screen.getByTestId("activity-hint").textContent).toContain(
      "No data for 20 s",
    );
    expect(listRenders).toBe(0);
  });

  it("checks the written calls once the stream has ended", async () => {
    const store = await streaming();
    await act(async () => {
      store.dispatch(streamUpdate([{ role: "assistant", content: "Done." }]));
      store.dispatch(noteStreamEnded());
    });
    await tick(60_000);
    expect(line().textContent).toContain("Finishing the reply");
    expect(screen.queryByTestId("activity-hint")).toBeNull();
  });

  it("is not a live region, and announces phase changes politely, at most every 5 s", async () => {
    const store = await streaming();
    expect(line().closest("[aria-live]")).toBeNull();
    expect(line().getAttribute("role")).toBeNull();

    await act(async () => {
      store.dispatch(
        streamUpdate([{ role: "thinking", content: "Let me see" } as any]),
      );
    });
    await tick(0);
    expect(getAnnouncement("polite").text).toBe("Thinking");
    expect(getAnnouncement("assertive").text).toBe("");
    const seq = getAnnouncement("polite").seq;

    // A tool call right after: said when 5 s have passed, not before
    await act(async () => {
      store.dispatch(
        streamUpdate([toolDelta('{"filepath": "a.ts", "contents": "x', true)]),
      );
    });
    await tick(1_000);
    expect(getAnnouncement("polite").seq).toBe(seq);
    await tick(4_500);
    expect(getAnnouncement("polite").text).toBe("New file, writing a file");

    // Growing arguments are not announced
    const after = getAnnouncement("polite").seq;
    await act(async () => {
      store.dispatch(streamUpdate([toolDelta("more")]));
    });
    await tick(6_000);
    expect(getAnnouncement("polite").seq).toBe(after);
  });

  it("counts the running actions and their time from when the first started, ticking each second", async () => {
    const store = await streaming();
    const running = (id: string, name: string, args: object) =>
      ({
        toolCallId: id,
        status: "generated",
        toolCall: {
          id,
          type: "function",
          function: { name, arguments: JSON.stringify(args) },
        },
        parsedArgs: args,
      }) as any;
    await act(async () => {
      store.dispatch(
        updateHistoryItemAtIndex({
          index: 1,
          updates: {
            toolCallStates: [
              running("a", "code_navigation", { symbol: "x" }),
              running("b", "grep_search", { query: "y" }),
            ],
          },
        } as any),
      );
      store.dispatch(noteStreamEnded());
      store.dispatch(setToolCallCalling({ toolCallId: "a" }));
    });
    await tick(2_000);
    await act(async () => {
      store.dispatch(setToolCallCalling({ toolCallId: "b" }));
    });
    expect(line().textContent).toContain("Running 2 actions");
    await tick(40_000);
    expect(line().textContent).toContain("Running 2 actions, 42 s");
    await tick(1_000);
    expect(line().textContent).toContain(", 43 s");
    // A running tool is not a silent stream
    expect(screen.queryByTestId("activity-hint")).toBeNull();
  });

  it("says how long read_command_output may wait, from its argument", async () => {
    const store = await streaming();
    await act(async () => {
      store.dispatch(
        updateHistoryItemAtIndex({
          index: 1,
          updates: {
            toolCallStates: [
              {
                toolCallId: "r",
                status: "generated",
                toolCall: {
                  id: "r",
                  type: "function",
                  function: {
                    name: "read_command_output",
                    arguments: '{"waitSeconds": 60}',
                  },
                },
                parsedArgs: { waitSeconds: 60 },
              },
            ],
          },
        } as any),
      );
      store.dispatch(noteStreamEnded());
      store.dispatch(setToolCallCalling({ toolCallId: "r" }));
    });
    await tick(12_000);
    expect(line().textContent).toContain(
      "Waiting up to 60 s for the command to finish, 12 s",
    );
  });
});
