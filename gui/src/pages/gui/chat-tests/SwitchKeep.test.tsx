import { act, configure, screen, waitFor } from "@testing-library/react";
import type { ChatMessage, Session } from "core";
import type { SessionSwitch } from "core/util/sessionSwitch";
import { Route, Routes } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import Layout from "../../../components/Layout";
import { INTERRUPT_CONFIRM_ARM_MS } from "../../../components/InterruptConfirm";
import { MockIdeMessenger } from "../../../context/MockIdeMessenger";
import { reachPause } from "../../../redux/sessions/runControl";
import { selectRuntime, withSession } from "../../../redux/sessions/scope";
import { selectLiveStatus } from "../../../redux/sessions/sessionView";
import { stopSession } from "../../../redux/sessions/stopSession";
import { updateConfig } from "../../../redux/slices/configSlice";
import { setCodeToEdit } from "../../../redux/slices/editState";
import {
  enqueueMessage,
  newSession,
  setAllSessionMetadata,
  setInlineErrorMessage,
  setIsInEdit,
} from "../../../redux/slices/sessionSlice";
import { pinToShown } from "../../../redux/thunks/sendSessionInput";
import { askToStopResponse } from "../../../redux/thunks/interruptConfirm";
import { addAndSelectMockLlm } from "../../../util/test/config";
import { renderWithProviders } from "../../../util/test/render";
import { scriptTurns } from "../../../util/test/sessions";
import {
  getMainEditor,
  sendInputWithMockedResponse,
} from "../../../util/test/utils";
import { Chat } from "../Chat";
import { History } from "../../../components/History";

/*
 * Leaving a chat that works, through the paths a person uses, for each value of
 * `ui.sessionsOnSwitch` (plans/design/session-runtime.md, section 4). What the
 * default does on each path is in StopConfirm.test.tsx, InterruptConfirm.test.tsx
 * and TabBar.test.tsx, which this setting did not change.
 */

// The machine running these can be slow; waiting longer costs nothing when it is not
configure({ asyncUtilTimeout: 10000 });
vi.setConfig({ testTimeout: 30000 });

const saved = (id: string): Session => ({
  sessionId: id,
  title: id,
  workspaceDirectory: "",
  history: [
    {
      message: { id: "u", role: "user", content: "earlier" },
      contextItems: [],
    },
  ] as unknown as Session["history"],
});

async function setup(setting: SessionSwitch | undefined) {
  const ideMessenger = new MockIdeMessenger();
  ideMessenger.responses["context/getSymbolsForFiles"] = {};
  ideMessenger.responseHandlers["history/load"] = async ({ id }) => saved(id);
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
  await act(async () => {
    // Every store starts on one shared aborter, which an earlier test may have
    // fired: start from a session of its own
    store.dispatch(newSession());
    addAndSelectMockLlm(store, ideMessenger);
  });
  await act(async () => {
    const config = store.getState().config.config;
    store.dispatch(
      updateConfig({ ...config, ui: { sessionsOnSwitch: setting } }),
    );
  });
  const requests = vi.spyOn(ideMessenger, "request");
  const loads = () =>
    requests.mock.calls.filter(([type]) => type === "history/load");
  const runtime = (id: string) => selectRuntime(store.getState(), id);
  const lastText = (id: string) => runtime(id)?.history.at(-1)?.message.content;
  const message = async (...args: Parameters<typeof tell>) => {
    await act(async () => {
      tell(...args);
    });
  };
  const tell = ideMessenger.mockMessageToWebview.bind(ideMessenger);
  return {
    ...rendered,
    ideMessenger,
    requests,
    loads,
    runtime,
    lastText,
    ctrlL: () => message("focusContinueInputWithNewSession", undefined),
    newSessionCommand: () => message("newSession", undefined),
    open: (sessionId: string) =>
      message("focusContinueSessionId", { sessionId }),
  };
}

type Setup = Awaited<ReturnType<typeof setup>>;

