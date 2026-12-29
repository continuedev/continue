import type { JSONContent } from "@tiptap/core";
import type { InputModifiers } from "core";
import { copyOf } from "core/util";
import { act, render, waitFor as waitForWithin } from "@testing-library/react";
import { Provider } from "react-redux";
import { IdeMessengerProvider } from "../../../context/IdeMessenger";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  MockIdeMessenger,
  lastUserMessageIncludes,
} from "../../../context/MockIdeMessenger";
import { RuntimeDrivers } from "../../../hooks/useRuntimeDrivers";
import { QUEUE_SAVE_DELAY_MS } from "../../../hooks/useRuntimeRouting";
import { pinChatModel } from "../../../redux/sessions/modelPin";
import { selectRuntime, withSession } from "../../../redux/sessions/scope";
import {
  pauseSession,
  resumeSession,
} from "../../../redux/sessions/runControl";
import { switchSession } from "../../../redux/sessions/runtimesSlice";
import { setConfigResult } from "../../../redux/slices/configSlice";
import {
  enqueueMessage,
  requestQueuedMessagesSend,
  setActive,
  setInactive,
} from "../../../redux/slices/sessionSlice";
import { sendSessionInput } from "../../../redux/thunks/sendSessionInput";
import { setupStore } from "../../../redux/store";
import { renderWithProviders } from "../../../util/test/render";
import { scriptTurns } from "../../../util/test/sessions";

vi.mock("../../../redux/util/getBaseSystemMessage", () => ({
  getBaseSystemMessage: vi.fn(() => "You are a helpful assistant."),
}));

vi.mock(
  "../../../components/mainInput/TipTapEditor/utils/resolveEditorContent",
  () => ({ resolveEditorContent: vi.fn() }),
);
import { resolveEditorContent } from "../../../components/mainInput/TipTapEditor/utils/resolveEditorContent";

/*
 * The queue is sent by a driver that runs for every live session
 * (plans/design/session-runtime.md, 1.5 and pull request 4), not by the
 * screen that shows one. A message typed while a session's agent worked is
 * sent when that turn ends, whether or not the session is on screen.
 */

// A busy machine needs more than the default second for a stream to run
const waitFor = (check: () => void) =>
  waitForWithin(check, { timeout: 15_000 });

const modifiers: InputModifiers = { useCodebase: false, noContext: true };

function editorStateOf(text: string): JSONContent {
  return {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  };
}

function setup() {
  const ideMessenger = new MockIdeMessenger();
  const store = setupStore({ ideMessenger });
  const configure = () => {
    const config = copyOf(store.getState().config.config);
    const mock = {
      model: "mock",
      provider: "mock",
      title: "Mock LLM",
      underlyingProviderName: "mock",
    };
    config.modelsByRole.chat.push(mock);
    config.selectedModelByRole.chat = mock;
    store.dispatch(
      setConfigResult({ config, configLoadInterrupted: false, errors: [] }),
    );
  };
  ideMessenger.responseHandlers["llm/compileChat"] = async (data) => ({
    compiledChatMessages: data.messages,
    didPrune: false,
    contextPercentage: 0.1,
  });
  ideMessenger.responseHandlers["history/save"] = async () => undefined;
  ideMessenger.responseHandlers["history/saveDelta"] = async () => ({
    rev: null,
  });
  ideMessenger.responses["context/getSymbolsForFiles"] = {};
  vi.mocked(resolveEditorContent).mockImplementation(async (args: any) => {
    const text = args.editorState.content[0].content[0].text as string;
    return {
      selectedContextItems: [],
      selectedCode: [],
      content: text,
      legacyCommandWithInput: undefined,
    };
  });
  return { store, ideMessenger, configure };
}

const send = (
  store: ReturnType<typeof setupStore>,
  sessionId: string,
  text: string,
) =>
  store.dispatch(
    sendSessionInput(sessionId, {
      editorState: editorStateOf(text),
      modifiers,
    }) as never,
  ) as unknown as string;

const textOf = (history: unknown) => JSON.stringify(history);

