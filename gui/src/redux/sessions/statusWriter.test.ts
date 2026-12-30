import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { INITIAL_SESSION_STATE } from "../slices/sessionSlice";
import type { RootState } from "../store";
import { extractRuntime, type SessionRuntime } from "./runtime";
import { NO_LIVE_WORK } from "./status";
import {
  durableStatus,
  startStatusWriter,
  type StatusSink,
} from "./statusWriter";

type Patch = Partial<SessionRuntime>;

const NO_SESSIONS: never[] = [];

/** A store with a shown session and parked ones, each a runtime we patch */
function fakeStore(ids: string[]) {
  const runtimes = new Map<string, SessionRuntime>();
  const make = (id: string): SessionRuntime => ({
    ...extractRuntime({
      ...INITIAL_SESSION_STATE,
      streamAborter: new AbortController(),
    }),
    id,
  });
  for (const id of ids) runtimes.set(id, make(id));
  const listeners = new Set<() => void>();
  const getState = () => {
    const [shown, ...rest] = [...runtimes.values()];
    return {
      session: { ...shown, allSessionMetadata: NO_SESSIONS },
      runtimes: {
        parked: Object.fromEntries(rest.map((r) => [r.id, r])),
        closed: [],
      },
    } as unknown as RootState;
  };
  const notify = () => listeners.forEach((l) => l());
  return {
    getState,
    subscribe: (l: () => void) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    patch(id: string, p: Patch) {
      runtimes.set(id, { ...runtimes.get(id)!, ...p });
      notify();
    },
    close(id: string) {
      runtimes.delete(id);
      notify();
    },
    open(id: string, p: Patch = {}) {
      runtimes.set(id, { ...make(id), ...p });
      notify();
    },
  };
}

const HISTORY: SessionRuntime["history"] = [
  { message: { role: "user", content: "x", id: "m1" }, contextItems: [] },
  { message: { role: "assistant", content: "y", id: "m2" }, contextItems: [] },
] as unknown as SessionRuntime["history"];

function setup(ids = ["A"]) {
  const store = fakeStore(ids);
  const writes: [string, string, number][] = [];
  const sink: StatusSink = {
    writeStatus: (id, status, at) => void writes.push([id, status, at]),
  };
  const writer = startStatusWriter(store, sink, {
    liveFlags: () => NO_LIVE_WORK,
  });
  return { store, writes, writer, sink };
}

