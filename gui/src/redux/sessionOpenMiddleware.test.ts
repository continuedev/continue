import { describe, expect, it } from "vitest";
import { MockIdeMessenger } from "../context/MockIdeMessenger";
import { closeRuntime, switchSession } from "./sessions/runtimesSlice";
import { newSession } from "./slices/sessionSlice";
import { setupStore } from "./store";

async function settle() {
  for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 0));
}

describe("sessionOpenMiddleware at start", () => {
  it("tells core which sessions this webview holds open, before it opens any", async () => {
    const messenger = new MockIdeMessenger();
    const calls: { type: string; data: any }[] = [];
    const request = messenger.request.bind(messenger);
    messenger.request = (async (type: any, data: any) => {
      calls.push({ type, data });
      return request(type, data);
    }) as typeof messenger.request;
    const store = setupStore({ ideMessenger: messenger });
    await settle();
    // A reloaded webview starts with nothing open: core drops what the old one left
    expect(calls[0]).toEqual({
      type: "history/closeOthers",
      data: { keep: [] },
    });

    store.dispatch(
      newSession({
        sessionId: "shown",
        title: "Shown",
        workspaceDirectory: "",
        history: [
          {
            message: { id: "m", role: "user", content: "hi" },
            contextItems: [],
          },
        ],
      } as any),
    );
    await settle();
    const types = calls.map((c) => `${c.type}:${c.data?.id ?? ""}`);
    expect(types.indexOf("history/open:shown")).toBeGreaterThan(0);
  });
});

describe("sessionOpenMiddleware with a parked session", () => {
  const withMessages = (id: string) =>
    ({
      sessionId: id,
      title: id,
      workspaceDirectory: "",
      history: [
        {
          message: { id: `m-${id}`, role: "user", content: "hi" },
          contextItems: [],
        },
      ],
    }) as any;

  it("keeps a session open in core while it runs parked, and closes it when it is closed", async () => {
    const messenger = new MockIdeMessenger();
    const calls: string[] = [];
    const request = messenger.request.bind(messenger);
    messenger.request = (async (type: any, data: any) => {
      calls.push(`${type}:${data?.id ?? ""}`);
      return request(type, data);
    }) as typeof messenger.request;
    const store = setupStore({ ideMessenger: messenger });
    store.dispatch(newSession(withMessages("A")));
    await settle();
    expect(calls).toContain("history/open:A");

    // A is parked behind B: still open, so a cleanup or a trash in another
    // window leaves it alone
    store.dispatch(switchSession({ load: withMessages("B") }));
    await settle();
    expect(store.getState().runtimes.parked.A).toBeDefined();
    expect(calls).toContain("history/open:B");
    expect(calls).not.toContain("history/close:A");

    // Closed: it leaves the window, and core is told once
    store.dispatch(closeRuntime("A", "closed by the test"));
    await settle();
    expect(calls.filter((c) => c === "history/close:A")).toHaveLength(1);
    expect(calls).not.toContain("history/close:B");
  });

  it("with one session, closes the one a new session replaces, as before", async () => {
    const messenger = new MockIdeMessenger();
    const calls: string[] = [];
    const request = messenger.request.bind(messenger);
    messenger.request = (async (type: any, data: any) => {
      calls.push(`${type}:${data?.id ?? ""}`);
      return request(type, data);
    }) as typeof messenger.request;
    const store = setupStore({ ideMessenger: messenger });
    store.dispatch(newSession(withMessages("A")));
    await settle();
    store.dispatch(newSession(withMessages("B")));
    await settle();
    expect(calls.filter((c) => c === "history/close:A")).toHaveLength(1);
    expect(calls).toContain("history/open:B");
  });
});
