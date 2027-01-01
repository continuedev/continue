import type { Session } from "core";
import { describe, expect, it } from "vitest";
import { MockIdeMessenger } from "../../context/MockIdeMessenger";
import {
  enqueueMessage,
  newSession,
  requestQueuedMessagesSend,
  setActive,
  setInactive,
  setQueuePaused,
  takeQueuedMessages,
} from "../slices/sessionSlice";
import { setupStore } from "../store";
import { clearPause, pauseSession } from "./runControl";
import { switchSession } from "./runtimesSlice";
import { selectRuntime, withSession } from "./scope";
import { deriveStatus, liveFlagsOf } from "./status";

/*
 * The status of a session as the joined code produces it: the real reducers,
 * pause and resume (runControl.ts) and the message queue the drivers send
 * (sendSessionInput.ts), not runtimes built by hand.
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

const queued = () =>
  enqueueMessage({
    editorState: { type: "doc", content: [] },
    modifiers: { useCodebase: false, noContext: true },
  });

/** A store showing session "A", or with "A" parked behind "B" */
function storeWithA(where: "shown" | "parked") {
  const store = setupStore({ ideMessenger: new MockIdeMessenger() });
  store.dispatch(newSession(loaded("A")));
  if (where === "parked") {
    store.dispatch(switchSession({ load: loaded("B") }));
    expect(store.getState().session.id).toBe("B");
  }
  const inA = (action: Parameters<typeof store.dispatch>[0]) =>
    store.dispatch(withSession("A", (d) => d(action as never)) as never);
  const statusOfA = () => {
    const rt = selectRuntime(store.getState(), "A")!;
    return deriveStatus(rt, liveFlagsOf(rt));
  };
  return { store, inA, statusOfA };
}

describe("status from the joined code's real state", () => {
  for (const where of ["shown", "parked"] as const) {
    describe(`session ${where}`, () => {
      it("paused: a pause asked for while idle takes effect at once; Resume lifts it", () => {
        const { inA, statusOfA } = storeWithA(where);
        expect(statusOfA()).toBe("done");
        inA(pauseSession());
        expect(statusOfA()).toBe("paused");
        inA(clearPause());
        expect(statusOfA()).toBe("done");
      });

      it("pausing while a reply streams is working; at the turn's end it is paused", () => {
        const { inA, statusOfA } = storeWithA(where);
        inA(setActive());
        inA(pauseSession());
        expect(statusOfA()).toBe("working");
        inA(setInactive());
        expect(statusOfA()).toBe("paused");
      });

      it("queued: the turn ended and a message waits to be sent; sent, it is done", () => {
        const { inA, statusOfA } = storeWithA(where);
        inA(setActive());
        inA(queued());
        // Typed while the agent works: still working
        expect(statusOfA()).toBe("working");
        inA(setInactive());
        inA(requestQueuedMessagesSend());
        expect(statusOfA()).toBe("queued");
        // The driver takes the queue to send it
        inA(takeQueuedMessages());
        expect(statusOfA()).toBe("done");
      });

      it("a queue held by a pause, or paused itself, is not queued", () => {
        const { inA, statusOfA } = storeWithA(where);
        inA(queued());
        inA(pauseSession());
        inA(requestQueuedMessagesSend());
        expect(statusOfA()).toBe("paused");
        inA(clearPause());
        inA(setQueuePaused(true));
        inA(requestQueuedMessagesSend());
        expect(statusOfA()).toBe("done");
      });
    });
  }
});