/** A, working on "alpha", with "later" queued behind it; then B takes the screen. */
async function parkWorkingSessionWithQueue(withDrivers: boolean) {
  const { store, ideMessenger, configure } = setup();
  const [alpha, later] = scriptTurns(ideMessenger, [
    { prompt: "alpha", reply: "reply-alpha" },
    { prompt: "later", reply: "reply-later" },
  ]);
  if (withDrivers) {
    // Only the drivers: no screen, no listeners
    await act(async () => {
      render(
        <IdeMessengerProvider messenger={ideMessenger}>
          <Provider store={store}>
            <RuntimeDrivers />
          </Provider>
        </IdeMessengerProvider>,
      );
    });
  }
  configure();
  const A = store.getState().session.id;

  expect(send(store, A, "alpha")).toBe("sent");
  await waitFor(() => expect(alpha.started()).toBe(true));
  // Typed while the agent works: it waits for the turn end
  expect(send(store, A, "later")).toBe("queued");
  expect(store.getState().session.queuedMessages).toHaveLength(1);

  await act(async () => {
    store.dispatch(switchSession({}));
  });
  const B = store.getState().session.id;
  expect(B).not.toBe(A);
  expect(selectRuntime(store.getState(), A)?.queuedMessages).toHaveLength(1);
  return { store, alpha, later, A, B };
}

vi.setConfig({ testTimeout: 30_000 });

describe("a message queued in a session that is not on screen", () => {
  beforeEach(() => {
    vi.mocked(resolveEditorContent).mockReset();
  });

  it("is sent at the end of that session's turn, and only into it", async () => {
    const { store, alpha, later, A, B } =
      await parkWorkingSessionWithQueue(true);

    await act(async () => {
      alpha.release();
    });

    // The driver of A took the queue and started the turn
    await waitFor(() => expect(later.started()).toBe(true));
    await act(async () => {
      later.release();
    });
    await waitFor(() => {
      const a = selectRuntime(store.getState(), A)!;
      expect(a.isStreaming).toBe(false);
      expect(a.history.at(-1)?.message.content).toBe("reply-later");
    });
    const a = selectRuntime(store.getState(), A)!;
    expect(a.queuedMessages).toHaveLength(0);
    expect(a.isQueueSendRequested).toBe(false);
    expect(textOf(a.history)).toContain("reply-alpha");

    // The session on screen never heard of it
    expect(store.getState().session.id).toBe(B);
    expect(store.getState().session.history).toHaveLength(0);
    expect(store.getState().session.queuedMessages).toHaveLength(0);
  });

  it("sends several queued messages one at a time, each after the turn before it", async () => {
    const { store, ideMessenger, configure } = setup();
    const [alpha, later, last] = scriptTurns(ideMessenger, [
      { prompt: "alpha", reply: "reply-alpha" },
      { prompt: "later", reply: "reply-later" },
      { prompt: "last", reply: "reply-last" },
    ]);
    await act(async () => {
      render(
        <IdeMessengerProvider messenger={ideMessenger}>
          <Provider store={store}>
            <RuntimeDrivers />
          </Provider>
        </IdeMessengerProvider>,
      );
    });
    configure();
    const A = store.getState().session.id;
    expect(send(store, A, "alpha")).toBe("sent");
    await waitFor(() => expect(alpha.started()).toBe(true));
    expect(send(store, A, "later")).toBe("queued");
    expect(send(store, A, "last")).toBe("queued");
    await act(async () => {
      store.dispatch(switchSession({}));
    });

    await act(async () => {
      alpha.release();
    });
    await waitFor(() => expect(later.started()).toBe(true));
    expect(last.started()).toBe(false);
    expect(selectRuntime(store.getState(), A)?.queuedMessages).toHaveLength(1);

    await act(async () => {
      later.release();
    });
    await waitFor(() => expect(last.started()).toBe(true));
    await act(async () => {
      last.release();
    });
    await waitFor(() =>
      expect(
        selectRuntime(store.getState(), A)?.history.at(-1)?.message.content,
      ).toBe("reply-last"),
    );
    expect(selectRuntime(store.getState(), A)?.queuedMessages).toHaveLength(0);
    expect(store.getState().session.history).toHaveLength(0);
  });

  it("waits, with nothing mounted to drive it", async () => {
    // The control: the same steps with no driver. This is today's behaviour
    // for a session that is not on screen: its queue sits until someone
    // looks at it.
    const { store, alpha, later, A } = await parkWorkingSessionWithQueue(false);

    await act(async () => {
      alpha.release();
    });
    await waitFor(() =>
      expect(selectRuntime(store.getState(), A)?.isStreaming).toBe(false),
    );
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50));
    });
    expect(later.started()).toBe(false);
    expect(selectRuntime(store.getState(), A)?.queuedMessages).toHaveLength(1);
    expect(selectRuntime(store.getState(), A)?.isQueueSendRequested).toBe(true);
  });

  it("partial output of a parked session goes to its own history, and the shown one's does not change", async () => {
    const { store, ideMessenger, configure } = setup();
    configure();
    // Two chunks, held before each: the test lets one through at a time
    const alpha = ideMessenger.scriptStream(lastUserMessageIncludes("alpha"), [
      { role: "assistant", content: "part-one " },
      { role: "assistant", content: "part-two" },
    ]);
    const A = store.getState().session.id;
    expect(send(store, A, "alpha")).toBe("sent");
    await waitFor(() => expect(alpha.started()).toBe(true));
    await act(async () => {
      store.dispatch(switchSession({}));
    });
    const B = store.getState().session.id;
    expect(B).not.toBe(A);
    const shownBefore = store.getState().session;

    // The first chunk reached the parked session's own history while it was
    // parked (or just before): the shown session's did not change
    await waitFor(() =>
      expect(textOf(selectRuntime(store.getState(), A)?.history)).toContain(
        "part-one",
      ),
    );
    expect(selectRuntime(store.getState(), A)?.isStreaming).toBe(true);
    expect(textOf(selectRuntime(store.getState(), A)?.history)).not.toContain(
      "part-two",
    );
    expect(store.getState().session.history).toBe(shownBefore.history);

    // The second chunk comes after the switch, so it can only have been
    // routed
    await act(async () => {
      alpha.releaseOne();
    });
    await waitFor(() =>
      expect(textOf(selectRuntime(store.getState(), A)?.history)).toContain(
        "part-two",
      ),
    );
    expect(selectRuntime(store.getState(), A)?.isStreaming).toBe(true);
    expect(store.getState().session.history).toBe(shownBefore.history);
    expect(store.getState().session.isStreaming).toBe(false);

    await act(async () => {
      alpha.release();
    });
    await waitFor(() =>
      expect(selectRuntime(store.getState(), A)?.isStreaming).toBe(false),
    );
    const a = selectRuntime(store.getState(), A)!;
    expect(a.history.at(-1)?.message.content).toBe("part-one part-two");
    expect(store.getState().session.id).toBe(B);
    expect(store.getState().session.history).toHaveLength(0);
  });
});

