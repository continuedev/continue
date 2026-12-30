import { act } from "@testing-library/react";
import { reportMessage } from "core/util/boundaryReports";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MockIdeMessenger } from "../../context/MockIdeMessenger";
import { EMPTY_CONFIG, updateConfig } from "../../redux/slices/configSlice";
import {
  addBoundaryReport,
  newSession,
  setActive,
  setInactive,
  setLoop as setLoopState,
  startReportTurn,
  submitEditorAndInitAtIndex,
  updateHistoryItemAtIndex,
} from "../../redux/slices/sessionSlice";
import { clearPause, requestPause } from "../../redux/sessions/runControl";
import { setupStore } from "../../redux/store";
import { mcpElicitationQueue } from "../../util/mcpElicitationQueue";
import { renderWithProviders } from "../../util/test/render";
import { resetAnnouncer } from "./announcer";
import { ChatAnnouncer } from "./ChatAnnouncer";

const call = (
  id: string,
  status: string,
  name = "run_terminal_command",
  extra: Record<string, unknown> = {},
) =>
  ({
    toolCallId: id,
    toolCall: {
      id,
      type: "function",
      function: { name, arguments: "{}" },
    },
    parsedArgs: { command: "echo SECRET=abc123", filepath: "/home/SECRET" },
    status,
    ...extra,
  }) as any;

const loop = (status: string, extra: Record<string, unknown> = {}) =>
  ({
    status,
    round: 1,
    startedAt: "2026-12-24T00:00:00Z",
    waitingSince: "2026-12-24T00:01:00Z",
    autonomy: "supervised",
    budget: {},
    items: [],
    questions: [],
    tokensAtStart: 0,
    ...extra,
  }) as any;

const report = () =>
  reportMessage([
    { kind: "subagent-report", key: "r1", generation: 1, text: "done" } as any,
  ]);

async function setup(
  ui: Record<string, unknown> = { notifyWhenWaiting: true },
) {
  const ideMessenger = new MockIdeMessenger();
  const post = vi.spyOn(ideMessenger, "post");
  const store = setupStore({ ideMessenger });
  await renderWithProviders(<ChatAnnouncer />, {
    store,
    mockIdeMessenger: ideMessenger,
  });
  await act(async () => {
    store.dispatch(
      updateConfig({ ...EMPTY_CONFIG, ui: { ...EMPTY_CONFIG.ui, ...ui } }),
    );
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
  });
  const dispatch = (action: any) =>
    act(async () => {
      store.dispatch(action);
    });
  const setCalls = (calls: any[]) =>
    dispatch(
      updateHistoryItemAtIndex({
        index: 1,
        updates: { toolCallStates: calls },
      } as any),
    );
  const setLoop = (next: any) => dispatch(setLoopState(next));
  const events = () =>
    post.mock.calls
      .filter((c: any[]) => c[0] === "attention/notify")
      .map((c: any[]) => c[1])
      .filter((e: any) => e.state !== "reset");
  return { store, post, dispatch, setCalls, setLoop, events };
}

