import type { Session } from "core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MockIdeMessenger } from "../../context/MockIdeMessenger";
import { updateConfig } from "../slices/configSlice";
import {
  enqueueMessage,
  newSession,
  setActive,
  setCompactionLoading,
  setInactive,
  updateSessionMetadata,
} from "../slices/sessionSlice";
import { setupStore } from "../store";
import {
  deleteSession,
  loadLastSession,
  reloadSession,
  trashSession,
} from "../thunks/session";
import { forkSessionThunk } from "../thunks/forkSession";
import { pinChatModel } from "./modelPin";
import { closeRuntime, switchSession } from "./runtimesSlice";
import { selectRuntime, withSession } from "./scope";
import {
  evictIdleRuntimes,
  MAX_IDLE_PARKED,
  selectIdleToEvict,
  switchTo,
} from "./switch";

const saved = (id: string, reply = "hello"): Session => ({
  sessionId: id,
  title: id,
  workspaceDirectory: "",
  history: [
    { message: { role: "user", content: "hi" }, contextItems: [] },
    { message: { role: "assistant", content: reply }, contextItems: [] },
  ],
});

function setup(setting = "keep") {
  const ideMessenger = new MockIdeMessenger();
  const store = setupStore({ ideMessenger });
  store.dispatch(
    updateConfig({
      ...store.getState().config.config,
      ui: { sessionsOnSwitch: setting as never },
    }),
  );
  const saves: string[] = [];
  let failing: string | undefined;
  ideMessenger.responseHandlers["history/save"] = (async (s: Session) => {
    if (s.sessionId === failing) throw new Error("disk full");
    saves.push(s.sessionId);
    return undefined;
  }) as never;
  ideMessenger.responseHandlers["history/load"] = async ({ id }) => saved(id);
  store.dispatch(newSession(saved("s0")));
  const parked = () => Object.keys(store.getState().runtimes.parked);
  return {
    store,
    ideMessenger,
    saves,
    parked,
    failSavesOf: (id: string | undefined) => (failing = id),
    /** Leaves the shown session for `id`, one millisecond later than the last */
    leaveFor: (id: string) => {
      vi.setSystemTime(Date.now() + 1);
      store.dispatch(switchSession({ load: saved(id) }));
    },
    inSession: (id: string, action: unknown) =>
      store.dispatch(withSession(id, (d) => void d(action as never)) as never),
  };
}

beforeEach(() => {
  vi.useFakeTimers({ now: 1_000, toFake: ["Date"] });
});
afterEach(() => {
  vi.useRealTimers();
});

describe("idle sessions kept in memory", () => {
  it("closes the least recently left ones beyond five, each saved first", async () => {
    const s = setup();
    for (let i = 1; i <= MAX_IDLE_PARKED + 2; i++) s.leaveFor(`s${i}`);
    // s0 to s6 are parked, s7 is shown; s0 is used again
    s.store.dispatch(switchSession({ to: "s0" }));
    s.leaveFor("s8");
    expect(s.parked()).toHaveLength(8);
    expect(selectIdleToEvict(s.store.getState())).toEqual(["s1", "s2", "s3"]);
    s.saves.length = 0;
    const closedAt: Record<string, boolean> = {};
    const unsubscribe = s.store.subscribe(() => {
      for (const id of ["s1", "s2", "s3"]) {
        if (!(id in closedAt) && !s.parked().includes(id)) {
          closedAt[id] = s.saves.includes(id);
        }
      }
    });
    await s.store.dispatch(evictIdleRuntimes());
    unsubscribe();
    expect(closedAt).toEqual({ s1: true, s2: true, s3: true });
    expect(s.parked().sort()).toEqual(["s0", "s4", "s5", "s6", "s7"]);
  });

  it("does not count or close one that works, waits, is queued up or compacts", async () => {
    const s = setup();
    for (let i = 1; i <= 9; i++) s.leaveFor(`s${i}`);
    s.inSession("s0", setActive());
    s.inSession(
      "s1",
      enqueueMessage({
        editorState: { type: "doc" },
        modifiers: { useCodebase: false, noContext: true },
      }),
    );
    s.inSession(
      "s2",
      setCompactionLoading({ index: 0, loading: true, startedAt: 1 }),
    );
    expect(selectIdleToEvict(s.store.getState())).toEqual(["s3"]);
    await s.store.dispatch(evictIdleRuntimes());
    expect(s.parked()).toEqual(expect.arrayContaining(["s0", "s1", "s2"]));
    expect(s.parked()).not.toContain("s3");
  });

  it("keeps one that could not be saved", async () => {
    const s = setup();
    for (let i = 1; i <= 6; i++) s.leaveFor(`s${i}`);
    s.failSavesOf("s0");
    vi.spyOn(console, "error").mockImplementation(() => {});
    await s.store.dispatch(evictIdleRuntimes());
    expect(s.parked()).toContain("s0");
    s.failSavesOf(undefined);
    await s.store.dispatch(evictIdleRuntimes());
    expect(s.parked()).not.toContain("s0");
  });

  it("a closed one is read from disk when it is opened again", async () => {
    const s = setup();
    for (let i = 1; i <= 6; i++) s.leaveFor(`s${i}`);
    await s.store.dispatch(evictIdleRuntimes());
    const request = vi.spyOn(s.ideMessenger, "request");
    await s.store.dispatch(switchTo({ to: "s0", action: "openSession" }));
    expect(s.store.getState().session.id).toBe("s0");
    expect(request).toHaveBeenCalledWith("history/load", { id: "s0" });
  });
});

