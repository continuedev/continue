import { act } from "@testing-library/react";
import type { LoopState } from "core";
import { NEW_SESSION_TITLE } from "core/util/constants";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MockIdeMessenger } from "../../context/MockIdeMessenger";
import {
  closeRuntime,
  switchSession,
} from "../../redux/sessions/runtimesSlice";
import { withSession } from "../../redux/sessions/scope";
import { EMPTY_CONFIG, updateConfig } from "../../redux/slices/configSlice";
import {
  newSession,
  setActive,
  setInactive,
  setLoop,
  updateHistoryItemAtIndex,
  updateSessionTitle,
} from "../../redux/slices/sessionSlice";
import { setupStore } from "../../redux/store";
import { mcpElicitationQueue } from "../../util/mcpElicitationQueue";
import { resetPanelVisibility } from "../../util/panelVisibility";
import { hostSaysPanelVisible } from "../../util/test/panelVisibility";
import { renderWithProviders } from "../../util/test/render";
import { resetAnnouncer } from "./announcer";
import { ChatAnnouncer } from "./ChatAnnouncer";

/*
 * What the editor is told about sessions that are not on screen: the same as
 * about the one that is, once, and by name.
 */

let visibility: "visible" | "hidden" = "visible";

const call = (id: string, status: string) => ({
  toolCallId: id,
  toolCall: {
    id,
    type: "function",
    function: { name: "run_terminal_command", arguments: "{}" },
  },
  parsedArgs: { command: "echo SECRET" },
  status,
});

async function setup(ui: Record<string, unknown>) {
  const ideMessenger = new MockIdeMessenger();
  const post = vi.spyOn(ideMessenger, "post");
  const store = setupStore({ ideMessenger });
  await renderWithProviders(<ChatAnnouncer />, {
    store,
    mockIdeMessenger: ideMessenger,
  });
  const dispatch = (action: any) =>
    act(async () => {
      store.dispatch(action);
    });
  await dispatch(
    updateConfig({ ...EMPTY_CONFIG, ui: { ...EMPTY_CONFIG.ui, ...ui } }),
  );
  await dispatch(
    newSession({
      sessionId: "a",
      title: "Fix login",
      workspaceDirectory: "",
      history: [
        { message: { role: "user", content: "hi" }, contextItems: [] },
        { message: { role: "assistant", content: "" }, contextItems: [] },
      ],
    } as any),
  );
  const inA = (action: any) => dispatch(withSession("a", (d) => d(action)));
  const setCalls = (calls: object[]) =>
    inA(
      updateHistoryItemAtIndex({
        index: 1,
        updates: { toolCallStates: calls },
      } as any),
    );
  const events = () =>
    post.mock.calls
      .filter(([type]: any[]) => type === "attention/notify")
      .map(([, event]: any[]) => event)
      .filter((e: any) => e.state !== "reset");
  const toasts = () =>
    post.mock.calls.filter(([type]: any[]) => type === "showToast");
  return { store, dispatch, inA, setCalls, events, toasts };
}

const setVisibility = (next: typeof visibility) =>
  act(async () => {
    visibility = next;
    document.dispatchEvent(new Event("visibilitychange"));
  });