/** The chat on screen works on "alpha"; its stream is held */
async function working(setting: SessionSwitch | undefined) {
  const s = await setup(setting);
  const [alpha, beta] = scriptTurns(s.ideMessenger, [
    { prompt: "alpha", reply: "reply-alpha" },
    { prompt: "beta", reply: "reply-beta" },
  ]);
  await sendInputWithMockedResponse(s.ideMessenger, "alpha", []);
  await waitFor(() => expect(alpha.started()).toBe(true));
  const A = s.store.getState().session.id;
  await waitFor(() => expect(s.lastText(A)).toBe("reply-alpha"));
  return { ...s, alpha, beta, A };
}

const question = () => screen.queryByTestId("interrupt-confirm");
const shown = (s: Setup) => s.store.getState().session;
const parked = (s: Setup) => Object.keys(s.store.getState().runtimes.parked);

async function waitArmed() {
  await act(
    () => new Promise((r) => setTimeout(r, INTERRUPT_CONFIRM_ARM_MS + 30)),
  );
}

async function click(testId: string) {
  await act(async () => {
    screen.getByTestId(testId).click();
  });
}

afterEach(async () => {
  // The input is focused 20 ms after a switch
  await act(() => new Promise((r) => setTimeout(r, 40)));
});

describe("keep", () => {
  it("leaves the reply running, and both chats finish with their own text", async () => {
    const s = await working("keep");
    await s.ctrlL();
    await waitFor(() => expect(shown(s).id).not.toBe(s.A));
    const B = shown(s).id;
    expect(question()).toBeNull();
    expect(shown(s).history).toHaveLength(0);
    expect(s.runtime(s.A)?.isStreaming).toBe(true);

    await sendInputWithMockedResponse(s.ideMessenger, "beta", []);
    await waitFor(() => expect(s.beta.started()).toBe(true));
    s.beta.release();
    s.alpha.release();
    await waitFor(() => {
      expect(s.runtime(s.A)?.isStreaming).toBe(false);
      expect(s.runtime(B)?.isStreaming).toBe(false);
    });
    expect(s.lastText(s.A)).toBe("reply-alpha");
    expect(s.lastText(B)).toBe("reply-beta");
    expect(s.alpha.aborted()).toBe(false);
    expect(JSON.stringify(s.runtime(s.A)?.history)).not.toContain("beta");
    expect(shown(s).id).toBe(B);
  });

  it("opening the parked chat brings it back as it is, never from disk", async () => {
    const s = await working("keep");
    await s.newSessionCommand();
    await waitFor(() => expect(parked(s)).toEqual([s.A]));
    s.requests.mockClear();
    await s.open(s.A);
    await waitFor(() => expect(shown(s).id).toBe(s.A));
    expect(shown(s).isStreaming).toBe(true);
    expect(s.loads()).toHaveLength(0);
    expect(parked(s)).toEqual([]);
    s.alpha.release();
    await waitFor(() => expect(shown(s).isStreaming).toBe(false));
    expect(s.lastText(s.A)).toBe("reply-alpha");
    expect(shown(s).history.at(-1)?.interrupted).toBeUndefined();
  });

  it("a saved chat is loaded, and the one left runs on", async () => {
    const s = await working("keep");
    await s.open("other");
    await waitFor(() => expect(shown(s).id).toBe("other"));
    expect(s.loads()).toHaveLength(1);
    expect(parked(s)).toEqual([s.A]);
    expect(s.runtime(s.A)?.isStreaming).toBe(true);
    s.alpha.release();
    await waitFor(() => expect(s.runtime(s.A)?.isStreaming).toBe(false));
  });

  it("a History row opens the parked chat without loading it", async () => {
    const s = await working("keep");
    await s.ctrlL();
    await waitFor(() => expect(parked(s)).toEqual([s.A]));
    await act(async () => {
      s.store.dispatch(
        setAllSessionMetadata([
          {
            sessionId: s.A,
            title: "The alpha chat",
            dateCreated: new Date().toString(),
            workspaceDirectory: "",
          },
        ]),
      );
      s.ideMessenger.mockMessageToWebview("navigateTo", { path: "/history" });
    });
    const row = await screen.findByText("The alpha chat");
    s.requests.mockClear();
    await act(async () => row.click());
    await waitFor(() => expect(shown(s).id).toBe(s.A));
    expect(s.loads()).toHaveLength(0);
    expect(shown(s).isStreaming).toBe(true);
    s.alpha.release();
    await waitFor(() => expect(shown(s).isStreaming).toBe(false));
  });

  it("a call that waits for approval still waits, and Allow acts in its own chat", async () => {
    const s = await setup("keep");
    const call: ChatMessage = {
      role: "assistant",
      content: "",
      toolCalls: [
        {
          id: "call-1",
          type: "function",
          function: { name: "run_terminal_command", arguments: "{}" },
        },
      ],
    };
    s.ideMessenger.responseHandlers["tools/call"] = async () => ({
      contextItems: [{ name: "out", description: "", content: "ran" }],
    });
    await sendInputWithMockedResponse(s.ideMessenger, "go", [call]);
    const status = (id: string) =>
      s
        .runtime(id)
        ?.history.flatMap((h) => h.toolCallStates ?? [])
        .at(-1)?.status;
    const A = shown(s).id;
    await waitFor(() => expect(status(A)).toBe("generated"));
    await waitFor(() => expect(shown(s).isStreaming).toBe(false));
    await s.ctrlL();
    await waitFor(() => expect(parked(s)).toEqual([A]));
    expect(status(A)).toBe("generated");
    s.ideMessenger.chatResponse = [{ role: "assistant", content: "done" }];
    await s.open(A);
    const allow = await screen.findByTestId(/^accept-tool-call-button-/);
    await act(async () => allow.click());
    await waitFor(() => expect(status(A)).toBe("done"));
  });

  it("a new chat keeps the mode, and an empty chat is left as it is", async () => {
    const s = await working("keep");
    const mode = shown(s).mode;
    await s.ctrlL();
    await waitFor(() => expect(shown(s).id).not.toBe(s.A));
    const B = shown(s).id;
    expect(shown(s).mode).toBe(mode);
    await s.ctrlL();
    expect(shown(s).id).toBe(B);
    expect(parked(s)).toEqual([s.A]);
    s.alpha.release();
    await waitFor(() => expect(s.runtime(s.A)?.isStreaming).toBe(false));
  });
});

