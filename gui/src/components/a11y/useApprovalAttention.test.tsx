import { act } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MockIdeMessenger } from "../../context/MockIdeMessenger";
import { EMPTY_CONFIG, updateConfig } from "../../redux/slices/configSlice";
import {
  newSession,
  updateHistoryItemAtIndex,
} from "../../redux/slices/sessionSlice";
import { setupStore } from "../../redux/store";
import { resetPanelVisibility } from "../../util/panelVisibility";
import { hostSaysPanelVisible } from "../../util/test/panelVisibility";
import { renderWithProviders } from "../../util/test/render";
import { resetAnnouncer } from "./announcer";
import { ChatAnnouncer } from "./ChatAnnouncer";

let state: "visible" | "hidden" = "visible";
const setVisibility = async (next: "visible" | "hidden") => {
  state = next;
  await act(async () => {
    document.dispatchEvent(new Event("visibilitychange"));
  });
};

const call = (id: string, status: string, command = "echo SECRET=abc123") =>
  ({
    toolCallId: id,
    toolCall: {
      id,
      type: "function",
      function: { name: "run_terminal_command", arguments: "{}" },
    },
    parsedArgs: { command },
    status,
  }) as any;

const setCalls = (store: any, calls: any[]) =>
  act(async () => {
    store.dispatch(
      updateHistoryItemAtIndex({
        index: 1,
        updates: { toolCallStates: calls },
      } as any),
    );
  });

async function setup(ui: Record<string, unknown> = {}) {
  const ideMessenger = new MockIdeMessenger();
  const post = vi.spyOn(ideMessenger, "post");
  const store = setupStore({ ideMessenger });
  await renderWithProviders(<ChatAnnouncer />, {
    store,
    mockIdeMessenger: ideMessenger,
  });
  await act(async () => {
    store.dispatch(
      updateConfig({ ...EMPTY_CONFIG, ui: { ...EMPTY_CONFIG.ui, ...ui } }),
    );
    store.dispatch(
      newSession({
        sessionId: "s",
        title: "t",
        workspaceDirectory: "",
        history: [
          { message: { role: "user", content: "hi" }, contextItems: [] },
          { message: { role: "assistant", content: "" }, contextItems: [] },
        ],
      } as any),
    );
  });
  return { store, post };
}

const toasts = (post: ReturnType<typeof vi.spyOn>) =>
  post.mock.calls.filter((c: any[]) => c[0] === "showToast");

describe("approval attention", () => {
  beforeEach(() => {
    resetAnnouncer();
    state = "visible";
    vi.spyOn(document, "visibilityState", "get").mockImplementation(
      () => state,
    );
  });
  afterEach(() => {
    resetPanelVisibility();
    vi.restoreAllMocks();
  });

  it("sends one plain notice naming the tool when the panel is hidden", async () => {
    state = "hidden";
    const { store, post } = await setup();
    await setCalls(store, [call("a", "generated")]);
    expect(toasts(post)).toEqual([
      [
        "showToast",
        [
          "info",
          "Continuous is waiting for your approval: run_terminal_command",
        ],
      ],
    ]);
    expect(JSON.stringify(toasts(post))).not.toContain("SECRET");
  });

  it("stays silent while the panel is visible", async () => {
    const { store, post } = await setup();
    await setCalls(store, [call("a", "generated")]);
    expect(toasts(post)).toHaveLength(0);
  });

  it("notifies when the panel is hidden after the call appeared, once", async () => {
    const { store, post } = await setup();
    await setCalls(store, [call("a", "generated")]);
    await setVisibility("hidden");
    expect(toasts(post)).toHaveLength(1);
    await setVisibility("visible");
    await setVisibility("hidden");
    expect(toasts(post)).toHaveLength(1);
  });

  // VS Code: the host says it, and visibilityState stays "visible"
  it("notifies once when the host says the panel is hidden", async () => {
    const { store, post } = await setup();
    await hostSaysPanelVisible(false);
    expect(document.visibilityState).toBe("visible");
    await setCalls(store, [call("a", "generated")]);
    expect(toasts(post)).toHaveLength(1);
  });

  it("notifies once when the host hides the panel after the call appeared", async () => {
    const { store, post } = await setup();
    await hostSaysPanelVisible(true);
    await setCalls(store, [call("a", "generated")]);
    expect(toasts(post)).toHaveLength(0);
    await hostSaysPanelVisible(false);
    expect(toasts(post)).toHaveLength(1);
    await hostSaysPanelVisible(true);
    await hostSaysPanelVisible(false);
    expect(toasts(post)).toHaveLength(1);
  });

  it("does not notify for an additional call, an answer, or a later call in the turn", async () => {
    state = "hidden";
    const { store, post } = await setup();
    await setCalls(store, [call("a", "generated")]);
    await setCalls(store, [call("a", "generated"), call("b", "generated")]);
    await setCalls(store, [call("a", "done"), call("b", "generated")]);
    await setCalls(store, [call("a", "done"), call("b", "done")]);
    await setCalls(store, [
      call("a", "done"),
      call("b", "done"),
      call("c", "generated"),
    ]);
    expect(toasts(post)).toHaveLength(1);
  });

  it("is silent when the setting is off", async () => {
    state = "hidden";
    const { store, post } = await setup({ notifyOnApproval: false });
    await setCalls(store, [call("a", "generated")]);
    expect(toasts(post)).toHaveLength(0);
  });
});
