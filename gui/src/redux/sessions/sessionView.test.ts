import type { Session } from "core";
import { NEW_SESSION_TITLE } from "core/util/constants";
import { describe, expect, it, vi } from "vitest";
import { MockIdeMessenger } from "../../context/MockIdeMessenger";
import {
  enqueueMessage,
  newSession,
  setActive,
  setInactive,
  setLoop,
  updateSessionTitle,
  setToolCallTimer,
} from "../slices/sessionSlice";
import { setupStore } from "../store";
import { lapseToolCallThunk } from "../thunks/lapseToolCall";
import { findToolCallById } from "../util";
import { clearPause, requestPause, timerClock } from "./runControl";
import { switchSession } from "./runtimesSlice";
import { selectRuntime, withSession } from "./scope";
import {
  noticeOf,
  selectHiddenWaits,
  selectLiveStatus,
  selectRowTitle,
  selectSessionControls,
  shownTitle,
} from "./sessionView";
import { stopSession } from "./stopSession";

const call = (id: string, status: string, extra: object = {}) => ({
  toolCallId: id,
  toolCall: {
    id,
    type: "function",
    function: { name: "run_terminal_command", arguments: "{}" },
  },
  parsedArgs: { command: "echo SECRET" },
  status,
  ...extra,
});

const session = (id: string, calls: object[] = []): Session =>
  ({
    sessionId: id,
    title: `Title ${id}`,
    workspaceDirectory: "",
    history: [
      { message: { id: "u", role: "user", content: "go" }, contextItems: [] },
      {
        message: { id: "a", role: "assistant", content: "ok" },
        contextItems: [],
        ...(calls.length && { toolCallStates: calls }),
      },
    ],
  }) as unknown as Session;

/** Session "a" parked, with its calls; an empty session on screen */
function parked(calls: object[] = []) {
  const ideMessenger = new MockIdeMessenger();
  const store = setupStore({ ideMessenger });
  store.dispatch(newSession(session("a", calls)));
  store.dispatch(switchSession({}));
  const inA = (action: any) =>
    store.dispatch(withSession("a", (d) => d(action)) as any) as any;
  const a = () => selectRuntime(store.getState(), "a")!;
  const status = () => selectLiveStatus(store.getState(), "a");
  const controls = () => selectSessionControls(store.getState(), "a");
  return { store, inA, a, status, controls };
}

describe("status and controls of a session that is not on screen", () => {
  it("follow what goes on in it", () => {
    const { inA, status, controls } = parked();
    expect(status()).toBe("done");
    expect(controls()).toEqual({ pause: false, resume: false, stop: false });

    inA(setActive());
    expect(status()).toBe("working");
    expect(controls()).toEqual({ pause: true, resume: false, stop: true });

    inA(requestPause({ at: 1 }));
    expect(status()).toBe("pausing");
    expect(controls()).toEqual({ pause: false, resume: true, stop: true });

    inA(setInactive());
    expect(status()).toBe("paused");
    expect(controls()).toEqual({ pause: false, resume: true, stop: true });
  });

  it("are absent for a session that is not alive here", () => {
    const { store } = parked();
    expect(selectLiveStatus(store.getState(), "other")).toBeUndefined();
    expect(selectLiveStatus(store.getState(), undefined)).toBeUndefined();
  });
});

describe("what a live session is called", () => {
  const item = (role: string, content: unknown, text?: string): any => ({
    message: { id: role, role, content },
    contextItems: [],
    ...(text !== undefined && {
      editorState: {
        type: "doc",
        content: [{ type: "paragraph", content: [{ type: "text", text }] }],
      },
    }),
  });
  const named = (title: string, ...history: any[]) =>
    shownTitle({ title, history });

  it("its own title, once it has one", () => {
    expect(named("Fix login", item("user", "go"))).toBe("Fix login");
  });

  it("the start of the person's first message until then, on one line", () => {
    const long = `Make the\n\nlogin page ${"x".repeat(60)}`;
    const title = named(
      NEW_SESSION_TITLE,
      item("user", long),
      item("user", "b"),
    );
    expect(title).toMatch(/^Make the login page x+…$/);
    expect([...title]).toHaveLength(40);
    expect(named("", item("system", "s"), item("user", "go"))).toBe("go");
  });

  it("what was typed, not what was made of it for the model", () => {
    const sent = [{ type: "text", text: "You are a reviewer." }];
    expect(
      named(NEW_SESSION_TITLE, item("user", sent, "look at the parser")),
    ).toBe("look at the parser");
    // Before the message is resolved its content is empty
    expect(named(NEW_SESSION_TITLE, item("user", "", "go"))).toBe("go");
  });

  it("New Session with no message, or with no text in it", () => {
    expect(named(NEW_SESSION_TITLE)).toBe(NEW_SESSION_TITLE);
    expect(named(NEW_SESSION_TITLE, item("user", " \n\u200b"))).toBe(
      NEW_SESSION_TITLE,
    );
  });

  it("and the saved title is left as it is", () => {
    const { store, inA, a } = parked([call("c", "generated")]);
    inA(updateSessionTitle(NEW_SESSION_TITLE));
    expect(selectHiddenWaits(store.getState())[0].title).toBe("go");
    expect(a().title).toBe(NEW_SESSION_TITLE);
    const row = (sessionId: string, title: string) =>
      selectRowTitle(store.getState(), { sessionId, title });
    expect(row("a", NEW_SESSION_TITLE)).toBe("go");
    expect(row("a", "Renamed")).toBe("Renamed");
    expect(row("elsewhere", NEW_SESSION_TITLE)).toBe(NEW_SESSION_TITLE);
  });
});