/*
 * With the whole app's always-mounted listeners (ParallelListeners: the
 * queue savers) and the drivers: each thing happens once per live session.
 */
describe("a parked session's queue, with every listener mounted", () => {
  beforeEach(() => {
    vi.mocked(resolveEditorContent).mockReset();
  });

  /** A finished turn in A, then B takes the screen. Counts requests and saves. */
  async function parkedIdleSession() {
    const { store, ideMessenger, configure } = setup();
    const saves: string[] = [];
    ideMessenger.responseHandlers["history/save"] = async (s: any) => {
      saves.push(s.sessionId);
      return undefined;
    };
    ideMessenger.responseHandlers["history/saveDelta"] = async (d: any) => {
      saves.push(d.sessionId);
      return { rev: null };
    };
    const prompts: string[] = [];
    const stream = ideMessenger.llmStreamChat.bind(ideMessenger);
    ideMessenger.llmStreamChat = ((msg: any, signal: AbortSignal) => {
      prompts.push(textOf(msg.messages.at(-1)));
      return stream(msg, signal);
    }) as typeof ideMessenger.llmStreamChat;
    const [alpha, later] = scriptTurns(ideMessenger, [
      { prompt: "alpha", reply: "reply-alpha" },
      { prompt: "later", reply: "reply-later" },
    ]);
    await renderWithProviders(<RuntimeDrivers />, {
      store,
      mockIdeMessenger: ideMessenger,
    });
    configure();
    const A = store.getState().session.id;
    expect(send(store, A, "alpha")).toBe("sent");
    await act(async () => {
      alpha.release();
    });
    await waitFor(() => {
      expect(store.getState().session.isStreaming).toBe(false);
      expect(textOf(store.getState().session.history)).toContain("reply-alpha");
    });
    await act(async () => {
      store.dispatch(switchSession({}));
    });
    expect(selectRuntime(store.getState(), A)).toBeDefined();
    expect(store.getState().session.id).not.toBe(A);
    // Let the saves of the turn end settle before counting
    await act(async () => {
      await new Promise((r) => setTimeout(r, QUEUE_SAVE_DELAY_MS + 100));
    });
    saves.length = 0;
    return { store, saves, prompts, later, A };
  }

  const inA =
    (store: ReturnType<typeof setupStore>, A: string) =>
    (action: Parameters<typeof store.dispatch>[0]) =>
      store.dispatch(withSession(A, (d) => d(action as never)) as never);

  it("one queued message is saved once and sent once", async () => {
    const { store, saves, prompts, later, A } = await parkedIdleSession();
    await act(async () => {
      inA(
        store,
        A,
      )(enqueueMessage({ editorState: editorStateOf("later"), modifiers }));
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, QUEUE_SAVE_DELAY_MS * 3));
    });
    expect(saves.filter((id) => id === A)).toHaveLength(1);

    await act(async () => {
      inA(store, A)(requestQueuedMessagesSend());
    });
    await waitFor(() => expect(later.started()).toBe(true));
    await act(async () => {
      later.release();
    });
    await waitFor(() =>
      expect(selectRuntime(store.getState(), A)?.isStreaming).toBe(false),
    );
    expect(prompts.filter((p) => p.includes("later"))).toHaveLength(1);
    const a = selectRuntime(store.getState(), A)!;
    expect(a.queuedMessages).toHaveLength(0);
    expect(
      a.history.filter(
        (i) => i.message.role === "user" && textOf(i.message).includes("later"),
      ),
    ).toHaveLength(1);
  });

  it("a send asked for as the last step ends waits while paused; Resume sends it once", async () => {
    const { store, prompts, later, A } = await parkedIdleSession();
    const dispatchInA = inA(store, A);
    await act(async () => {
      dispatchInA(
        enqueueMessage({ editorState: editorStateOf("later"), modifiers }),
      );
      // The turn end asks for the queue while the step is still marked as
      // running (a plan awaiting Build does this), and a pause comes in
      // before the step is over
      dispatchInA(setActive());
      dispatchInA(requestQueuedMessagesSend());
      dispatchInA(pauseSession());
      dispatchInA(setInactive());
    });
    const a = () => selectRuntime(store.getState(), A)!;
    expect(a().run?.pausedAt).toBeDefined();
    expect(a().isQueueSendRequested).toBe(true);
    await act(async () => {
      await new Promise((r) => setTimeout(r, 300));
    });
    expect(later.started()).toBe(false);
    expect(a().queuedMessages).toHaveLength(1);

    await act(async () => {
      await store.dispatch(withSession(A, resumeSession()) as never);
    });
    await waitFor(() => expect(later.started()).toBe(true));
    await act(async () => {
      later.release();
    });
    await waitFor(() => expect(a().isStreaming).toBe(false));
    expect(prompts.filter((p) => p.includes("later"))).toHaveLength(1);
    expect(a().queuedMessages).toHaveLength(0);
  });
});