beforeEach(() => {
  resetAnnouncer();
  mcpElicitationQueue.clear();
  visibility = "visible";
  vi.spyOn(document, "visibilityState", "get").mockImplementation(
    () => visibility,
  );
});
afterEach(() => {
  resetPanelVisibility();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("Notify When Waiting For You, over all live sessions", () => {
  const on = { notifyWhenWaiting: true };

  it("switching away from a waiting session renames the item, and does not end it", async () => {
    const s = await setup(on);
    await s.setCalls([call("c", "generated")]);
    await s.dispatch(switchSession({}));
    const item = {
      kind: "approval",
      state: "waiting",
      sessionId: "a",
      id: "c",
      action: "command",
    };
    expect(s.events()).toEqual([item, { ...item, title: "Fix login" }]);

    await s.setCalls([call("c", "done")]);
    expect(s.events().slice(2)).toEqual([
      { ...item, title: "Fix login", state: "over" },
    ]);
  });

  it("reports an approval that comes up in a hidden session, by its title only", async () => {
    const s = await setup(on);
    await s.dispatch(switchSession({}));
    await s.setCalls([call("c", "generated")]);
    expect(s.events()).toMatchObject([{ id: "c", title: "Fix login" }]);
    expect(JSON.stringify(s.events())).not.toMatch(/SECRET|run_terminal/);
  });

  it("names a chat that has no title yet by its first message", async () => {
    const s = await setup(on);
    await s.inA(updateSessionTitle(NEW_SESSION_TITLE));
    await s.dispatch(switchSession({}));
    await s.setCalls([call("c", "generated")]);
    expect(s.events()).toMatchObject([{ id: "c", title: "hi" }]);
  });

  it("reports the end of a hidden session's long turn once", async () => {
    const s = await setup(on);
    vi.useFakeTimers();
    await s.inA(setActive());
    await act(() => vi.advanceTimersByTimeAsync(20_000));
    await s.dispatch(switchSession({}));
    await act(() => vi.advanceTimersByTimeAsync(20_000));
    await s.inA(setInactive());
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    const ended = {
      kind: "turn-ended",
      state: "done",
      sessionId: "a",
      title: "Fix login",
    };
    expect(s.events()).toEqual([ended]);
    // Coming back to it is not another end
    await s.dispatch(switchSession({ to: "a" }));
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    expect(s.events()).toEqual([ended]);
  });

  it("reports a hidden loop's question once, also when the loop later stops for it", async () => {
    const s = await setup(on);
    await s.dispatch(switchSession({}));
    const loop = (over: object) =>
      s.inA(
        setLoop({
          status: "running",
          autonomy: "auto",
          items: [],
          questions: [{ id: "q", question: "SECRET?", kind: "blocking" }],
          ...over,
        } as unknown as LoopState),
      );
    await loop({});
    const question = {
      kind: "question",
      state: "waiting",
      sessionId: "a",
      id: "q",
      title: "Fix login",
    };
    expect(s.events()).toEqual([question]);
    await loop({ status: "waiting", waitingSince: "1" });
    expect(s.events()).toEqual([question]);
    await loop({ status: "stopped", stopReason: "stopped" });
    expect(s.events()).toEqual([question, { ...question, state: "over" }]);
    // An Unattended loop decides by itself
    await loop({ autonomy: "unattended" });
    expect(s.events()).toHaveLength(2);
  });

  it("a session that is closed no longer waits", async () => {
    const s = await setup(on);
    await s.setCalls([call("c", "generated")]);
    await s.dispatch(switchSession({}));
    await s.dispatch(closeRuntime("a", "test"));
    expect(s.events().at(-1)).toMatchObject({ id: "c", state: "over" });
  });

  it("a server's form is not over when the person switches chats", async () => {
    const s = await setup(on);
    await act(async () => {
      mcpElicitationQueue.add({
        requestId: "q",
        server: "x",
        message: "?",
        fields: [],
      });
    });
    await s.dispatch(switchSession({}));
    expect(s.events()).toEqual([
      { kind: "question", state: "waiting", sessionId: "a", id: "q" },
    ]);
  });
});

describe("Notify When Approval Is Needed, for a hidden session", () => {
  it("raises one notice when the panel is hidden, and withdraws it", async () => {
    const s = await setup({});
    await s.dispatch(switchSession({}));
    await s.setCalls([call("c", "generated"), call("d", "generated")]);
    // The chat says so itself while it is visible
    expect(s.events()).toEqual([]);
    await setVisibility("hidden");
    const notice = {
      kind: "approval",
      state: "waiting",
      sessionId: "a",
      id: "c",
      action: "command",
      title: "Fix login",
      atOnce: true,
    };
    expect(s.events()).toEqual([notice]);
    // Again hidden, and the first call answered: still the same wait
    await setVisibility("visible");
    await setVisibility("hidden");
    await s.setCalls([call("c", "done"), call("d", "generated")]);
    expect(s.events()).toEqual([notice]);
    await s.setCalls([call("c", "done"), call("d", "done")]);
    expect(s.events().slice(1)).toEqual([
      { kind: "approval", id: "c", sessionId: "a", state: "over" },
    ]);
    expect(s.toasts()).toEqual([]);
  });

  // VS Code: the host says it, and visibilityState stays "visible"
  it.each(["before", "after"])(
    "raises one notice when the host hides the panel %s the approval arrives",
    async (when) => {
      const s = await setup({});
      await s.dispatch(switchSession({}));
      if (when === "before") await hostSaysPanelVisible(false);
      await s.setCalls([call("c", "generated")]);
      if (when === "after") {
        expect(s.events()).toEqual([]);
        await hostSaysPanelVisible(false);
      }
      expect(document.visibilityState).toBe("visible");
      expect(s.events()).toMatchObject([
        { id: "c", title: "Fix login", atOnce: true },
      ]);
      await hostSaysPanelVisible(true);
      await hostSaysPanelVisible(false);
      expect(s.events()).toHaveLength(1);
      expect(s.toasts()).toEqual([]);
    },
  );

  it("names a chat that has no title yet by its first message", async () => {
    const s = await setup({});
    await s.inA(updateSessionTitle(NEW_SESSION_TITLE));
    await s.dispatch(switchSession({}));
    await hostSaysPanelVisible(false);
    await s.setCalls([call("c", "generated")]);
    expect(s.events()).toMatchObject([{ id: "c", title: "hi" }]);
  });

  it("does not repeat what was said while the session was on screen", async () => {
    visibility = "hidden";
    const s = await setup({});
    await s.setCalls([call("c", "generated")]);
    expect(s.toasts()).toHaveLength(1);
    await s.dispatch(switchSession({}));
    expect(s.events()).toEqual([]);
    expect(s.toasts()).toHaveLength(1);
  });

  it("is silent when the setting is off", async () => {
    visibility = "hidden";
    const s = await setup({ notifyOnApproval: false });
    await s.dispatch(switchSession({}));
    await s.setCalls([call("c", "generated")]);
    expect(s.events()).toEqual([]);
  });
});
