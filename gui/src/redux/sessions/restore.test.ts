import type { Session, SessionStatus } from "core";
import type { SessionLookup } from "core/util/history";
import { createLoop } from "core/util/loopMode";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MockIdeMessenger } from "../../context/MockIdeMessenger";
import { enqueueMessage, newSession, setActive } from "../slices/sessionSlice";
import { setupStore } from "../store";
import {
  RECORD_KEY_PREFIX,
  RECORD_MAX_AGE_MS,
  parseRecord,
  readRecords,
  startBackgroundRecorder,
  writeRecord,
  type StoppedChat,
} from "./backgroundRecord";
import {
  adoptStoppedChats,
  checkStoppedChats,
  resumeStoppedChat,
  selectStoppedChats,
} from "./restore";
import { dropStoppedChats, switchSession } from "./runtimesSlice";
import { withSession } from "./scope";

const WS = "/ws";
const loaded = (id: string, extra: object = {}): Session =>
  ({
    sessionId: id,
    title: id,
    workspaceDirectory: WS,
    history: [
      { message: { role: "user", content: "hi" }, contextItems: [] },
      { message: { role: "assistant", content: "hello" }, contextItems: [] },
    ],
    ...extra,
  }) as Session;

/** What core lists, for every page here */
let listed: Record<string, Partial<SessionLookup["entry"]>>;
let elsewhere: Set<string>;
let files: Record<string, Session>;

beforeEach(() => {
  localStorage.clear();
  listed = {};
  elsewhere = new Set();
  files = {};
});

/** One page of a window on the workspace */
function page() {
  const ide = new MockIdeMessenger();
  ide.responses["getWorkspaceDirs"] = [WS];
  ide.responseHandlers["history/lookup"] = async ({ ids }) =>
    ids
      .filter((id) => listed[id])
      .map((id) => ({
        entry: {
          sessionId: id,
          title: id,
          dateCreated: "0",
          workspaceDirectory: WS,
          ...listed[id],
        },
        openElsewhere: elsewhere.has(id),
      }));
  ide.responseHandlers["history/setRunFields"] = async ({
    id,
    fields,
    onlyLeftOver,
  }) => {
    // As core: a status that says the chat ended is not written over
    const ended = ["done", "failed", "stopped"];
    if (onlyLeftOver && ended.includes(listed[id]?.status ?? "")) {
      return undefined as never;
    }
    listed[id] = { ...listed[id], ...fields };
    return undefined as never;
  };
  ide.responseHandlers["history/load"] = async ({ id }) => files[id];
  const store = setupStore({ ideMessenger: ide });
  store.dispatch(newSession(loaded("shown")));
  const recorder = startBackgroundRecorder(store);
  recorder.setWorkspace(WS);
  return {
    ide,
    store,
    recorder,
    adopt: () => store.dispatch(adoptStoppedChats(recorder)),
    named: () => selectStoppedChats(store.getState()).map((c) => c.id),
    /** A chat that works off screen */
    work: (id: string) => {
      const onScreen = store.getState().session.id;
      store.dispatch(switchSession({ load: loaded(id) }));
      store.dispatch(setActive());
      store.dispatch(switchSession({ to: onScreen }));
    },
  };
}

const left = (id: string, extra: Partial<StoppedChat> = {}): StoppedChat => ({
  id,
  title: id,
  doing: "working",
  since: Date.now() - 1000,
  ...extra,
});
/** What a page that is gone left */
const leave = (...chats: StoppedChat[]) =>
  writeRecord(`${RECORD_KEY_PREFIX}gone`, { v: 1, workspace: WS, chats });
const inRecord = (key: string) =>
  parseRecord(localStorage.getItem(key))?.chats.map((c) => c.id) ?? [];