describe("pause", () => {
  it("lets the reply finish and holds the queue until Resume in that chat", async () => {
    const s = await working("pause");
    const next = scriptTurns(s.ideMessenger, [
      { prompt: "gamma", reply: "reply-gamma" },
    ])[0];
    await act(async () => {
      s.store.dispatch(
        enqueueMessage({
          editorState: {
            type: "doc",
            content: [
              { type: "paragraph", content: [{ type: "text", text: "gamma" }] },
            ],
          },
          modifiers: { useCodebase: false, noContext: true },
        }),
      );
    });
    await s.ctrlL();
    await waitFor(() => expect(parked(s)).toEqual([s.A]));
    expect(s.runtime(s.A)?.isStreaming).toBe(true);
    expect(s.runtime(s.A)?.run?.pauseRequested).toBe(true);
    s.alpha.release();
    await waitFor(() =>
      expect(s.runtime(s.A)?.run?.pausedAt).toEqual(expect.any(Number)),
    );
    expect(s.alpha.aborted()).toBe(false);
    expect(s.lastText(s.A)).toBe("reply-alpha");
    expect(next.started()).toBe(false);

    await s.open(s.A);
    expect(await screen.findByTestId("paused-notice")).toHaveTextContent(
      "This chat is paused",
    );
    expect(next.started()).toBe(false);
    await click("paused-resume");
    await waitFor(() => expect(next.started()).toBe(true));
    expect(screen.queryByTestId("paused-notice")).toBeNull();
    next.release();
    await waitFor(() => expect(shown(s).isStreaming).toBe(false));
    expect(s.lastText(s.A)).toBe("reply-gamma");
  });

  it("does not pause a chat that does nothing", async () => {
    const s = await working("pause");
    s.alpha.release();
    await waitFor(() => expect(shown(s).isStreaming).toBe(false));
    await s.ctrlL();
    await waitFor(() => expect(parked(s)).toEqual([s.A]));
    expect(s.runtime(s.A)?.run?.pausedAt).toBeUndefined();
  });

  it("a paused chat is not one of the idle ones", async () => {
    const s = await setup("pause");
    await act(async () => {
      s.store.dispatch(newSession(saved("held")));
      s.store.dispatch(reachPause({ at: 1 }));
    });
    await s.ctrlL();
    await waitFor(() => expect(parked(s)).toEqual(["held"]));
    expect(s.runtime("held")?.run?.pausedAt).toBe(1);
  });
});

