import type { Session, SessionStatus } from "core";
import type { SessionLookup } from "core/util/history";
import { createLoop } from "core/util/loopMode";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MockIdeMessenger } from "../../context/MockIdeMessenger";
import { enqueueMessage, newSession, setActive } from "../slices/sessionSlice";
import { setupStore } from "../store";
import {
  RECORD_MAX_AGE_MS,
  coreMarkSink,
  markOf,
  startBackgroundRecorder,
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
  listed = {};
  elsewhere = new Set();
  files = {};
});

/** One page of a window on the workspace */
function page() {
  const ide = new MockIdeMessenger();
  ide.responses["getWorkspaceDirs"] = [WS];
  ide.responseHandlers["history/lookup"] = async (which) =>
    Object.keys(listed)
      .filter((id) =>
        "ids" in which
          ? which.ids.includes(id)
          : listed[id].background?.workspace === which.background,
      )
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
    backgroundUpTo = Infinity,
  }) => {
    // As core: a status that says the chat ended is not written over
    const ended = ["done", "failed", "stopped"];
    if (onlyLeftOver && ended.includes(listed[id]?.status ?? "")) {
      return undefined as never;
    }
    const { background, ...status } = fields;
    const mark = listed[id]?.background;
    listed[id] = { ...listed[id], ...status };
    if (background) listed[id].background = background;
    else if (background === null && mark && mark.since <= backgroundUpTo) {
      delete listed[id].background;
    }
    return undefined as never;
  };
  ide.responseHandlers["history/load"] = async ({ id }) => files[id];
  const store = setupStore({ ideMessenger: ide });
  store.dispatch(newSession(loaded("shown")));
  const recorder = startBackgroundRecorder(store, coreMarkSink(ide));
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
const leave = (chat: StoppedChat) => {
  listed[chat.id] = { ...listed[chat.id], background: markOf(chat, WS) };
};
const marked = () => Object.keys(listed).filter((id) => listed[id].background);

describe("two windows on one workspace", () => {
  it("a chat dismissed in one is not brought back by the other", async () => {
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
    expect(marked()).toEqual(["beta"]);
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

  it("a dismissal in one does not take the mark of work the other has resumed", async () => {
    listed.alpha = { status: "working", statusAt: 1 };
    leave(left("alpha"));
    const a = page();
    await a.adopt();
    const b = page();
    await b.adopt();
    a.work("alpha");
    b.store.dispatch(dropStoppedChats(["alpha"]));
    expect(marked()).toEqual(["alpha"]);
  });

  it("a chat that works on in the other is no longer in this one's list", async () => {
    listed.alpha = { status: "working", statusAt: 1 };
    leave(left("alpha"));
    const a = page();
    await a.adopt();
    const b = page();
    await b.adopt();
    b.work("alpha");
    elsewhere.add("alpha");
    await a.store.dispatch(checkStoppedChats());
    expect(a.named()).toEqual([]);
    expect(marked()).toEqual(["alpha"]);
  });
});

describe("a mark that is not offered", () => {
  it.each<[string, Partial<StoppedChat>]>([
    ["too old", { since: Date.now() - RECORD_MAX_AGE_MS }],
    ["in words this version does not know", { doing: "flying" as never }],
  ])("%s: goes", async (_name, extra) => {
    listed.alpha = { status: "working", statusAt: 1 };
    leave(left("alpha", extra));
    const a = page();
    await a.adopt();
    expect(a.named()).toEqual([]);
    expect(marked()).toEqual([]);
  });

  it("this page's own stays", async () => {
    const a = page();
    a.work("alpha");
    await a.adopt();
    expect(a.named()).toEqual([]);
    expect(marked()).toEqual(["alpha"]);
  });

  it("one of another window that runs the chat stays, whatever it says", async () => {
    listed.alpha = { status: "done", statusAt: Date.now() + 1000 };
    leave(left("alpha"));
    elsewhere.add("alpha");
    const a = page();
    await a.adopt();
    expect(a.named()).toEqual([]);
    expect(marked()).toEqual(["alpha"]);
  });
});

it("a chat found by two windows at once stays listed in both, whichever wrote Stopped", async () => {
  listed.alpha = { status: "working", statusAt: 1 };
  leave(left("alpha"));
  const a = page();
  await a.adopt();
  // The other window looked later, and its Stopped is the one that was written
  const later = Date.now() + 1000;
  listed.alpha = {
    status: "stopped",
    statusAt: later,
    background: { ...listed.alpha.background!, checkedAt: later },
  };
  await a.store.dispatch(checkStoppedChats());
  expect(a.named()).toEqual(["alpha"]);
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
    // And after the next reload it says the same
    expect(listed.alpha.background?.doing).toBe("loop");
  });

  it("dismissed while Resume still reads its file, it does not get its mark back", async () => {
    listed.alpha = { status: "working", statusAt: 1 };
    // Its file ends before the turn that was cut off
    files.alpha = loaded("alpha");
    leave(left("alpha"));
    const a = page();
    await a.adopt();
    a.ide.responseHandlers["history/load"] = async ({ id }) => {
      a.store.dispatch(dropStoppedChats([id]));
      expect(marked()).toEqual([]);
      return files[id];
    };
    await a.store.dispatch(resumeStoppedChat("alpha"));
    expect(marked()).toEqual([]);
    const next = page();
    await next.adopt();
    expect(next.named()).toEqual([]);
  });
});

it("a chat with queued messages beside its turn says so", () => {
  const { store, work } = page();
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
  expect(listed.alpha.background).toMatchObject({
    doing: "working",
    heldMessages: true,
  });
});