describe("two windows on one workspace", () => {
  it("a chat dismissed in one is not brought back by the record of the other", async () => {
    listed.alpha = { status: "working", statusAt: 1 };
    leave(left("alpha"));
    const a = page();
    await a.adopt();
    expect(a.named()).toEqual(["alpha"]);
    const b = page();
    await b.adopt();
    expect(b.named()).toEqual(["alpha"]);
    b.store.dispatch(dropStoppedChats(["alpha"]));

    a.work("beta");
    expect(inRecord(a.recorder.key)).toEqual(["beta"]);
    listed.beta = { status: "working", statusAt: 1 };
    const next = page();
    await next.adopt();
    expect(next.named()).toEqual(["beta"]);

    // And the first window drops it with the next list
    await a.store.dispatch(checkStoppedChats());
    expect(a.named()).toEqual([]);
  });

  it("a dismissed chat that works again later is named again", async () => {
    listed.alpha = { status: "working", statusAt: 1 };
    leave(left("alpha"));
    const a = page();
    await a.adopt();
    a.store.dispatch(dropStoppedChats(["alpha"]));
    a.work("alpha");
    a.recorder.dispose();
    const next = page();
    await next.adopt();
    expect(next.named()).toEqual(["alpha"]);
  });

  it("what is kept of a dismissed chat goes when its record would be too old", async () => {
    listed.alpha = { status: "working", statusAt: 1 };
    leave(left("alpha"));
    const a = page();
    await a.adopt();
    a.store.dispatch(dropStoppedChats(["alpha"]));
    expect(localStorage.length).toBeGreaterThan(0);
    readRecords(WS, "own", Date.now() + RECORD_MAX_AGE_MS);
    expect(
      Object.keys(localStorage).filter((k) => k.includes("alpha")),
    ).toEqual([]);
  });

  it("a chat that core does not list yet stays in the record of the window that runs it", async () => {
    const a = page();
    a.work("alpha");
    expect(inRecord(a.recorder.key)).toEqual(["alpha"]);
    const b = page();
    await b.adopt();
    expect(b.named()).toEqual([]);
    expect(inRecord(a.recorder.key)).toEqual(["alpha"]);
  });
});

describe("a listed chat that is open elsewhere for a while", () => {
  it("stays in the list, and goes when it was finished there", async () => {
    listed.alpha = { status: "working", statusAt: 1 };
    leave(left("alpha"));
    const a = page();
    await a.adopt();
    elsewhere.add("alpha");
    await a.store.dispatch(checkStoppedChats());
    expect(a.named()).toEqual(["alpha"]);
    elsewhere.clear();
    listed.alpha = { status: "done", statusAt: Date.now() + 1000 };
    await a.store.dispatch(checkStoppedChats());
    expect(a.named()).toEqual([]);
  });
});

describe("the stored status of a loop that the page ended", () => {
  it.each<[SessionStatus, SessionStatus]>([
    ["working", "stopped"],
    ["queued", "stopped"],
    ["paused", "stopped"],
    // The loop asked the person something, and still does
    ["needs-you", "needs-you"],
  ])("%s becomes %s", async (before, after) => {
    listed.alpha = { status: before, statusAt: 1 };
    leave(left("alpha", { doing: "loop" }));
    await page().adopt();
    expect(listed.alpha.status).toBe(after);
  });
});

it("Resume opens the chat before it asks who else has it open", async () => {
  // Of two windows that resume one chat at once, one then sees the other
  listed.alpha = { status: "working", statusAt: 1 };
  leave(left("alpha"));
  const a = page();
  await a.adopt();
  const requests = vi.spyOn(a.ide, "request");
  await a.store.dispatch(resumeStoppedChat("alpha"));
  const types = requests.mock.calls.map(([type]) => type);
  expect(types).toContain("history/lookup");
  expect(types.indexOf("history/open")).toBe(0);
  expect(types.indexOf("history/lookup")).toBeGreaterThan(0);
});

describe("Resume for a chat whose file does not hold what the record says", () => {
  it("a loop that waits is left to the chat", async () => {
    listed.alpha = { status: "needs-you", statusAt: 1 };
    files.alpha = loaded("alpha", {
      loop: {
        ...createLoop({ items: [] } as never, {
          now: new Date(0),
          sessionTokens: 0,
        }),
        status: "waiting",
      },
    });
    leave(left("alpha", { doing: "approval" }));
    const a = page();
    await a.adopt();
    await a.store.dispatch(resumeStoppedChat("alpha"));
    expect(selectStoppedChats(a.store.getState())).toMatchObject([
      { id: "alpha", doing: "loop" },
    ]);
    expect(a.store.getState().runtimes.parked.alpha).toBeUndefined();
  });
});

it("a chat with queued messages beside its turn says so", () => {
  const { store, recorder, work } = page();
  work("alpha");
  store.dispatch(
    withSession("alpha", (d) =>
      d(
        enqueueMessage({
          editorState: { type: "doc" },
          modifiers: { useCodebase: false, noContext: true },
        }),
      ),
    ) as never,
  );
  expect(parseRecord(localStorage.getItem(recorder.key))?.chats).toMatchObject([
    { id: "alpha", doing: "working", heldMessages: true },
  ]);
});