describe("a parked session's queued send and its own model", () => {
  beforeEach(() => {
    vi.mocked(resolveEditorContent).mockReset();
  });

  it("goes out on the model that session is pinned to, not the shown one's", async () => {
    const { store, ideMessenger } = setup();
    const model = (title: string) => ({
      model: "mock",
      provider: "mock",
      title,
      underlyingProviderName: "mock",
    });
    const config = copyOf(store.getState().config.config);
    config.modelsByRole.chat.push(model("Model X"), model("Model Y"));
    config.selectedModelByRole.chat = model("Model X");
    store.dispatch(
      setConfigResult({ config, configLoadInterrupted: false, errors: [] }),
    );
    const titles: Record<string, string | undefined> = {};
    const scripted = (prompt: string) =>
      ideMessenger.scriptStream(
        (msg) => {
          if (!lastUserMessageIncludes(prompt)(msg)) return false;
          titles[prompt] = msg.title;
          return true;
        },
        [{ role: "assistant", content: `reply-${prompt}` }],
      );
    const alpha = scripted("alpha");
    const later = scripted("later");
    const beta = scripted("beta");
    await act(async () => {
      render(
        <IdeMessengerProvider messenger={ideMessenger}>
          <Provider store={store}>
            <RuntimeDrivers />
          </Provider>
        </IdeMessengerProvider>,
      );
    });

    // A is pinned to X, works on "alpha", and has "later" queued
    const A = store.getState().session.id;
    store.dispatch(pinChatModel({ title: "Model X" }));
    expect(send(store, A, "alpha")).toBe("sent");
    await waitFor(() => expect(alpha.started()).toBe(true));
    expect(send(store, A, "later")).toBe("queued");

    // B takes the screen; the window's model becomes Y there
    await act(async () => {
      store.dispatch(switchSession({}));
    });
    const B = store.getState().session.id;
    const toY = copyOf(store.getState().config.config);
    toY.selectedModelByRole.chat = model("Model Y");
    store.dispatch(
      setConfigResult({
        config: toY,
        configLoadInterrupted: false,
        errors: [],
      }),
    );
    expect(send(store, B, "beta")).toBe("sent");
    await waitFor(() => expect(beta.started()).toBe(true));
    beta.release();

    // A's turn ends with nobody looking: its queue goes out, on X
    await act(async () => {
      alpha.release();
    });
    await waitFor(() => expect(later.started()).toBe(true));
    later.release();
    await waitFor(() =>
      expect(selectRuntime(store.getState(), A)?.isStreaming).toBe(false),
    );
    expect(titles).toEqual({
      alpha: "Model X",
      beta: "Model Y",
      later: "Model X",
    });
    expect(store.getState().session.id).toBe(B);
  });
});
