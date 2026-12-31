import {
  act,
  configure,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { LoopState, Session } from "core";
import { copyOf } from "core/util";
import { NEW_SESSION_TITLE } from "core/util/constants";
import { Route, Routes } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { History } from "../../../components/History";
import Layout from "../../../components/Layout";
import { MockIdeMessenger } from "../../../context/MockIdeMessenger";
import { pinChatModel } from "../../../redux/sessions/modelPin";
import { pauseSession } from "../../../redux/sessions/runControl";
import {
  closeRuntime,
  switchSession,
} from "../../../redux/sessions/runtimesSlice";
import { selectRuntime, withSession } from "../../../redux/sessions/scope";
import { slotWaitOver, waitForSlot } from "../../../redux/sessions/slots";
import { setConfigResult } from "../../../redux/slices/configSlice";
import {
  enqueueMessage,
  newSession,
  setActive,
  setAllSessionMetadata,
  setCompactionHold,
  setInactive,
  setLoop,
  setToolCallTimer,
  updateHistoryItemAtIndex,
  updateSessionMetadata,
} from "../../../redux/slices/sessionSlice";
import {
  setDialogMessage,
  setPolicyExtras,
  setShowDialog,
} from "../../../redux/slices/uiSlice";
import { renderWithProviders } from "../../../util/test/render";
import { scriptTurns } from "../../../util/test/sessions";
import { Chat } from "../Chat";
import StreamErrorDialog from "../StreamError";

/*
 * Seeing and controlling a session that is not on screen, through the page a
 * person uses: tabs, History rows, the notice above the input and the dialog of
 * a failed request.
 */

configure({ asyncUtilTimeout: 10_000 });
vi.setConfig({ testTimeout: 30_000 });

const session = (id: string, title: string): Session =>
  ({
    sessionId: id,
    title,
    workspaceDirectory: "",
    history: [
      { message: { id: "u", role: "user", content: "go" }, contextItems: [] },
      {
        message: { id: "a", role: "assistant", content: `from ${title}` },
        contextItems: [],
      },
    ],
  }) as unknown as Session;

const model = (title: string) => ({
  model: "mock",
  provider: "mock",
  title,
  underlyingProviderName: "mock",
});

const call = (id: string, status: string) => ({
  toolCallId: id,
  toolCall: {
    id,
    type: "function",
    function: { name: "run_terminal_command", arguments: "{}" },
  },
  parsedArgs: { command: "echo hi" },
  status,
});

/** "Alpha" off screen, "Beta" on screen */
async function setup() {
  const ideMessenger = new MockIdeMessenger();
  ideMessenger.responses["context/getSymbolsForFiles"] = {};
  ideMessenger.responseHandlers["audit/timer"] = async () => undefined;
  ideMessenger.responseHandlers["llm/compileChat"] = async (data) => ({
    compiledChatMessages: data.messages,
    didPrune: false,
    contextPercentage: 0.1,
  });
  const rendered = await renderWithProviders(
    <Routes>
      <Route element={<Layout />}>
        <Route path="/" element={<Chat />} />
        <Route path="/history" element={<History />} />
      </Route>
    </Routes>,
    { mockIdeMessenger: ideMessenger },
  );
  const { store } = rendered;
  const dispatch = (action: any) =>
    act(async () => {
      await store.dispatch(action);
    });
  const config = copyOf(store.getState().config.config);
  config.modelsByRole.chat = [model("Model X"), model("Model Y")];
  config.selectedModelByRole.chat = model("Model X");
  config.ui = { ...config.ui, sessionsOnSwitch: "keep" };
  await dispatch(
    setConfigResult({ config, configLoadInterrupted: false, errors: [] }),
  );
  await dispatch(newSession(session("alpha", "Alpha")));
  await dispatch(switchSession({ load: session("beta", "Beta") }));
  const inAlpha = (action: any) =>
    dispatch(withSession("alpha", (d) => d(action)));
  const alpha = () => selectRuntime(store.getState(), "alpha")!;
  const setCalls = (calls: object[]) =>
    inAlpha(
      updateHistoryItemAtIndex({
        index: 1,
        updates: { toolCallStates: calls },
      } as any),
    );
  const goTo = (path: string) =>
    act(async () => {
      ideMessenger.mockMessageToWebview("navigateTo", { path });
    });
  const shownId = () => store.getState().session.id;
  return {
    ...rendered,
    ideMessenger,
    dispatch,
    inAlpha,
    alpha,
    setCalls,
    goTo,
    shownId,
  };
}

const tabOf = (title: string) => screen.getByText(title).parentElement!;
const statusIn = (el: HTMLElement) =>
  within(el).queryByTestId("session-status")?.getAttribute("aria-label") ??
  within(el).queryByTestId("session-status")?.textContent;

async function menuOf(button: HTMLElement) {
  await act(async () => button.focus());
  fireEvent.click(button);
  return screen.findByRole("menu");
}
const items = (menu: HTMLElement) =>
  within(menu)
    .getAllByRole("menuitem")
    .map((i) => i.textContent);

const queued = (text: string) =>
  enqueueMessage({
    editorState: {
      type: "doc",
      content: [{ type: "paragraph", content: [{ type: "text", text }] }],
    },
    modifiers: { useCodebase: false, noContext: true },
  });

/** The ids core was asked to archive */
function noteArchived(ideMessenger: MockIdeMessenger): string[] {
  const ids: string[] = [];
  const answer = ideMessenger.responseHandlers["history/archive"]!;
  ideMessenger.responseHandlers["history/archive"] = async (data) => {
    ids.push(data.id);
    return answer(data);
  };
  return ids;
}

afterEach(async () => {
  await act(() => new Promise((r) => setTimeout(r, 120)));
});

describe("tabs", () => {
  it("show by themselves while two sessions are live, each with its status", async () => {
    const s = await setup();
    expect(s.store.getState().config.config.ui?.showSessionTabs).toBeFalsy();
    await waitFor(() => expect(statusIn(tabOf("Alpha"))).toBe("Done"));
    await s.inAlpha(setActive());
    expect(statusIn(tabOf("Alpha"))).toBe("Working");
    expect(
      screen.getByRole("button", { name: "Alpha, Working" }),
    ).toHaveAttribute("tabindex", "0");
    await s.inAlpha(setInactive());
    await s.setCalls([call("c", "generated")]);
    expect(statusIn(tabOf("Alpha"))).toBe("Needs you");
    expect(statusIn(tabOf("Beta"))).toBe("Done");
  });

  it("say how many chats are before one that waits for its next request", async () => {
    const s = await setup();
    await s.dispatch(switchSession({ load: session("gamma", "Gamma") }));
    await s.inAlpha(setActive());
    await s.inAlpha(waitForSlot({ since: 1 }));
    await s.dispatch(
      withSession("beta", (d) => d(waitForSlot({ since: 2 })) as never),
    );
    expect(statusIn(tabOf("Alpha"))).toBe("Queued, next");
    expect(statusIn(tabOf("Beta"))).toBe("Queued, 1 ahead");
    const menu = await menuOf(
      screen.getByRole("button", { name: "Actions for Beta" }),
    );
    expect(items(menu).slice(0, 3)).toEqual(["Open", "Pause", "Stop"]);

    await s.inAlpha(slotWaitOver());
    expect(statusIn(tabOf("Alpha"))).toBe("Working");
    expect(statusIn(tabOf("Beta"))).toBe("Queued, next");
  });

  it("do not show for one session", async () => {
    const s = await setup();
    await waitFor(() => tabOf("Alpha"));
    // Closing the idle chat's tab closes it, and the tabs go
    fireEvent.click(screen.getByLabelText("Close Alpha"));
    await waitFor(() => expect(s.alpha()).toBeUndefined());
    expect(screen.queryByTestId("tab-new-session")).toBeNull();
  });

  it("the keyboard opens a tab's chat", async () => {
    const s = await setup();
    const tab = await screen.findByRole("button", { name: "Alpha, Done" });
    await act(async () => tab.focus());
    await s.user.keyboard("{Enter}");
    await waitFor(() => expect(s.shownId()).toBe("alpha"));
    expect(selectRuntime(s.store.getState(), "beta")).toBeDefined();
    expect(s.store.getState().runtimes.parked["beta"]).toBeDefined();
  });

  it("the menu pauses, resumes and stops the tab's own chat", async () => {
    const s = await setup();
    await s.inAlpha(setActive());
    const button = await screen.findByRole("button", {
      name: "Actions for Alpha",
    });
    let menu = await menuOf(button);
    expect(items(menu).slice(0, 3)).toEqual(["Open", "Pause", "Stop"]);
    fireEvent.click(screen.getByTestId("session-pause"));
    await waitFor(() => expect(statusIn(tabOf("Alpha"))).toBe("Pausing"));
    expect(s.store.getState().session.run?.pauseRequested).toBeUndefined();

    menu = await menuOf(button);
    expect(items(menu).slice(0, 3)).toEqual(["Open", "Resume", "Stop"]);
    fireEvent.click(screen.getByTestId("session-resume"));
    await waitFor(() => expect(statusIn(tabOf("Alpha"))).toBe("Working"));

    await menuOf(button);
    const { signal } = s.alpha().streamAborter;
    fireEvent.click(screen.getByTestId("session-stop"));
    await waitFor(() => expect(statusIn(tabOf("Alpha"))).toBe("Stopped"));
    expect(signal.aborted).toBe(true);
    expect(s.shownId()).toBe("beta");
    expect(statusIn(tabOf("Beta"))).toBe("Done");
  });

  it("a closed tab of a working chat does not come back, and the chat goes on", async () => {
    const s = await setup();
    await s.inAlpha(setActive());
    await screen.findByRole("button", { name: "Alpha, Working" });
    fireEvent.click(screen.getByLabelText("Close Alpha"));
    await waitFor(() => expect(screen.queryByText("Alpha")).toBeNull());
    expect(s.alpha().isStreaming).toBe(true);
    await s.goTo("/history");
    await s.goTo("/");
    expect(screen.queryByText("Alpha")).toBeNull();
  });

  it("Archive on a chat that works asks, then stops it", async () => {
    const s = await setup();
    const archived = noteArchived(s.ideMessenger);
    await s.inAlpha(setActive());
    fireEvent.click(await screen.findByLabelText("Archive Alpha"));
    fireEvent.click(await screen.findByText("Cancel"));
    expect(archived).toEqual([]);
    expect(s.alpha().isStreaming).toBe(true);
    expect(tabOf("Alpha")).toBeInTheDocument();

    fireEvent.click(screen.getByLabelText("Archive Alpha"));
    fireEvent.click(await screen.findByText("Stop and archive"));
    await waitFor(() => expect(archived).toEqual(["alpha"]));
    await waitFor(() => expect(screen.queryByText("Alpha")).toBeNull());
    expect(s.alpha()?.isStreaming ?? false).toBe(false);
  });

  it("Archive on the open chat stops it whatever the setting is, after the question", async () => {
    const s = await setup();
    const archived = noteArchived(s.ideMessenger);
    await s.dispatch(setActive());
    fireEvent.click(await screen.findByLabelText("Archive Beta"));
    expect(
      await screen.findByTestId("interrupt-confirm-yes"),
    ).toHaveTextContent("Stop and switch");
    expect(archived).toEqual([]);
    fireEvent.click(screen.getByTestId("interrupt-confirm-yes"));
    await waitFor(() => expect(archived).toEqual(["beta"]));
    await waitFor(() => expect(s.shownId()).toBe("alpha"));
    expect(s.store.getState().runtimes.parked["beta"]).toBeUndefined();
  });
});

describe("History rows", () => {
  const list = (s: Awaited<ReturnType<typeof setup>>) =>
    s.dispatch(
      setAllSessionMetadata([
        {
          sessionId: "alpha",
          title: "Alpha",
          dateCreated: new Date().toString(),
          workspaceDirectory: "",
          status: "done",
        },
        {
          sessionId: "old",
          title: "Old",
          dateCreated: new Date().toString(),
          workspaceDirectory: "",
          status: "working",
        },
      ]),
    );

  it("show the live status over the saved one, and control the live session", async () => {
    const s = await setup();
    await s.inAlpha(setActive());
    await s.goTo("/history");
    await list(s);
    const row = await screen.findByRole("row", { name: "Alpha, Working" });
    expect(row).toHaveTextContent("Working");
    // Saved as working, and not alive here: nobody can vouch for it
    const old = screen.getByRole("row", { name: "Old, Was working" });
    expect(within(old).queryByTestId("session-controls")).toBeNull();

    const menu = await menuOf(
      within(row).getByRole("button", { name: "Control Alpha" }),
    );
    expect(items(menu)).toEqual(["Open", "Pause", "Stop"]);
    fireEvent.click(screen.getByTestId("session-pause"));
    await waitFor(() => expect(row).toHaveTextContent("Pausing"));
    // The menu's click did not open the row
    expect(s.shownId()).toBe("beta");

    await menuOf(within(row).getByRole("button", { name: "Control Alpha" }));
    fireEvent.click(screen.getByTestId("session-open"));
    await waitFor(() => expect(s.shownId()).toBe("alpha"));
    expect(await screen.findByTestId("paused-notice")).toBeInTheDocument();
  });

  it("Archive on a chat that works off screen asks, then stops it", async () => {
    const s = await setup();
    const archived = noteArchived(s.ideMessenger);
    await s.inAlpha(setActive());
    await s.goTo("/history");
    await list(s);
    await screen.findByRole("row", { name: "Alpha, Working" });
    const archive = (title: RegExp) =>
      fireEvent.click(
        within(screen.getByRole("row", { name: title })).getByTestId(
          /^history-row-archive-/,
        ),
      );
    // One that is not open here is archived at once
    archive(/^Old/);
    await waitFor(() => expect(archived).toEqual(["old"]));
    archive(/^Alpha/);
    const confirm = await screen.findByText("Stop and archive");
    expect(archived).toEqual(["old"]);
    fireEvent.click(confirm);
    await waitFor(() => expect(archived).toEqual(["old", "alpha"]));
    expect(s.alpha().isStreaming).toBe(false);
  });
});

describe("chats that have no title yet", () => {
  it("are told apart by their first messages in tabs, History and the notice", async () => {
    const s = await setup();
    const untitled = (id: string, content: string) => {
      const saved = session(id, NEW_SESSION_TITLE);
      saved.history[0].message.content = content;
      return saved;
    };
    await s.dispatch(
      switchSession({ load: untitled("one", "Fix the login page") }),
    );
    await s.dispatch(
      switchSession({ load: untitled("two", "Write the release notes") }),
    );
    // A new chat on screen: nothing to call it by
    await s.dispatch(switchSession({}));
    const inOne = (action: any) =>
      s.dispatch(withSession("one", (d) => d(action)));
    await inOne(
      updateHistoryItemAtIndex({
        index: 1,
        updates: { toolCallStates: [call("c", "generated")] },
      } as any),
    );
    expect(tabOf("Fix the login page")).toBeInTheDocument();
    expect(tabOf("Write the release notes")).toBeInTheDocument();
    expect(screen.getAllByText(NEW_SESSION_TITLE)).toHaveLength(1);
    expect(
      await screen.findByTestId("hidden-session-waiting"),
    ).toHaveTextContent("“Fix the login page” is waiting for your approval.");

    await s.goTo("/history");
    await s.dispatch(
      setAllSessionMetadata(
        ["one", "two"].map((sessionId) => ({
          sessionId,
          title: NEW_SESSION_TITLE,
          dateCreated: new Date().toString(),
          workspaceDirectory: "",
        })),
      ),
    );
    await screen.findByRole("row", { name: /^Fix the login page/ });
    await screen.findByRole("row", { name: /^Write the release notes/ });
    expect(selectRuntime(s.store.getState(), "one")!.title).toBe(
      NEW_SESSION_TITLE,
    );

    // The generated title takes its place
    await s.dispatch(
      updateSessionMetadata({ sessionId: "one", title: "Login repair" }),
    );
    await screen.findByRole("row", { name: /^Login repair/ });
    await s.goTo("/");
    expect(await screen.findByText("Login repair")).toBeInTheDocument();
    expect(screen.queryByText("Fix the login page")).toBeNull();
  });
});

describe("a session that waits off screen", () => {
  it("is named above the input, and Open shows it with the call in view", async () => {
    const s = await setup();
    await s.setCalls([call("c", "generated")]);
    const notice = await screen.findByTestId("hidden-session-waiting");
    expect(notice).toHaveTextContent("“Alpha” is waiting for your approval.");
    expect(notice).not.toHaveTextContent("echo");
    expect(screen.queryByTestId("accept-tool-call-button-c")).toBeNull();
    fireEvent.click(screen.getByTestId("hidden-session-open"));
    await waitFor(() => expect(s.shownId()).toBe("alpha"));
    const accept = await screen.findByTestId("accept-tool-call-button-c");
    await waitFor(() => expect(document.activeElement).toBe(accept));
    expect(screen.queryByTestId("hidden-session-waiting")).toBeNull();
  });

  it("Enter held on Open, or pressed again at once, does not accept the call", async () => {
    const s = await setup();
    await s.setCalls([call("c", "generated")]);
    const open = await screen.findByTestId("hidden-session-open");
    // The input is focused 20 ms after a switch
    await act(() => new Promise((r) => setTimeout(r, 40)));
    await act(async () => open.focus());
    await s.user.keyboard("{Enter>}");
    const accept = await screen.findByTestId("accept-tool-call-button-c");
    await waitFor(() => expect(document.activeElement).toBe(accept));
    const status = () => s.alpha().history[1].toolCallStates![0].status;
    // The key repeats, or is pressed a second time
    await s.user.keyboard("{Enter}");
    await s.user.keyboard(" ");
    expect(status()).toBe("generated");
    await act(() => new Promise((r) => setTimeout(r, 330)));
    // Still down after the short wait: a repeat is not an answer
    expect(fireEvent.keyDown(accept, { key: "Enter", repeat: true })).toBe(
      false,
    );
    expect(status()).toBe("generated");
    // A press of its own is
    await s.user.keyboard("{Enter}");
    await waitFor(() => expect(status()).not.toBe("generated"));
  });

  it("no longer needs you once it is stopped with a loop's question open", async () => {
    const s = await setup();
    await s.inAlpha(
      setLoop({
        status: "waiting",
        items: [],
        questions: [{ id: "q", question: "Which?", kind: "blocking" }],
      } as unknown as LoopState),
    );
    await screen.findByTestId("hidden-session-waiting");
    expect(statusIn(tabOf("Alpha"))).toBe("Needs you");
    await menuOf(screen.getByRole("button", { name: "Actions for Alpha" }));
    fireEvent.click(screen.getByTestId("session-stop"));
    await waitFor(() => expect(s.alpha().loop?.status).toBe("stopped"));
    expect(statusIn(tabOf("Alpha"))).toBe("Done");
    expect(screen.queryByTestId("hidden-session-waiting")).toBeNull();
    // Kept for when the loop is resumed
    expect(s.alpha().loop?.questions).toHaveLength(1);
    const menu = await menuOf(
      screen.getByRole("button", { name: "Actions for Alpha" }),
    );
    expect(items(menu)).not.toContain("Stop");
    expect(items(menu)).not.toContain("Pause");
  });

  it("is named on other pages, and stays dismissed until something new waits", async () => {
    const s = await setup();
    await s.goTo("/history");
    await s.setCalls([call("d1", "generated")]);
    await screen.findByTestId("hidden-session-waiting");
    fireEvent.click(screen.getByTestId("hidden-session-waiting-dismiss"));
    expect(screen.queryByTestId("hidden-session-waiting")).toBeNull();
    await s.goTo("/");
    expect(screen.queryByTestId("hidden-session-waiting")).toBeNull();
    await s.setCalls([call("d1", "done"), call("d2", "generated")]);
    await screen.findByTestId("hidden-session-waiting");
  });

  it("a second held message is named after the first one was dismissed", async () => {
    const s = await setup();
    const hold = (id: string) =>
      s.inAlpha(
        setCompactionHold({
          id,
          planId: "same-plan",
          rereadTokens: 1,
          editorState: { type: "doc", content: [] },
          modifiers: { useCodebase: false, noContext: true },
        }),
      );
    await hold("first");
    expect(
      await screen.findByTestId("hidden-session-waiting"),
    ).toHaveTextContent("holds a message");
    fireEvent.click(screen.getByTestId("hidden-session-waiting-dismiss"));
    expect(screen.queryByTestId("hidden-session-waiting")).toBeNull();
    await s.inAlpha(setCompactionHold(undefined));
    await hold("second");
    await screen.findByTestId("hidden-session-waiting");
  });

  it("the editor's Show opens it", async () => {
    const s = await setup();
    await s.setCalls([call("e", "generated")]);
    await s.goTo("/history");
    await act(async () => {
      s.ideMessenger.mockMessageToWebview("focusWaitingPrompt", {
        sessionId: "alpha",
        kind: "approval",
      });
    });
    await waitFor(() => expect(s.shownId()).toBe("alpha"));
    const accept = await screen.findByTestId("accept-tool-call-button-e");
    await waitFor(() => expect(document.activeElement).toBe(accept));
  });

  it("keeps the keyboard on the approval when the input asks for it late", async () => {
    const s = await setup();
    await s.setCalls([call("e", "generated")]);
    await s.goTo("/history");
    // The editor takes the keyboard in the next frame, which is late on a slow computer
    const frame = vi
      .spyOn(window, "requestAnimationFrame")
      .mockImplementation(
        (run) => setTimeout(() => run(0), 250) as unknown as number,
      );
    try {
      await act(async () => {
        s.ideMessenger.mockMessageToWebview("focusWaitingPrompt", {
          sessionId: "alpha",
          kind: "approval",
        });
      });
      const accept = await screen.findByTestId("accept-tool-call-button-e");
      await act(async () => {
        await new Promise((r) => setTimeout(r, 700));
      });
      expect(document.activeElement).toBe(accept);
    } finally {
      frame.mockRestore();
    }
  });
});

describe("on another page than the chat", () => {
  it("a parked session's queue is sent; the shown one's waits for the chat", async () => {
    const s = await setup();
    const [one, two] = scriptTurns(s.ideMessenger, [
      { prompt: "for alpha", reply: "reply-one" },
      { prompt: "for beta", reply: "reply-two" },
    ]);
    await s.goTo("/history");
    const { requestQueuedMessagesSend } =
      await import("../../../redux/slices/sessionSlice");
    await s.dispatch(queued("for beta"));
    await s.dispatch(requestQueuedMessagesSend());
    await s.inAlpha(queued("for alpha"));
    await s.inAlpha(requestQueuedMessagesSend());
    await waitFor(() => expect(one.started()).toBe(true));
    await act(async () => one.release());
    await waitFor(() =>
      expect(s.alpha().history.at(-1)?.message.content).toBe("reply-one"),
    );
    // As before there could be more than one session
    expect(two.started()).toBe(false);
    await s.goTo("/");
    await waitFor(() => expect(two.started()).toBe(true));
    await act(async () => two.release());
    await waitFor(() =>
      expect(s.store.getState().session.isStreaming).toBe(false),
    );
  });

  it("a parked session's decision timer ends there, and not while it is paused", async () => {
    const s = await setup();
    await s.goTo("/history");
    await s.dispatch(setPolicyExtras({ timer: { cautious: 30 } }));
    await s.setCalls([call("t", "generated")]);
    const status = () => s.alpha().history[1].toolCallStates![0].status;
    await s.inAlpha(pauseSession());
    await s.inAlpha(
      setToolCallTimer({
        toolCallId: "t",
        timer: { startedAt: Date.now(), seconds: 0.3, proposed: "refuse" },
      }),
    );
    await act(() => new Promise((r) => setTimeout(r, 700)));
    expect(status()).toBe("generated");
    // Resume gives it back the time it had left, and then it ends
    const { clearPause } = await import("../../../redux/sessions/runControl");
    await s.inAlpha(clearPause());
    expect(status()).toBe("generated");
    await waitFor(() => expect(status()).toBe("errored"));
  });
});

describe("the dialog of a request that failed off screen", () => {
  async function failed(message: string) {
    const s = await setup();
    await s.inAlpha(pinChatModel({ title: "Model Y" }));
    await s.dispatch(
      setDialogMessage(
        <StreamErrorDialog error={new Error(message)} sessionId="alpha" />,
      ),
    );
    await s.dispatch(setShowDialog(true));
    return s;
  }

  it("names that chat and its model, and Change model is for that chat", async () => {
    const s = await failed(
      "The connection closed before the response arrived (tried 1 times). (Request timed out.)",
    );
    expect(await screen.findByTestId("stream-error-session")).toHaveTextContent(
      "“Alpha”",
    );
    expect(screen.getByTestId("transient-failure")).not.toHaveTextContent(
      "Model X",
    );
    let shownWhenOpened: string | undefined;
    const opened = () => (shownWhenOpened = s.shownId());
    window.addEventListener("continuous:openModelSelect", opened);
    fireEvent.click(screen.getByText("Change model"));
    await waitFor(() => expect(shownWhenOpened).toBe("alpha"));
    window.removeEventListener("continuous:openModelSelect", opened);
    expect(s.store.getState().runtimes.parked["beta"]).toBeDefined();
  });

  it("New session replaces the chat that failed, not the one on screen", async () => {
    const s = await failed(
      "ValidationException: The model returned the following errors: prompt is too long: 250000 tokens > 200000 maximum",
    );
    const overflow = await screen.findByTestId("context-overflow");
    expect(overflow).toHaveTextContent("too long for Model Y");
    fireEvent.click(within(overflow).getByText("New session"));
    await waitFor(() => {
      expect(["alpha", "beta"]).not.toContain(s.shownId());
    });
    expect(s.store.getState().session.history).toHaveLength(0);
    // It goes on with the model of the chat it takes the place of
    expect(s.store.getState().session.modelTitle).toBe("Model Y");
    expect(s.store.getState().runtimes.parked["beta"]).toBeDefined();
  });

  describe("when that chat was closed since, as the default does", () => {
    async function closed(message: string) {
      const s = await failed(message);
      const config = copyOf(s.store.getState().config.config);
      config.ui = { ...config.ui, sessionsOnSwitch: undefined };
      await s.dispatch(
        setConfigResult({ config, configLoadInterrupted: false, errors: [] }),
      );
      await s.dispatch(closeRuntime("alpha", "test"));
      // Still on disk, where opening it would find it
      s.ideMessenger.responses["history/load"] = session("alpha", "Alpha");
      return s;
    }

    it("Change model is for the chat on screen", async () => {
      const s = await closed(
        "The connection closed before the response arrived (tried 1 times). (Request timed out.)",
      );
      const opened = vi.fn();
      window.addEventListener("continuous:openModelSelect", opened);
      fireEvent.click(await screen.findByText("Change model"));
      await waitFor(() => expect(opened).toHaveBeenCalled());
      window.removeEventListener("continuous:openModelSelect", opened);
      expect(s.shownId()).toBe("beta");
    });

    it("New session replaces the chat on screen", async () => {
      const s = await closed(
        "ValidationException: The model returned the following errors: prompt is too long: 250000 tokens > 200000 maximum",
      );
      const shown: string[] = [];
      const stop = s.store.subscribe(() => shown.push(s.shownId()));
      const overflow = await screen.findByTestId("context-overflow");
      fireEvent.click(within(overflow).getByText("New session"));
      await waitFor(() => expect(s.shownId()).not.toBe("beta"));
      stop();
      expect(shown).not.toContain("alpha");
      expect(s.store.getState().session.history).toHaveLength(0);
    });
  });
});