describe("stop, the default", () => {
  it("asks, stops and parks nothing, with the setting absent", async () => {
    const s = await working(undefined);
    await s.ctrlL();
    await waitFor(() => expect(question()).toBeInTheDocument());
    expect(question()).toHaveTextContent("Stop the agent and start a new chat");
    expect(screen.queryByTestId("interrupt-confirm-pause")).toBeNull();
    expect(shown(s).id).toBe(s.A);
    await click("interrupt-confirm-yes");
    await waitFor(() => expect(shown(s).id).not.toBe(s.A));
    expect(s.alpha.aborted()).toBe(true);
    expect(parked(s)).toEqual([]);
  });

  it("a chat parked before the setting changed is still shown as it is, and the one left is closed", async () => {
    const s = await working("keep");
    await s.open("other");
    await waitFor(() => expect(shown(s).id).toBe("other"));
    await act(async () => {
      const config = s.store.getState().config.config;
      s.store.dispatch(
        updateConfig({ ...config, ui: { sessionsOnSwitch: "stop" } }),
      );
    });
    s.requests.mockClear();
    await s.open(s.A);
    await waitFor(() => expect(shown(s).id).toBe(s.A));
    expect(shown(s).isStreaming).toBe(true);
    expect(s.loads()).toHaveLength(0);
    expect(parked(s)).toEqual([]);
    // The one left was saved, as a switch always does
    await waitFor(() =>
      expect(
        s.requests.mock.calls.some(
          ([type, data]) =>
            type === "history/save" && (data as Session).sessionId === "other",
        ),
      ).toBe(true),
    );
    s.alpha.release();
    await waitFor(() => expect(shown(s).isStreaming).toBe(false));
  });
});