describe("the status writer", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(10_000);
  });
  afterEach(() => vi.useRealTimers());

  it("writes the first and the last of a burst, nothing between", () => {
    const { store, writes } = setup();
    store.patch("A", { isStreaming: true }); // working: at once
    expect(writes.map((w) => w[1])).toEqual(["working"]);
    vi.advanceTimersByTime(100);
    store.patch("A", {
      isStreaming: false,
      loop: { status: "waiting" } as never,
    });
    vi.advanceTimersByTime(100);
    store.patch("A", { loop: undefined, isStreaming: true });
    vi.advanceTimersByTime(100);
    store.patch("A", {
      isStreaming: false,
      loop: { status: "waiting" } as never,
    });
    expect(writes).toHaveLength(1);
    vi.advanceTimersByTime(1000);
    expect(writes.map((w) => w[1])).toEqual(["working", "needs-you"]);
  });

  it("never writes faster than the interval, and not the same status twice", () => {
    const { store, writes } = setup();
    store.patch("A", { isStreaming: true });
    vi.advanceTimersByTime(300);
    store.patch("A", { loop: { status: "waiting" } as never });
    vi.advanceTimersByTime(300);
    // back to what core already holds: the held write is dropped
    store.patch("A", { loop: undefined });
    vi.advanceTimersByTime(5000);
    expect(writes).toHaveLength(1);
    expect(writes[0][1]).toBe("working");
  });

  it("writes the end of a turn at once", () => {
    const { store, writes } = setup();
    store.patch("A", { isStreaming: true });
    vi.advanceTimersByTime(50);
    store.patch("A", { isStreaming: false, history: HISTORY });
    expect(writes.map((w) => w[1])).toEqual(["working", "done"]);
  });

  it("writes nothing when the status did not change", () => {
    const { store, writes } = setup();
    store.patch("A", { title: "renamed" });
    store.patch("A", { history: HISTORY }); // new -> done is a change...
    const n = writes.length;
    store.patch("A", { title: "again" });
    store.patch("A", { usage: undefined });
    vi.advanceTimersByTime(5000);
    expect(writes).toHaveLength(n);
  });

  it("does not write what a session already was when the writer started", () => {
    const store = fakeStore(["A"]);
    store.patch("A", { history: HISTORY });
    const writes: unknown[] = [];
    startStatusWriter(
      store,
      { writeStatus: (...a) => void writes.push(a) },
      { liveFlags: () => NO_LIVE_WORK },
    );
    store.patch("A", { title: "x" });
    expect(writes).toEqual([]);
  });

  it("only records a session it sees for the first time later, and does not write it when it closes unchanged", () => {
    const { store, writes } = setup(["A"]);
    // Opened from disk: another window may have written "working" for it
    store.open("B", { history: HISTORY, loop: { status: "waiting" } as never });
    vi.advanceTimersByTime(5000);
    expect(writes).toEqual([]);
    store.close("B");
    expect(writes).toEqual([]);
    // Once it changes here, it is this window's to write
    store.open("B", { history: HISTORY });
    store.patch("B", { isStreaming: true });
    store.close("B");
    expect(writes.map((w) => [w[0], w[1]])).toEqual([
      ["B", "working"],
      ["B", "stopped"],
    ]);
  });

  it("writes the last status of a closed runtime once", () => {
    const { store, writes } = setup(["A", "B"]);
    store.patch("B", { isStreaming: true });
    expect(writes).toEqual([["B", "working", 10_000]]);
    vi.advanceTimersByTime(10);
    store.close("B"); // aborted: stopped
    expect(writes.map((w) => [w[0], w[1]])).toEqual([
      ["B", "working"],
      ["B", "stopped"],
    ]);
    store.patch("A", { title: "t" });
    vi.advanceTimersByTime(5000);
    expect(writes).toHaveLength(2);
  });

  it("a runtime closed in a settled status writes nothing more", () => {
    const { store, writes } = setup(["A", "B"]);
    store.patch("B", { history: HISTORY });
    const n = writes.length;
    store.close("B");
    expect(writes).toHaveLength(n);
  });

  it("writes nothing for the empty new session", () => {
    const { store, writes } = setup(["A", "B"]);
    store.patch("A", { title: "x" });
    store.open("C");
    store.close("C");
    vi.advanceTimersByTime(5000);
    expect(writes).toEqual([]);
  });

  it("writes queued as queued (core holds it) and leaves the rest of the sessions alone", () => {
    const { store, writes } = setup(["A", "B"]);
    store.patch("B", { run: { waitingForSlotSince: 1 } });
    expect(writes).toEqual([["B", "queued", 10_000]]);
    expect(durableStatus("new")).toBeUndefined();
  });

  it("keeps a status unwritten when the sink rejects, so it is tried again", async () => {
    const store = fakeStore(["A"]);
    let fail = true;
    const seen: string[] = [];
    startStatusWriter(
      store,
      {
        writeStatus: (_id, s) => {
          seen.push(s);
          return fail ? Promise.reject(new Error("not listed")) : undefined;
        },
      },
      { liveFlags: () => NO_LIVE_WORK },
    );
    store.patch("A", { history: HISTORY });
    await Promise.resolve();
    await Promise.resolve();
    fail = false;
    vi.advanceTimersByTime(1500);
    store.patch("A", { history: HISTORY.slice(0, 1), isStreaming: true });
    store.patch("A", { isStreaming: false, history: HISTORY });
    expect(seen.filter((s) => s === "done").length).toBeGreaterThanOrEqual(2);
  });

  it("dispose writes what is held and stops listening", () => {
    const { store, writes, writer } = setup();
    store.patch("A", { isStreaming: true });
    vi.advanceTimersByTime(10);
    store.patch("A", { loop: { status: "waiting" } as never });
    expect(writes).toHaveLength(1);
    writer.dispose();
    expect(writes.map((w) => w[1])).toEqual(["working", "needs-you"]);
    store.patch("A", { isStreaming: false, loop: undefined });
    expect(writes).toHaveLength(2);
  });
});
