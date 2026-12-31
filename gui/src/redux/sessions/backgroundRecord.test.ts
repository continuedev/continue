import type { Session } from "core";
import { beforeEach, describe, expect, it } from "vitest";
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
  chatOf,
  doingOf,
  markOf,
  startBackgroundRecorder,
  type MarkSink,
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

/** What was asked of core, in order */
let asked: unknown[][];
const sink: MarkSink = {
  set: (...args) => void asked.push(["set", ...args]),
  remove: (...args) => void asked.push(["remove", ...args]),
};
const set = (c: StoppedChat, workspace = "") => [
  "set",
  c.id,
  markOf(c, workspace),
];

beforeEach(() => {
  asked = [];
  window.workspacePaths = undefined as never;
});

describe("the marks of the chats off screen", () => {
  it("are written on a change of what a chat does, not on every chunk, and go when nothing is left", () => {
    const { store, inA } = setup();
    let now = 100;
    startBackgroundRecorder(store, sink, () => now);
    // A is done: nothing to remember
    expect(asked).toEqual([]);

    inA(setActive());
    now = 200;
    for (let i = 0; i < 20; i++) {
      inA(streamUpdate([{ role: "assistant", content: "word " }]));
    }
    expect(asked.splice(0)).toEqual([set(chat("A", 100))]);

    inA(updateSessionTitle("Fix login"));
    store.dispatch(noteTabClosed("A"));
    const named = { ...chat("A", 100), title: "Fix login" };
    expect(asked.splice(0)).toEqual([
      set(named),
      set({ ...named, noTab: true }),
    ]);
    inA(setInactive());
    expect(asked).toEqual([["remove", "A", 100]]);
  });

  it("go when the chat is shown, and carry the workspace once it is known", () => {
    const { store, inA } = setup();
    const recorder = startBackgroundRecorder(store, sink, () => 5);
    inA(setActive());
    recorder.setWorkspace("/ws");
    recorder.setWorkspace("/ws");
    store.dispatch(switchSession({ to: "A" }));
    expect(asked).toEqual([
      set(chat("A", 5)),
      set(chat("A", 5), "/ws"),
      ["remove", "A", 5],
    ]);
  });

  it("hold nothing of the runtime", () => {
    const { store, inA } = setup();
    startBackgroundRecorder(store, sink);
    inA(setActive());
    expect(Object.keys(asked[0][2] as object).sort()).toEqual([
      "doing",
      "since",
      "title",
      "workspace",
    ]);
  });

  it("stay on the chats an earlier page left until they are dealt with", () => {
    const { store } = setup();
    startBackgroundRecorder(store, sink);
    store.dispatch(setStoppedChats([chat("old", 7)]));
    expect(asked).toEqual([]);
    store.dispatch(dropStoppedChats(["old"]));
    expect(asked).toEqual([["remove", "old", 7]]);
  });

  it("stay when the page ends", () => {
    const { store, inA } = setup();
    const recorder = startBackgroundRecorder(store, sink);
    inA(setActive());
    recorder.dispose();
    expect(asked).toHaveLength(1);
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

it("a mark reads back as the chat it was made of", () => {
  const all: StoppedChat = {
    ...chat("A", 5),
    checkedAt: 6,
    noTab: true,
    heldMessages: true,
  };
  const background = markOf(all, "/ws");
  expect(chatOf({ sessionId: "A", background }, 7)).toEqual(all);
  expect(chatOf({ sessionId: "A" }, 7)).toBeUndefined();
});