describe("ask", () => {
  async function asked() {
    const s = await working("ask");
    await s.ctrlL();
    await waitFor(() => expect(question()).toBeInTheDocument());
    expect(shown(s).id).toBe(s.A);
    return s;
  }

  it("offers Keep running, Pause, Stop and Stay", async () => {
    const s = await asked();
    expect(
      [...question()!.querySelectorAll("button")].map((b) => b.textContent),
    ).toEqual(["Keep running", "Pause", "Stop", "Stay"]);
    await click("interrupt-confirm-keep");
    expect(question()).toBeNull();
    expect(shown(s).id).toBe(s.A);
    expect(shown(s).isStreaming).toBe(true);
    s.alpha.release();
    await waitFor(() => expect(shown(s).isStreaming).toBe(false));
  });

  it("Enter keeps it running, not at once; Esc stays", async () => {
    const s = await asked();
    await s.user.keyboard("{Enter}");
    expect(question()).toBeInTheDocument();
    await s.user.keyboard("{Escape}");
    expect(question()).toBeNull();
    expect(shown(s).id).toBe(s.A);

    await s.ctrlL();
    await waitFor(() => expect(question()).toBeInTheDocument());
    await waitArmed();
    await s.user.keyboard("{Enter}");
    await waitFor(() => expect(parked(s)).toEqual([s.A]));
    expect(s.runtime(s.A)?.isStreaming).toBe(true);
    expect(s.runtime(s.A)?.run?.pauseRequested).toBeUndefined();
    s.alpha.release();
    await waitFor(() => expect(s.runtime(s.A)?.isStreaming).toBe(false));
  });

  it("Pause parks it paused", async () => {
    const s = await asked();
    await click("interrupt-confirm-pause");
    await waitFor(() => expect(parked(s)).toEqual([s.A]));
    expect(s.runtime(s.A)?.run?.pauseRequested).toBe(true);
    s.alpha.release();
    await waitFor(() => expect(s.runtime(s.A)?.run?.pausedAt).toBeDefined());
  });

  it("Stop stops it and replaces it, as the default does", async () => {
    const s = await asked();
    await click("interrupt-confirm-stop");
    await waitFor(() => expect(shown(s).id).not.toBe(s.A));
    expect(s.alpha.aborted()).toBe(true);
    expect(parked(s)).toEqual([]);
  });

  // Tab from the question itself: Keep running, Pause, Stop, Stay
  it.each([
    ["pause", 2],
    ["stop", 3],
  ] as const)("Tab to %s and Enter does that", async (leave, tabs) => {
    const s = await asked();
    for (let i = 0; i < tabs; i++) await s.user.tab();
    expect(document.activeElement).toBe(
      screen.getByTestId(`interrupt-confirm-${leave}`),
    );
    // As for the first button, not at once
    await s.user.keyboard("{Enter}");
    expect(question()).toBeInTheDocument();
    await waitArmed();
    await s.user.keyboard("{Enter}");
    await waitFor(() => expect(shown(s).id).not.toBe(s.A));
    if (leave === "stop") {
      expect(s.alpha.aborted()).toBe(true);
      expect(parked(s)).toEqual([]);
      return;
    }
    expect(s.runtime(s.A)?.run?.pauseRequested).toBe(true);
    s.alpha.release();
    await waitFor(() => expect(s.runtime(s.A)?.run?.pausedAt).toBeDefined());
  });

  it("asks nothing when nothing runs", async () => {
    const s = await working("ask");
    s.alpha.release();
    await waitFor(() => expect(shown(s).isStreaming).toBe(false));
    await s.ctrlL();
    await waitFor(() => expect(parked(s)).toEqual([s.A]));
    expect(question()).toBeNull();
  });
});

describe("whatever the setting", () => {
  it("a chat in Edit mode is never parked", async () => {
    const s = await working("keep");
    await act(async () => {
      s.store.dispatch(
        setCodeToEdit({
          codeToEdit: { filepath: "file:///a.ts", contents: "a" },
        }),
      );
      s.store.dispatch(setIsInEdit(true));
    });
    await s.newSessionCommand();
    // Its work is stopped, after the question
    await waitFor(() => expect(question()).toBeInTheDocument());
    await click("interrupt-confirm-yes");
    await waitFor(() => expect(shown(s).id).not.toBe(s.A));
    expect(parked(s)).toEqual([]);
    expect(s.alpha.aborted()).toBe(true);
    await getMainEditor();
  });

  it("Open in new window stops a working chat, or does not open", async () => {
    const s = await working("keep");
    const respond = vi.spyOn(s.ideMessenger, "respond");
    const answer = () =>
      respond.mock.calls.filter(([type]) => type === "leaveForNewWindow");
    await act(async () => {
      s.ideMessenger.mockMessageToWebview("leaveForNewWindow", undefined);
    });
    await waitFor(() => expect(question()).toBeInTheDocument());
    await click("interrupt-confirm-keep");
    await waitFor(() => expect(answer().at(-1)?.[1]).toBe(false));
    expect(shown(s).id).toBe(s.A);

    await act(async () => {
      s.ideMessenger.mockMessageToWebview("leaveForNewWindow", undefined);
    });
    await waitFor(() => expect(question()).toBeInTheDocument());
    await click("interrupt-confirm-yes");
    await waitFor(() => expect(answer().at(-1)?.[1]).toBe(true));
    expect(parked(s)).toEqual([]);
    expect(s.alpha.aborted()).toBe(true);
  });

  it("with the default, Open in new window does not wait for the answer", async () => {
    const s = await working("stop");
    const respond = vi.spyOn(s.ideMessenger, "respond");
    await act(async () => {
      s.ideMessenger.mockMessageToWebview("leaveForNewWindow", undefined);
    });
    await waitFor(() =>
      expect(respond).toHaveBeenCalledWith(
        "leaveForNewWindow",
        true,
        expect.any(String),
      ),
    );
    expect(question()).toBeInTheDocument();
    await click("interrupt-confirm-keep");
    s.alpha.release();
    await waitFor(() => expect(shown(s).isStreaming).toBe(false));
  });
});