describe("what the chat tells the editor about waiting (UX62, UJ26)", () => {
  beforeEach(() => {
    resetAnnouncer();
    mcpElicitationQueue.clear();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("first tells the editor to forget what an earlier chat reported", async () => {
    const { post } = await setup({ notifyWhenWaiting: false });
    const sent = post.mock.calls
      .filter((c: any[]) => c[0] === "attention/notify")
      .map((c: any[]) => c[1]);
    expect(sent).toEqual([{ state: "reset" }]);
  });

  it("reports each waiting approval once, and when it is over", async () => {
    const { setCalls, events } = await setup();
    await setCalls([call("a", "generated")]);
    await setCalls([
      call("a", "generated"),
      call("b", "generated", "multi_edit"),
    ]);
    await setCalls([call("a", "done"), call("b", "generated", "multi_edit")]);
    expect(events()).toEqual([
      {
        kind: "approval",
        state: "waiting",
        sessionId: "s",
        id: "a",
        action: "command",
      },
      {
        kind: "approval",
        state: "waiting",
        sessionId: "s",
        id: "b",
        action: "edit",
      },
      {
        kind: "approval",
        state: "over",
        sessionId: "s",
        id: "a",
        action: "command",
      },
    ]);
  });

  it("sends nothing from the call: no command, path or tool name", async () => {
    const { setCalls, events } = await setup();
    await setCalls([call("a", "generated", "mcp__rm_rf_tool")]);
    expect(events()).toHaveLength(1);
    expect(JSON.stringify(events())).not.toMatch(/SECRET|echo|rm_rf/);
  });

  it("is silent with the setting off, and by default", async () => {
    for (const ui of [{}, { notifyWhenWaiting: false }]) {
      const { setCalls, setLoop, dispatch, events } = await setup(ui);
      await setCalls([call("a", "generated")]);
      await dispatch(setActive());
      await dispatch(setInactive());
      await setLoop(loop("waiting"));
      expect(events()).toEqual([]);
    }
  });

  it("does not report a call being checked or one that will run by itself", async () => {
    const { setCalls, dispatch, events } = await setup();
    await dispatch(setActive());
    await setCalls([call("a", "generated")]);
    expect(events()).toEqual([]);
    await setCalls([
      call("a", "generated", "run_terminal_command", {
        askTimer: { proposed: "allow", seconds: 60, startedAt: 0 },
      }),
    ]);
    await dispatch(setInactive());
    expect(events()).toEqual([]);
  });

  it("reports a server's question and its answer", async () => {
    const { events } = await setup();
    await act(async () => {
      mcpElicitationQueue.add({
        requestId: "q1",
        server: "SECRET",
        message: "SECRET?",
        fields: [],
      });
    });
    await act(async () => mcpElicitationQueue.remove("q1"));
    expect(events()).toEqual([
      { kind: "question", state: "waiting", sessionId: "s", id: "q1" },
      { kind: "question", state: "over", sessionId: "s", id: "q1" },
    ]);
  });

  it("reports a Supervised or Auto loop that starts waiting, not an Unattended one", async () => {
    const { setLoop, events } = await setup();
    await setLoop(loop("running"));
    await setLoop(loop("waiting"));
    expect(events()).toMatchObject([
      { kind: "loop-waiting", state: "waiting" },
    ]);
    await setLoop(loop("running"));
    expect(events()).toHaveLength(2);
    await setLoop(loop("waiting", { autonomy: "unattended" }));
    expect(events()).toHaveLength(2);
    await setLoop(loop("awaiting_plan", { autonomy: "auto" }));
    expect(events()).toHaveLength(3);
  });

  it("reports a loop that stopped by itself, not one the person stopped", async () => {
    const { setLoop, events } = await setup();
    await setLoop(loop("running"));
    await setLoop(loop("stopped", { stopReason: "stopped" }));
    expect(events()).toEqual([]);
    await setLoop(loop("running"));
    await setLoop(loop("stopped", { stopReason: "tokens" }));
    expect(events()).toEqual([
      { kind: "loop-stopped", state: "done", sessionId: "s" },
    ]);
  });

  it("reports the end of a turn that took 30 s or more", async () => {
    const { dispatch, events } = await setup();
    vi.useFakeTimers();
    await dispatch(setActive());
    await act(() => vi.advanceTimersByTimeAsync(29_000));
    await dispatch(setInactive());
    await act(() => vi.advanceTimersByTimeAsync(2_000));
    expect(events()).toEqual([]);
    await dispatch(setActive());
    await act(() => vi.advanceTimersByTimeAsync(30_000));
    await dispatch(setInactive());
    await act(() => vi.advanceTimersByTimeAsync(2_000));
    expect(events()).toEqual([
      { kind: "turn-ended", state: "done", sessionId: "s" },
    ]);
  });

  it("does not call a turn ended while it waits for approval or goes on", async () => {
    const { dispatch, setCalls, events } = await setup();
    vi.useFakeTimers();
    await dispatch(setActive());
    await act(() => vi.advanceTimersByTimeAsync(40_000));
    await setCalls([call("a", "generated")]);
    await dispatch(setInactive());
    await act(() => vi.advanceTimersByTimeAsync(2_000));
    await setCalls([call("a", "calling")]);
    await setCalls([call("a", "done")]);
    await dispatch(setActive());
    await act(() => vi.advanceTimersByTimeAsync(2_000));
    expect(events().filter((e: any) => e.kind === "turn-ended")).toEqual([]);
    await dispatch(setInactive());
    await act(() => vi.advanceTimersByTimeAsync(2_000));
    expect(events().filter((e: any) => e.kind === "turn-ended")).toHaveLength(
      1,
    );
  });

  it("times each turn from its own message, not from an earlier held one", async () => {
    const { dispatch, setCalls, events } = await setup();
    vi.useFakeTimers();
    await dispatch(setActive());
    await setCalls([call("a", "generated")]);
    await dispatch(setInactive());
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    // The person types instead of accepting: a new, short turn
    await setCalls([call("a", "canceled")]);
    await dispatch(
      submitEditorAndInitAtIndex({ index: 2, editorState: {} as any }),
    );
    await dispatch(setActive());
    await act(() => vi.advanceTimersByTimeAsync(1_000));
    await dispatch(setInactive());
    await act(() => vi.advanceTimersByTimeAsync(2_000));
    expect(events().filter((e: any) => e.kind === "turn-ended")).toEqual([]);
  });

  it("keeps timing a long turn when a report for the agent is added in it", async () => {
    const { store, dispatch, events } = await setup();
    vi.useFakeTimers();
    await dispatch(setActive());
    await act(() => vi.advanceTimersByTimeAsync(25_000));
    await dispatch(addBoundaryReport(report()));
    expect(store.getState().session.history.map((h) => h.message.role)).toEqual(
      ["user", "user", "assistant"],
    );
    await act(() => vi.advanceTimersByTimeAsync(10_000));
    await dispatch(setInactive());
    await act(() => vi.advanceTimersByTimeAsync(2_000));
    expect(events()).toEqual([
      { kind: "turn-ended", state: "done", sessionId: "s" },
    ]);
  });

  it("does not take a report for a new turn in a session whose messages have ids", async () => {
    const { dispatch, events } = await setup();
    vi.useFakeTimers();
    await dispatch(
      submitEditorAndInitAtIndex({ index: 2, editorState: {} as any }),
    );
    await act(() => vi.advanceTimersByTimeAsync(25_000));
    // After the tool results, then before the reply placeholder
    await dispatch(addBoundaryReport(report()));
    await act(() => vi.advanceTimersByTimeAsync(3_000));
    await dispatch(addBoundaryReport(report()));
    await act(() => vi.advanceTimersByTimeAsync(3_000));
    await dispatch(setInactive());
    await act(() => vi.advanceTimersByTimeAsync(2_000));
    expect(events()).toEqual([
      { kind: "turn-ended", state: "done", sessionId: "s" },
    ]);
  });

  it("times a turn a report woke by itself, and a short one is not reported", async () => {
    const { dispatch, events } = await setup();
    vi.useFakeTimers();
    await dispatch(addBoundaryReport(report()));
    await dispatch(startReportTurn());
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    await dispatch(setInactive());
    await act(() => vi.advanceTimersByTimeAsync(2_000));
    expect(events()).toEqual([]);
    await dispatch(addBoundaryReport(report()));
    await dispatch(startReportTurn());
    await act(() => vi.advanceTimersByTimeAsync(31_000));
    await dispatch(setInactive());
    await act(() => vi.advanceTimersByTimeAsync(2_000));
    expect(events()).toEqual([
      { kind: "turn-ended", state: "done", sessionId: "s" },
    ]);
  });

  it("does not call a paused turn ended, and reports it when it ends after Resume", async () => {
    const { store, dispatch, events } = await setup();
    vi.useFakeTimers();
    await dispatch(setActive());
    await act(() => vi.advanceTimersByTimeAsync(40_000));
    await dispatch(requestPause({ at: Date.now() }));
    // The boundary: the reply ended and the pause is reached
    await dispatch(setInactive());
    expect(store.getState().session.run?.pausedAt).toBeDefined();
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    expect(events()).toEqual([]);
    await dispatch(clearPause());
    await dispatch(setActive());
    await act(() => vi.advanceTimersByTimeAsync(1_000));
    await dispatch(setInactive());
    await act(() => vi.advanceTimersByTimeAsync(2_000));
    expect(events()).toEqual([
      { kind: "turn-ended", state: "done", sessionId: "s" },
    ]);
  });

  it("does not count the time a turn was paused", async () => {
    const { dispatch, events } = await setup();
    vi.useFakeTimers();
    await dispatch(setActive());
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    await dispatch(requestPause({ at: Date.now() }));
    await dispatch(setInactive());
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    await dispatch(clearPause());
    await dispatch(setActive());
    await act(() => vi.advanceTimersByTimeAsync(1_000));
    await dispatch(setInactive());
    await act(() => vi.advanceTimersByTimeAsync(2_000));
    expect(events()).toEqual([]);
  });

  it("takes the place of the immediate approval notice", async () => {
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    const { setCalls, post } = await setup();
    await setCalls([call("a", "generated")]);
    expect(post.mock.calls.filter((c: any[]) => c[0] === "showToast")).toEqual(
      [],
    );
  });

  it("Show puts the keyboard on the waiting call's Accept button", async () => {
    await setup();
    const accept = document.createElement("button");
    accept.dataset.testid = "accept-tool-call-button-a";
    document.body.append(accept);
    await act(async () => {
      window.dispatchEvent(
        new MessageEvent("message", {
          data: {
            messageType: "focusWaitingPrompt",
            messageId: "m",
            data: { sessionId: "s", kind: "approval" },
          },
        }),
      );
      await new Promise((resolve) => setTimeout(resolve, 100));
    });
    expect(document.activeElement).toBe(accept);
    accept.remove();
  });
});