describe("what a hidden session gives notice of", () => {
  it("an approval, by the session's title alone", () => {
    const { store, inA } = parked([call("c", "generated")]);
    inA(
      updateSessionTitle(
        "A very long title that goes on and on\nand on and on",
      ),
    );
    const waits = selectHiddenWaits(store.getState());
    expect(waits).toEqual([
      {
        kind: "approval",
        id: "c",
        sessionId: "a",
        title: "A very long title that goes on and on a…",
      },
    ]);
    expect(JSON.stringify(waits)).not.toMatch(/SECRET|run_terminal/);
  });

  it("not a call that is still being checked, or one that runs by itself", () => {
    const headsUp = { startedAt: 1, seconds: 5, proposed: "allow" };
    const { inA, a } = parked([call("c", "generated", { askTimer: headsUp })]);
    expect(noticeOf(a())).toBeUndefined();
    // Paused, the countdown stands still: now it waits for the person
    inA(requestPause({ at: 2 }));
    expect(noticeOf(a())).toMatchObject({ kind: "approval", id: "c" });
    inA(clearPause());
    inA(setToolCallTimer({ toolCallId: "c", timer: undefined }));
    inA(setActive());
    expect(noticeOf(a())).toBeUndefined();
  });

  it("nothing for the session on screen", () => {
    const { store } = parked([call("c", "generated")]);
    store.dispatch(switchSession({ to: "a" }));
    expect(selectHiddenWaits(store.getState())).toEqual([]);
  });
});

describe("decision timers under a pause", () => {
  const timed = () =>
    parked([
      call("c", "generated", {
        askTimer: { startedAt: 1_000, seconds: 30, proposed: "refuse" },
      }),
    ]);
  const timerOf = (t: ReturnType<typeof timed>) =>
    findToolCallById(t.a().history, "c")!.askTimer!;

  it("stand still, and go on from what was left on Resume", () => {
    vi.useFakeTimers({ now: 11_000 });
    try {
      const t = timed();
      t.inA(requestPause({ at: Date.now() }));
      vi.setSystemTime(500_000);
      // 20 s were left when the pause began, however long it lasts
      expect(timerClock(t.a(), Date.now())).toBe(11_000);
      t.inA(clearPause());
      expect(timerClock(t.a(), Date.now())).toBe(500_000);
      expect(timerOf(t).startedAt + 30_000 - Date.now()).toBe(20_000);
    } finally {
      vi.useRealTimers();
    }
  });

  it("a window started under the pause begins at Resume", () => {
    vi.useFakeTimers({ now: 11_000 });
    try {
      const t = timed();
      t.inA(requestPause({ at: 11_000 }));
      vi.setSystemTime(15_000);
      t.inA(
        setToolCallTimer({
          toolCallId: "c",
          timer: { startedAt: 15_000, seconds: 5, proposed: "allow" },
        }),
      );
      vi.setSystemTime(90_000);
      t.inA(clearPause());
      expect(timerOf(t).startedAt).toBe(90_000);
    } finally {
      vi.useRealTimers();
    }
  });

  it("do not lapse, whoever asks", async () => {
    const t = timed();
    t.inA(requestPause({ at: 2_000 }));
    await t.inA(lapseToolCallThunk({ toolCallId: "c" }));
    expect(findToolCallById(t.a().history, "c")!.status).toBe("generated");
  });

  it("the wait of a loop too, without changing its time budget", () => {
    vi.useFakeTimers({ now: 100_000 });
    try {
      const t = parked();
      t.inA(
        setLoop({
          status: "waiting",
          waitingSince: new Date(40_000).toISOString(),
          questions: [],
          items: [],
        } as any),
      );
      t.inA(requestPause({ at: 100_000 }));
      vi.setSystemTime(400_000);
      t.inA(clearPause());
      expect(t.a().loop).toMatchObject({
        waitingSince: new Date(340_000).toISOString(),
        waitedMs: 300_000,
      });
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("Stop for a session that is not on screen", () => {
  it("cancels a call that waits for approval, and leaves the shown one alone", async () => {
    const { store, inA, a, status } = parked([call("c", "generated")]);
    const shown = store.getState().session;
    await inA(stopSession());
    expect(findToolCallById(a().history, "c")!.status).toBe("canceled");
    expect(status()).toBe("stopped");
    expect(store.getState().session.history).toBe(shown.history);
    expect(store.getState().session.streamAborter.signal.aborted).toBe(false);
  });

  it("ends a pause and holds the queued messages", async () => {
    const { inA, a, status, controls } = parked();
    inA(
      enqueueMessage({
        editorState: { type: "doc" },
        modifiers: { useCodebase: false, noContext: true },
      }),
    );
    inA(requestPause({ at: 1 }));
    await inA(stopSession());
    expect(status()).toBe("done");
    expect(a().queuedMessages).toHaveLength(1);
    expect(a().isQueuePaused).toBe(true);
    expect(controls().stop).toBe(false);
  });
});