describe("what was started in a chat stays in it", () => {
  it("Retry on the notice of an empty reply", async () => {
    const s = await setup("keep");
    const [again, beta] = scriptTurns(s.ideMessenger, [
      { prompt: "earlier", reply: "answer" },
      { prompt: "beta", reply: "reply-beta" },
    ]);
    await act(async () => {
      s.store.dispatch(newSession(saved("A")));
      s.store.dispatch(
        setInlineErrorMessage({
          kind: "out-of-context",
          detail: "The model stopped without a reply.",
          retry: true,
        }),
      );
    });
    await act(async () => {
      screen.getByRole("button", { name: "Retry" }).click();
    });
    await waitFor(() => expect(s.lastText("A")).toBe("answer"));
    await s.ctrlL();
    await waitFor(() => expect(parked(s)).toEqual(["A"]));
    const B = shown(s).id;
    await sendInputWithMockedResponse(s.ideMessenger, "beta", []);
    await waitFor(() => expect(s.lastText(B)).toBe("reply-beta"));

    again.release();
    await waitFor(() => expect(s.runtime("A")?.isStreaming).toBe(false));
    expect(s.lastText("A")).toBe("answer");
    expect(s.runtime(B)?.isStreaming).toBe(true);
    beta.release();
    await waitFor(() => expect(s.runtime(B)?.isStreaming).toBe(false));
    expect(s.lastText(B)).toBe("reply-beta");
  });

  it("the Stop question closes when another chat is shown, and stops neither", async () => {
    const s = await working("keep");
    await s.ctrlL();
    await waitFor(() => expect(parked(s)).toEqual([s.A]));
    const B = shown(s).id;
    await sendInputWithMockedResponse(s.ideMessenger, "beta", []);
    await waitFor(() => expect(s.lastText(B)).toBe("reply-beta"));
    await act(async () => {
      void s.store.dispatch(pinToShown(askToStopResponse()));
    });
    await waitFor(() => expect(question()).toBeInTheDocument());

    await s.open(s.A);
    await waitFor(() => expect(shown(s).id).toBe(s.A));
    await waitFor(() => expect(question()).toBeNull());
    expect(s.runtime(s.A)?.isStreaming).toBe(true);
    expect(s.runtime(B)?.isStreaming).toBe(true);
    s.alpha.release();
    s.beta.release();
    await waitFor(() => {
      expect(s.runtime(s.A)?.isStreaming).toBe(false);
      expect(s.runtime(B)?.isStreaming).toBe(false);
    });
  });
});

