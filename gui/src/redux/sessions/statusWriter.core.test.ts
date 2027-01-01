import type { Session } from "core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MockIdeMessenger } from "../../context/MockIdeMessenger";
import {
  newSession,
  setActive,
  setAllSessionMetadata,
  setInactive,
} from "../slices/sessionSlice";
import { setupStore } from "../store";
import { switchSession } from "./runtimesSlice";
import { withSession } from "./scope";
import { coreStatusSink, startStatusWriter } from "./statusWriter";

/*
 * The status writer through its real sink (history/setRunFields), on the
 * real reducers: what core is asked to write, and what it is never asked.
 */

const loaded = (id: string): Session => ({
  sessionId: id,
  title: id,
  workspaceDirectory: "",
  history: [
    { message: { role: "user", content: "hi" }, contextItems: [] },
    { message: { role: "assistant", content: "hello" }, contextItems: [] },
  ],
});

function setup() {
  const ideMessenger = new MockIdeMessenger();
  /** Sessions core lists; a status for any other is answered undefined */
  const listed = new Set<string>();
  const calls: { id: string; fields: object }[] = [];
  ideMessenger.responseHandlers["history/setRunFields"] = (async (data: {
    id: string;
    fields: object;
  }) => {
    calls.push(data);
    return listed.has(data.id)
      ? { sessionId: data.id, title: data.id, dateCreated: "1" }
      : undefined;
  }) as never;
  const store = setupStore({ ideMessenger });
  store.dispatch(newSession(loaded("A")));
  listed.add("A");
  const inA = (action: Parameters<typeof store.dispatch>[0]) =>
    store.dispatch(withSession("A", (d) => d(action as never)) as never);
  return { ideMessenger, store, listed, calls, inA };
}

const flush = async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};

describe("coreStatusSink", () => {
  it("asks core for history/setRunFields with the status and its time", async () => {
    const { ideMessenger, calls } = setup();
    await coreStatusSink(ideMessenger).writeStatus("A", "queued", 42, false);
    expect(calls).toEqual([
      { id: "A", fields: { status: "queued", statusAt: 42 } },
    ]);
  });

  it("removes the mark of a background chat with the status of the one on screen", async () => {
    const { ideMessenger, calls } = setup();
    await coreStatusSink(ideMessenger).writeStatus("A", "working", 42, true);
    expect(calls).toEqual([
      {
        id: "A",
        fields: { status: "working", statusAt: 42, background: null },
      },
    ]);
  });

  it("takes a status core keeps for the first save as written, and rejects on an error", async () => {
    const { ideMessenger } = setup();
    const sink = coreStatusSink(ideMessenger);
    await sink.writeStatus("not-saved", "working", 1, false);
    ideMessenger.responseHandlers["history/setRunFields"] = (async () => {
      throw new Error("its file cannot be changed safely");
    }) as never;
    await expect(sink.writeStatus("A", "working", 1, false)).rejects.toThrow(
      "cannot be changed safely",
    );
  });
});

describe("the status writer with the core sink", () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: 10_000 });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("writes each change of a saved session once, and nothing for an empty new one", async () => {
    const { store, calls, inA, ideMessenger } = setup();
    const writer = startStatusWriter(store, coreStatusSink(ideMessenger));
    // Starting records what A is; it writes nothing
    expect(calls).toEqual([]);

    inA(setActive());
    await flush();
    expect(calls.map((c) => c.fields)).toEqual([
      { status: "working", statusAt: 10_000, background: null },
    ]);
    // The end of a turn is written at once
    vi.setSystemTime(10_100);
    inA(setInactive());
    await flush();
    expect(calls.map((c) => [c.id, (c.fields as any).status])).toEqual([
      ["A", "working"],
      ["A", "done"],
    ]);

    // A is parked behind a new, empty session: B is never written
    store.dispatch(switchSession({}));
    await flush();
    vi.advanceTimersByTime(5_000);
    await flush();
    expect(calls).toHaveLength(2);
    // Nothing changed in A: nothing more is written for it
    inA(setInactive());
    await flush();
    expect(calls).toHaveLength(2);
    writer.dispose();
  });

  it("hands core a status left over from a window that is gone, once, and again at the close", async () => {
    const { store, calls, ideMessenger } = setup();
    const writer = startStatusWriter(store, coreStatusSink(ideMessenger));
    const list = (status: "working" | "done") =>
      store.dispatch(
        setAllSessionMetadata([
          {
            sessionId: "A",
            title: "A",
            dateCreated: "1",
            workspaceDirectory: "",
            status,
          },
        ]),
      );
    // The list arrives after the session does
    list("working");
    await flush();
    const correction = {
      id: "A",
      fields: { status: "done", statusAt: 10_000 },
      onlyLeftOver: true,
    };
    expect(calls).toEqual([correction]);
    list("working");
    await flush();
    expect(calls).toHaveLength(1);
    // Still so when it is left: another window had it, and may be gone by now
    store.dispatch(newSession());
    await flush();
    expect(calls).toEqual([correction, correction]);
    // Opened again with the list at hand
    store.dispatch(newSession(loaded("A")));
    await flush();
    expect(calls).toHaveLength(3);
    // Corrected: nothing more
    list("done");
    store.dispatch(newSession());
    await flush();
    expect(calls).toHaveLength(3);
    writer.dispose();
  });

  it("does not correct a status that is right, or one this window writes itself", async () => {
    const { store, calls, inA, ideMessenger } = setup();
    const writer = startStatusWriter(store, coreStatusSink(ideMessenger));
    inA(setActive());
    await flush();
    store.dispatch(
      setAllSessionMetadata([
        {
          sessionId: "A",
          title: "A",
          dateCreated: "1",
          workspaceDirectory: "",
          status: "working",
        },
      ]),
    );
    inA(setInactive());
    await flush();
    store.dispatch(newSession());
    await flush();
    expect(calls.map((c) => c.fields)).toEqual([
      { status: "working", statusAt: 10_000, background: null },
      { status: "done", statusAt: 10_000, background: null },
    ]);
    writer.dispose();
  });

  it("writes the end of a turn whose start core keeps for the first save", async () => {
    const { store, calls, listed, inA, ideMessenger } = setup();
    listed.delete("A");
    const writer = startStatusWriter(store, coreStatusSink(ideMessenger));
    inA(setActive());
    await flush();
    // Core answered that it does not list A, and keeps the status
    expect(calls).toHaveLength(1);

    // The turn ends where the writer found A at its start (done). Core would
    // write the working it keeps, so the end is said as well
    vi.setSystemTime(12_000);
    inA(setInactive());
    await flush();
    vi.setSystemTime(14_000);
    inA(setActive());
    await flush();
    expect(calls.map((c) => (c.fields as any).status)).toEqual([
      "working",
      "done",
      "working",
    ]);
    writer.dispose();
  });
});
