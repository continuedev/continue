import type { Session } from "core";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MockIdeMessenger } from "../../context/MockIdeMessenger";
import {
  enqueueMessage,
  newSession,
  setActive,
  setInactive,
  streamUpdate,
  updateSessionTitle,
} from "../slices/sessionSlice";
import { noteTabClosed } from "../slices/tabsSlice";
import { setupStore } from "../store";
import {
  RECORD_KEY_PREFIX,
  RECORD_MAX_AGE_MS,
  doingOf,
  parseRecord,
  readRecords,
  startBackgroundRecorder,
  writeRecord,
  type StoppedChat,
} from "./backgroundRecord";
import { reachPause } from "./runControl";
import {
  dropStoppedChats,
  setStoppedChats,
  switchSession,
} from "./runtimesSlice";
import { selectRuntime, withSession } from "./scope";
import { waitForSlot } from "./slots";

const loaded = (id: string): Session => ({
  sessionId: id,
  title: id,
  workspaceDirectory: "",
  history: [
    { message: { role: "user", content: "hi" }, contextItems: [] },
    { message: { role: "assistant", content: "hello" }, contextItems: [] },
  ],
});

const chat = (id: string, since = 1): StoppedChat => ({
  id,
  title: id,
  doing: "working",
  since,
});

/** A off screen, B on screen */
function setup() {
  const store = setupStore({ ideMessenger: new MockIdeMessenger() });
  store.dispatch(newSession(loaded("A")));
  store.dispatch(switchSession({ load: loaded("B") }));
  const inA = (action: unknown) =>
    store.dispatch(withSession("A", (d) => d(action as never)) as never);
  return { store, inA, a: () => selectRuntime(store.getState(), "A")! };
}

const stored = (key: string) => parseRecord(localStorage.getItem(key))?.chats;

beforeEach(() => {
  localStorage.clear();
  window.workspacePaths = undefined as never;
});

describe("the record of the chats off screen", () => {
  it("is written on a change of what a chat does, not on every chunk, and goes when nothing is left", () => {
    const { store, inA } = setup();
    let now = 100;
    const write = vi.spyOn(Storage.prototype, "setItem");
    const recorder = startBackgroundRecorder(store, { now: () => now });
    // A is done: nothing to remember
    expect(write).not.toHaveBeenCalled();

    inA(setActive());
    expect(stored(recorder.key)).toEqual([chat("A", 100)]);
    now = 200;
    for (let i = 0; i < 20; i++) {
      inA(streamUpdate([{ role: "assistant", content: "word " }]));
    }
    expect(write).toHaveBeenCalledTimes(1);

    inA(updateSessionTitle("Fix login"));
    store.dispatch(noteTabClosed("A"));
    expect(stored(recorder.key)).toEqual([
      { ...chat("A", 100), title: "Fix login", noTab: true },
    ]);
    inA(setInactive());
    expect(localStorage.getItem(recorder.key)).toBeNull();
    write.mockRestore();
  });

  it("holds nothing of the runtime", () => {
    const { store, inA } = setup();
    const recorder = startBackgroundRecorder(store);
    inA(setActive());
    expect(
      Object.keys(JSON.parse(localStorage.getItem(recorder.key)!)).sort(),
    ).toEqual(["chats", "v", "workspace"]);
    expect(Object.keys(stored(recorder.key)![0]).sort()).toEqual([
      "doing",
      "id",
      "since",
      "title",
    ]);
  });

  it("keeps the chats an earlier page left until they are dealt with", () => {
    const { store } = setup();
    const recorder = startBackgroundRecorder(store);
    store.dispatch(setStoppedChats([chat("old")]));
    expect(stored(recorder.key)).toEqual([chat("old")]);
    store.dispatch(dropStoppedChats(["old"]));
    expect(localStorage.getItem(recorder.key)).toBeNull();
  });

  it("of one window is not touched by another", () => {
    const one = setup();
    const two = setup();
    const first = startBackgroundRecorder(one.store);
    const second = startBackgroundRecorder(two.store);
    one.inA(setActive());
    two.inA(setActive());
    two.inA(setInactive());
    expect(stored(first.key)).toHaveLength(1);
    expect(localStorage.getItem(second.key)).toBeNull();
  });
});

describe("what a chat was doing", () => {
  it("a wait for a place, a pause in a turn, and a pause after one", () => {
    const s = setup();
    expect(doingOf(s.a())).toBeUndefined();
    s.inA(setActive());
    s.inA(waitForSlot({ since: 1 }));
    expect(doingOf(s.a())).toBe("queued");

    const paused = setup();
    paused.inA(reachPause({ at: 1 }));
    // Nothing of it ends with the page
    expect(doingOf(paused.a())).toBeUndefined();
    paused.inA(
      enqueueMessage({
        editorState: { type: "doc" },
        modifiers: { useCodebase: false, noContext: true },
      }),
    );
    expect(doingOf(paused.a())).toBe("messages");
    paused.inA(reachPause({ at: 1, resumeAs: "request" }));
    expect(doingOf(paused.a())).toBe("paused");
  });
});

describe("what an earlier page left", () => {
  const DAY = 24 * 60 * 60 * 1000;
  const now = 100 * DAY;

  it("damaged, foreign and old values read as empty, and go", () => {
    const bad: Record<string, string> = {
      a: "{not json",
      b: "null",
      c: '"text"',
      d: JSON.stringify({ v: 9, workspace: "", chats: [chat("x", now)] }),
      e: JSON.stringify({ v: 1, workspace: "", chats: "x" }),
      f: JSON.stringify({
        v: 1,
        workspace: "",
        chats: [null, { id: "x" }, { ...chat("x", now), doing: "flying" }],
      }),
      g: JSON.stringify({
        v: 1,
        workspace: "elsewhere",
        chats: [chat("x", now - RECORD_MAX_AGE_MS)],
      }),
    };
    for (const [k, v] of Object.entries(bad)) {
      localStorage.setItem(RECORD_KEY_PREFIX + k, v);
    }
    localStorage.setItem("something.else", "stays");
    expect(readRecords("", "own", now)).toEqual([]);
    expect(Object.keys(localStorage)).toEqual(["something.else"]);
  });

  it("only this workspace's, only what is not too old, and never this page's own", () => {
    const put = (key: string, workspace: string, chats: StoppedChat[]) =>
      writeRecord(RECORD_KEY_PREFIX + key, { v: 1, workspace, chats });
    put("mine", "/ws", [chat("old", now - 20 * DAY), chat("new", now - DAY)]);
    put("other", "/other", [chat("theirs", now)]);
    put("own", "/ws", [chat("own", now)]);
    const found = readRecords("/ws", `${RECORD_KEY_PREFIX}own`, now);
    expect(found.map((f) => f.record.chats.map((c) => c.id))).toEqual([
      ["new"],
    ]);
    expect(localStorage).toHaveLength(3);
  });
});
