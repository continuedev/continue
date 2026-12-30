import { afterEach, describe, expect, it, vi } from "vitest";
import { cancelStream } from "../../redux/thunks/cancelStream";
import { pauseLoopThunk, stopLoopThunk } from "../../redux/thunks/loop";
import { getEmptyRootState } from "../test/mockStore";
import {
  abortLoopWorkers,
  isLoopWorkerLive,
  liveLoopWorkers,
  registerLoopWorker,
  stopLoopWorker,
  WORKER_STOPPED_BY_USER,
  WORKERS_STOPPED_WITH_LOOP,
} from "./loopWorkers";

// cancelStream's loop bookkeeping is not what these tests are about
vi.mock("../../redux/util/loopCommit", () => ({ commitLoop: vi.fn() }));
vi.mock("core/util/loopMode", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  interruptLoop: vi.fn((loop: unknown) => loop),
}));

const unregisters: (() => void)[] = [];

function worker(sessionId: string, itemId: string) {
  const controller = new AbortController();
  const unregister = registerLoopWorker(sessionId, itemId, controller);
  unregisters.push(unregister);
  return { controller, unregister };
}

function reasonOf(controller: AbortController): string | undefined {
  return (controller.signal.reason as Error | undefined)?.message;
}

afterEach(() => {
  while (unregisters.length) unregisters.pop()!();
});

describe("loop workers by session", () => {
  it("aborting session A's workers leaves session B's running", () => {
    const a1 = worker("A", "1");
    const a2 = worker("A", "2");
    // The same item id in another session's plan
    const b1 = worker("B", "1");
    expect(abortLoopWorkers(undefined, "A")).toBe(2);
    expect(reasonOf(a1.controller)).toBe(WORKERS_STOPPED_WITH_LOOP);
    expect(a2.controller.signal.aborted).toBe(true);
    expect(b1.controller.signal.aborted).toBe(false);
  });

  it("with no session named, every session's workers end, as before", () => {
    const a = worker("A", "1");
    const b = worker("B", "7");
    expect(abortLoopWorkers("The session changed")).toBe(2);
    expect(reasonOf(a.controller)).toBe("The session changed");
    expect(reasonOf(b.controller)).toBe("The session changed");
  });

  it("a finished worker is removed", () => {
    const a = worker("A", "1");
    expect(isLoopWorkerLive("1", "A")).toBe(true);
    a.unregister();
    expect(isLoopWorkerLive("1", "A")).toBe(false);
    expect(isLoopWorkerLive("1")).toBe(false);
    expect(liveLoopWorkers()).toEqual([]);
    expect(abortLoopWorkers()).toBe(0);
    expect(a.controller.signal.aborted).toBe(false);
  });

  it("an old worker's unregister does not remove a newer worker of the same item", () => {
    const first = worker("A", "1");
    const second = worker("A", "1");
    first.unregister();
    expect(isLoopWorkerLive("1", "A")).toBe(true);
    expect(abortLoopWorkers(undefined, "A")).toBe(1);
    expect(second.controller.signal.aborted).toBe(true);
    expect(first.controller.signal.aborted).toBe(false);
  });

  it("the row's Stop ends the item's worker in the session named, or in any session", () => {
    const a = worker("A", "3");
    const b = worker("B", "3");
    expect(stopLoopWorker("3", "B")).toBe(true);
    expect(reasonOf(b.controller)).toBe(WORKER_STOPPED_BY_USER);
    expect(a.controller.signal.aborted).toBe(false);
    expect(stopLoopWorker("4", "A")).toBe(false);
    expect(stopLoopWorker("3")).toBe(true);
    expect(a.controller.signal.aborted).toBe(true);
  });

  it("Stop in a session (cancelStream) ends that session's wave only", async () => {
    const a = worker("A", "1");
    const b = worker("B", "1");
    const base = getEmptyRootState();
    const state = {
      ...base,
      session: {
        ...base.session,
        id: "A",
        loop: { parallel: [{ itemId: "1" }] },
      },
    };
    await cancelStream()(
      vi.fn((action: unknown) => action) as never,
      (() => state) as never,
      {} as never,
    );
    expect(reasonOf(a.controller)).toBe(WORKERS_STOPPED_WITH_LOOP);
    expect(b.controller.signal.aborted).toBe(false);
  });

  it("the loop's Stop, and leaving Loop, in a session end that session's wave only", async () => {
    for (const thunk of [stopLoopThunk, pauseLoopThunk]) {
      const a = worker("A", "1");
      const b = worker("B", "1");
      const base = getEmptyRootState();
      const state = {
        ...base,
        session: {
          ...base.session,
          id: "A",
          loop: { status: "running", parallel: [{ itemId: "1" }] },
        },
      };
      await thunk()(
        vi.fn((action: unknown) => action) as never,
        (() => state) as never,
        {} as never,
      );
      expect(a.controller.signal.aborted).toBe(true);
      expect(b.controller.signal.aborted).toBe(false);
      a.unregister();
      b.unregister();
    }
  });

  it("lists live workers of one session or of all", () => {
    worker("A", "1");
    worker("A", "2");
    worker("B", "5");
    expect(liveLoopWorkers("A")).toEqual(["1", "2"]);
    expect(liveLoopWorkers("C")).toEqual([]);
    expect(liveLoopWorkers().sort()).toEqual(["1", "2", "5"]);
    expect(isLoopWorkerLive("5")).toBe(true);
    expect(isLoopWorkerLive("5", "A")).toBe(false);
  });
});
