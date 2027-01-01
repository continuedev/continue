import type { AttentionEvent } from "core/util/attention";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const vs = vi.hoisted(() => ({
  state: { focused: true },
  windowListeners: [] as (() => void)[],
  showInformationMessage: vi.fn(
    (..._args: unknown[]): Promise<string | undefined> =>
      Promise.resolve(undefined),
  ),
}));

vi.mock("vscode", () => ({
  window: {
    state: vs.state,
    showInformationMessage: vs.showInformationMessage,
    onDidChangeWindowState: (listener: () => void) => {
      vs.windowListeners.push(listener);
      return { dispose: () => {} };
    },
  },
}));

import {
  notifyPerson,
  presenceChanged,
  registerHostNotifications,
} from "./hostNotifications";

let visible = true;
const reveal = vi.fn();

function setPresence(next: { visible?: boolean; focused?: boolean }) {
  visible = next.visible ?? visible;
  if (next.focused !== undefined) {
    vs.state.focused = next.focused;
    vs.windowListeners.forEach((l) => l());
  }
  presenceChanged();
}

const approval = (
  state: AttentionEvent["state"],
  id = "call-1",
): AttentionEvent => ({
  kind: "approval",
  state,
  sessionId: "s1",
  id,
  action: "command",
});

const shown = () => vs.showInformationMessage.mock.calls;

beforeEach(() => {
  vi.useFakeTimers();
  visible = true;
  vs.state.focused = true;
  vs.windowListeners.length = 0;
  vs.showInformationMessage.mockReset();
  vs.showInformationMessage.mockResolvedValue(undefined);
  reveal.mockReset();
  registerHostNotifications({ isChatVisible: () => visible, reveal });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("host notifications (UX62)", () => {
  it("notifies only once 30 s have passed with the chat hidden", async () => {
    setPresence({ visible: false });
    notifyPerson(approval("waiting"));
    await vi.advanceTimersByTimeAsync(29_999);
    expect(shown()).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(shown()).toEqual([
      [
        "Continuous is waiting for your approval of a terminal command.",
        "Show",
      ],
    ]);
  });

  it("notifies when the chat is visible but the window is not focused", async () => {
    setPresence({ focused: false });
    notifyPerson(approval("waiting"));
    await vi.advanceTimersByTimeAsync(30_000);
    expect(shown()).toHaveLength(1);
  });

  it("says nothing while the chat is visible in a focused window", async () => {
    notifyPerson(approval("waiting"));
    notifyPerson({ kind: "turn-ended", state: "done", sessionId: "s1" });
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(shown()).toHaveLength(0);
  });

  it("counts the 30 s from when the person leaves, and starts again on return", async () => {
    notifyPerson(approval("waiting"));
    await vi.advanceTimersByTimeAsync(60_000);
    setPresence({ focused: false });
    await vi.advanceTimersByTimeAsync(20_000);
    setPresence({ focused: true });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(shown()).toHaveLength(0);
    setPresence({ visible: false });
    await vi.advanceTimersByTimeAsync(30_000);
    expect(shown()).toHaveLength(1);
  });

  it("drops the notification when the person answers before 30 s", async () => {
    setPresence({ visible: false });
    notifyPerson(approval("waiting"));
    await vi.advanceTimersByTimeAsync(20_000);
    notifyPerson(approval("over"));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(shown()).toHaveLength(0);
  });

  it("notifies once per waiting item", async () => {
    setPresence({ visible: false });
    notifyPerson(approval("waiting"));
    notifyPerson(approval("waiting"));
    await vi.advanceTimersByTimeAsync(30_000);
    notifyPerson(approval("waiting"));
    setPresence({ visible: true });
    setPresence({ visible: false });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(shown()).toHaveLength(1);
    notifyPerson(approval("waiting", "call-2"));
    await vi.advanceTimersByTimeAsync(30_000);
    expect(shown()).toHaveLength(2);
  });

  it("notifies an ended turn or stopped loop at once, dropping repeats", async () => {
    setPresence({ visible: false });
    notifyPerson({ kind: "turn-ended", state: "done", sessionId: "s1" });
    notifyPerson({ kind: "turn-ended", state: "done", sessionId: "s1" });
    notifyPerson({ kind: "loop-stopped", state: "done", sessionId: "s1" });
    expect(shown().map((c) => c[0])).toEqual([
      "Continuous has finished its turn.",
      "The Continuous loop has stopped.",
    ]);
  });

  it("forgets what was reported when a chat starts reporting afresh", async () => {
    setPresence({ visible: false });
    notifyPerson(approval("waiting"));
    notifyPerson({ state: "reset" });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(shown()).toHaveLength(0);
    notifyPerson(approval("waiting"));
    await vi.advanceTimersByTimeAsync(30_000);
    expect(shown()).toHaveLength(1);
  });

  it("never puts anything from the event in the text", async () => {
    setPresence({ visible: false });
    notifyPerson({
      kind: "approval",
      state: "waiting",
      sessionId: "session rm -rf /",
      id: "rm -rf /home/me",
      action: "cat /etc/passwd" as any,
      command: "rm -rf /",
    } as AttentionEvent);
    notifyPerson({
      kind: "rm -rf /" as any,
      state: "done",
      sessionId: "s1",
    });
    await vi.advanceTimersByTimeAsync(30_000);
    expect(shown().map((c) => c[0])).toEqual([
      "Continuous is waiting for your approval of an action.",
    ]);
  });

  it("Show reveals the chat at the waiting prompt", async () => {
    vs.showInformationMessage.mockResolvedValue("Show");
    setPresence({ visible: false });
    notifyPerson(approval("waiting"));
    await vi.advanceTimersByTimeAsync(30_000);
    expect(reveal).toHaveBeenCalledWith(approval("waiting"));
  });

  it("names a chat that left the screen, and keeps the clock of its item", async () => {
    setPresence({ visible: false });
    notifyPerson(approval("waiting"));
    await vi.advanceTimersByTimeAsync(20_000);
    notifyPerson({ ...approval("waiting"), title: "Fix login" });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(shown().map((c) => c[0])).toEqual([
      "The chat “Fix login” is waiting for your approval of a terminal command.",
    ]);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(shown()).toHaveLength(1);
  });

  it("notifies at once, and once, when the hidden panel asks for it", async () => {
    vs.showInformationMessage.mockResolvedValue("Show");
    setPresence({ visible: false });
    const event: AttentionEvent = {
      kind: "plan",
      state: "waiting",
      sessionId: "s2",
      id: "p",
      title: "Fix login",
      atOnce: true,
    };
    notifyPerson(event);
    notifyPerson(event);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(shown().map((c) => c[0])).toEqual([
      "The chat “Fix login” has a plan for you to look at.",
    ]);
    expect(reveal).toHaveBeenCalledWith(event);
  });
});