describe("a parked session and the rest of the window", () => {
  it("a new chat starts on the model the left one was on", async () => {
    const s = setup();
    s.store.dispatch(pinChatModel({ title: "Model Y" }));
    await s.store.dispatch(switchTo({ action: "newSession" }));
    expect(s.store.getState().session.modelTitle).toBe("Model Y");
  });

  it("takes a new title, so its next save does not undo it", () => {
    const s = setup();
    s.leaveFor("s1");
    s.store.dispatch(updateSessionMetadata({ sessionId: "s0", title: "Mine" }));
    expect(selectRuntime(s.store.getState(), "s0")?.title).toBe("Mine");
    expect(s.store.getState().session.title).toBe("s1");
  });

  it("ends when it is deleted or moved to the trash", async () => {
    const s = setup();
    s.ideMessenger.responseHandlers["history/delete"] = async () => undefined;
    s.ideMessenger.responseHandlers["history/trash"] = (async () => ({
      status: "trashed",
    })) as never;
    s.leaveFor("s1");
    s.leaveFor("s2");
    s.inSession("s0", setActive());
    const aborter = selectRuntime(s.store.getState(), "s0")!.streamAborter;
    await s.store.dispatch(deleteSession("s0"));
    expect(aborter.signal.aborted).toBe(true);
    await s.store.dispatch(trashSession({ id: "s1" }));
    expect(s.parked()).toEqual([]);
    expect(s.store.getState().session.id).toBe("s2");
  });

  it("Last Session shows it without loading it", async () => {
    const s = setup();
    s.ideMessenger.responseHandlers["history/list"] = async () =>
      ["s0"].map((id) => ({
        sessionId: id,
        title: id,
        dateCreated: "1",
        workspaceDirectory: "file:///Users/user/workspace1",
      }));
    s.inSession("s0", setActive());
    s.store.dispatch(switchSession({}));
    const request = vi.spyOn(s.ideMessenger, "request");
    await s.store.dispatch(loadLastSession());
    expect(s.store.getState().session.id).toBe("s0");
    expect(s.store.getState().session.isStreaming).toBe(true);
    expect(
      request.mock.calls.filter(([type]) => type === "history/load"),
    ).toEqual([]);
  });

  it("a compaction that ends after the switch updates it where it is", async () => {
    const s = setup();
    s.inSession(
      "s0",
      setCompactionLoading({ index: 0, loading: true, startedAt: 1 }),
    );
    await s.store.dispatch(switchTo({ action: "newSession" }));
    const shownId = s.store.getState().session.id;
    // Leaving it did not write over the file core is working on
    expect(s.saves).not.toContain("s0");
    s.ideMessenger.responseHandlers["history/load"] = async ({ id }) =>
      saved(id, "with the summary");
    await s.store.dispatch(reloadSession({ sessionId: "s0" }));
    expect(s.store.getState().session.id).toBe(shownId);
    expect(
      selectRuntime(s.store.getState(), "s0")?.history.at(-1)?.message.content,
    ).toBe("with the summary");
    // Not when a new turn is under way there
    s.inSession("s0", setActive());
    s.ideMessenger.responseHandlers["history/load"] = async ({ id }) =>
      saved(id, "older");
    await s.store.dispatch(reloadSession({ sessionId: "s0" }));
    expect(
      selectRuntime(s.store.getState(), "s0")?.history.at(-1)?.message.content,
    ).toBe("with the summary");
    s.inSession("s0", setInactive());
  });

  it("a compaction that ends for a chat that is gone touches nothing", async () => {
    // Deleted while core wrote the summary
    const s = setup("keep");
    await s.store.dispatch(switchTo({ action: "newSession" }));
    const shownId = s.store.getState().session.id;
    const { signal } = s.store.getState().session.streamAborter;
    s.store.dispatch(setActive());
    await s.store.dispatch(deleteSession("s0"));
    s.ideMessenger.responseHandlers["history/load"] = async ({ id }) => ({
      ...saved(id),
      history: [],
    });
    await s.store.dispatch(reloadSession({ sessionId: "s0" }));
    expect(s.store.getState().session.id).toBe(shownId);
    expect(s.store.getState().session.isStreaming).toBe(true);
    expect(signal.aborted).toBe(false);
    s.store.dispatch(setInactive());

    // Left for another one with the default
    const d = setup("stop");
    await d.store.dispatch(switchTo({ action: "openSession", to: "s1" }));
    await d.store.dispatch(reloadSession({ sessionId: "s0" }));
    expect(d.store.getState().session.id).toBe("s1");
  });

  it("nor does one whose chat goes while its file is read", async () => {
    const s = setup("keep");
    await s.store.dispatch(switchTo({ action: "newSession" }));
    const shownId = s.store.getState().session.id;
    s.ideMessenger.responseHandlers["history/load"] = async ({ id }) => {
      s.store.dispatch(closeRuntime(id, "test"));
      return saved(id);
    };
    await s.store.dispatch(reloadSession({ sessionId: "s0" }));
    expect(s.store.getState().session.id).toBe(shownId);
    expect(s.parked()).toEqual([]);
  });

  it("a fork leaves its parent as the setting says", async () => {
    for (const [setting, expected] of [
      ["keep", ["s0"]],
      ["stop", []],
    ] as const) {
      const s = setup(setting);
      const forkId = await s.store.dispatch(forkSessionThunk({})).unwrap();
      expect(s.store.getState().session.id).toBe(forkId);
      expect(s.store.getState().session.forkedFrom).toBeDefined();
      expect(s.parked()).toEqual(expected);
    }
  });
});