describe("Open in new window with chats in the background", () => {
  const answers = (s: Setup) => {
    const respond = vi.spyOn(s.ideMessenger, "respond");
    return () =>
      respond.mock.calls
        .filter(([type]) => type === "leaveForNewWindow")
        .map(([, answer]) => answer);
  };
  const leave = (s: Setup) =>
    act(async () => {
      s.ideMessenger.mockMessageToWebview("leaveForNewWindow", undefined);
    });

  it("asks once, naming how many stop; staying leaves them running", async () => {
    const s = await working("keep");
    await s.ctrlL();
    await waitFor(() => expect(parked(s)).toEqual([s.A]));
    const B = shown(s).id;
    await sendInputWithMockedResponse(s.ideMessenger, "beta", []);
    await waitFor(() => expect(s.lastText(B)).toBe("reply-beta"));
    const answered = answers(s);

    await leave(s);
    await waitFor(() => expect(question()).toBeInTheDocument());
    expect(question()).toHaveTextContent("1 other chat");
    await click("interrupt-confirm-keep");
    await waitFor(() => expect(answered()).toEqual([false]));
    expect(s.runtime(s.A)?.isStreaming).toBe(true);
    expect(s.runtime(B)?.isStreaming).toBe(true);

    s.requests.mockClear();
    await leave(s);
    await waitFor(() => expect(question()).toBeInTheDocument());
    await click("interrupt-confirm-yes");
    await waitFor(() => expect(answered()).toEqual([false, true]));
    expect(question()).toBeNull();
    expect(s.alpha.aborted()).toBe(true);
    expect(s.beta.aborted()).toBe(true);
    // The new window reads them from disk, so none stays alive here
    expect(parked(s)).toEqual([]);
    const lastSave = (id: string) =>
      s.requests.mock.calls
        .filter(
          ([type, data]) =>
            type === "history/save" && (data as Session).sessionId === id,
        )
        .at(-1)?.[1] as Session | undefined;
    for (const id of [s.A, B]) {
      expect(lastSave(id)?.history.at(-1)?.interrupted).toBe("stopped");
    }
  });

  it("asks nothing for idle ones, and closes them", async () => {
    const s = await working("keep");
    s.alpha.release();
    await waitFor(() => expect(shown(s).isStreaming).toBe(false));
    await s.ctrlL();
    await waitFor(() => expect(parked(s)).toEqual([s.A]));
    const answered = answers(s);
    await leave(s);
    await waitFor(() => expect(answered()).toEqual([true]));
    expect(question()).toBeNull();
    expect(parked(s)).toEqual([]);
  });
});

describe("pause while an overloaded request waits to be sent again", () => {
  async function waitingToRetry() {
    const s = await setup("pause");
    let sent = 0;
    let fail = true;
    const stream = s.ideMessenger.llmStreamChat.bind(s.ideMessenger);
    vi.spyOn(s.ideMessenger, "llmStreamChat").mockImplementation((...args) => {
      sent++;
      if (fail) throw new Error("529 overloaded_error");
      return stream(...args);
    });
    s.ideMessenger.chatResponse = [{ role: "assistant", content: "answer" }];
    await sendInputWithMockedResponse(s.ideMessenger, "alpha", [
      { role: "assistant", content: "answer" },
    ]);
    const A = shown(s).id;
    await waitFor(() => expect(shown(s).retryNotice?.local).toBe(true));
    expect(sent).toBe(1);
    fail = false;
    await s.ctrlL();
    await waitFor(() => expect(parked(s)).toEqual([A]));
    const status = () => selectLiveStatus(s.store.getState(), A);
    const people = () =>
      s.runtime(A)?.history.filter((h) => h.message.role === "user");
    expect(status()).toBe("pausing");
    // The wait before the first retry is 2 s
    await act(() => new Promise((r) => setTimeout(r, 2500)));
    return { ...s, A, sent: () => sent, status, people };
  }

  it("holds the request, keeps the message, and Resume sends it once", async () => {
    const s = await waitingToRetry();
    expect(s.sent()).toBe(1);
    expect(s.status()).toBe("paused");
    expect(s.people()).toHaveLength(1);

    await s.open(s.A);
    expect(await screen.findByTestId("paused-notice")).toHaveTextContent(
      "This chat is paused",
    );
    expect(screen.queryByText("Retry now")).toBeNull();
    await click("paused-resume");
    await waitFor(() => expect(s.lastText(s.A)).toBe("answer"));
    await waitFor(() => expect(shown(s).isStreaming).toBe(false));
    expect(s.sent()).toBe(2);
    expect(s.people()).toHaveLength(1);
    expect(s.status()).toBe("done");
  });

  it("Stop ends it, and nothing is sent", async () => {
    const s = await waitingToRetry();
    await act(async () => {
      await s.store.dispatch(withSession(s.A, stopSession()));
    });
    // As Stop before anything was answered: the message is back in the input
    expect(s.runtime(s.A)?.mainEditorContentTrigger).toBeDefined();
    expect(s.runtime(s.A)?.run?.pausedAt).toBeUndefined();
    expect(s.runtime(s.A)?.retryNotice).toBeUndefined();
    await act(() => new Promise((r) => setTimeout(r, 100)));
    expect(s.sent()).toBe(1);
  });
});
