import type { JSONContent } from "@tiptap/core";
import type { InputModifiers } from "core";
import { act, waitFor } from "@testing-library/react";
import { copyOf } from "core/util";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MockIdeMessenger } from "../../context/MockIdeMessenger";
import { NEW_SESSION_TYPE, pinChatModel } from "../sessions/modelPin";
import { switchSession } from "../sessions/runtimesSlice";
import { selectRuntime, withSession } from "../sessions/scope";
import {
  selectSelectedChatModel,
  setConfigResult,
} from "../slices/configSlice";
import { newSession } from "../slices/sessionSlice";
import { setupStore } from "../store";
import { chooseChatModel } from "./chooseChatModel";
import { streamResponseThunk } from "./streamResponse";

vi.mock("../util/getBaseSystemMessage", () => ({
  getBaseSystemMessage: vi.fn(() => "You are a helpful assistant."),
}));

vi.mock(
  "../../components/mainInput/TipTapEditor/utils/resolveEditorContent",
  () => ({ resolveEditorContent: vi.fn() }),
);
import { resolveEditorContent } from "../../components/mainInput/TipTapEditor/utils/resolveEditorContent";

/*
 * Model per session (plans/design/session-runtime.md, 3.3): the model of a
 * request is the one of the session the request belongs to. Picking model Y
 * in session B must leave session A's next request on model X.
 */

const modifiers: InputModifiers = { useCodebase: false, noContext: true };
const profile = { id: "profile" } as never;

const model = (title: string) => ({
  model: "mock",
  provider: "mock",
  title,
  underlyingProviderName: "mock",
});
const X = model("Model X");
const Y = model("Model Y");

function editorStateOf(text: string): JSONContent {
  return {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  };
}

function setup() {
  const ideMessenger = new MockIdeMessenger();
  const store = setupStore({ ideMessenger });
  const config = copyOf(store.getState().config.config);
  config.modelsByRole.chat.push(X, Y);
  config.selectedModelByRole.chat = X;
  store.dispatch(
    setConfigResult({ config, configLoadInterrupted: false, errors: [] }),
  );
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
  return { store, ideMessenger };
}

/** Sends `text` in session `id`; resolves with the model title the request named. */
async function sendAndGetModel(
  ideMessenger: MockIdeMessenger,
  store: ReturnType<typeof setupStore>,
  id: string,
  text: string,
): Promise<string> {
  let title: string | undefined;
  const stream = ideMessenger.scriptStream(
    (msg) => {
      if (!JSON.stringify(msg.messages).includes(text)) return false;
      title = msg.title;
      return true;
    },
    [{ role: "assistant", content: `reply to ${text}` }],
  );
  void store.dispatch(
    withSession(
      id,
      streamResponseThunk({
        editorState: editorStateOf(text),
        modifiers,
      }) as never,
    ) as never,
  );
  await waitFor(() => expect(stream.started()).toBe(true));
  stream.release();
  await waitFor(() =>
    expect(selectRuntime(store.getState(), id)?.isStreaming).toBe(false),
  );
  return title!;
}

describe("model per session", () => {
  beforeEach(() => {
    vi.mocked(resolveEditorContent).mockReset();
  });

  it("picking Y in session B leaves A's next request on X", async () => {
    const { store, ideMessenger } = setup();
    const A = store.getState().session.id;
    expect(await sendAndGetModel(ideMessenger, store, A, "a-one")).toBe(
      "Model X",
    );

    await act(async () => {
      store.dispatch(switchSession({}));
    });
    const B = store.getState().session.id;
    expect(B).not.toBe(A);

    await act(async () => {
      await store.dispatch(
        chooseChatModel({ modelTitle: "Model Y", selectedProfile: profile }),
      );
    });

    // B is pinned to Y; the window's selection (what A follows) is untouched
    expect(store.getState().session.modelTitle).toBe("Model Y");
    expect(store.getState().config.config.selectedModelByRole.chat?.title).toBe(
      "Model X",
    );
    expect(selectSelectedChatModel(store.getState())?.title).toBe("Model Y");

    expect(await sendAndGetModel(ideMessenger, store, B, "b-one")).toBe(
      "Model Y",
    );
    expect(await sendAndGetModel(ideMessenger, store, A, "a-two")).toBe(
      "Model X",
    );
  });

  it("a parked session keeps its pin while an unpinned one follows the window", async () => {
    const { store, ideMessenger } = setup();
    const A = store.getState().session.id;
    store.dispatch(pinChatModel({ title: "Model Y" }));
    expect(await sendAndGetModel(ideMessenger, store, A, "a-first")).toBe(
      "Model Y",
    );
    await act(async () => {
      store.dispatch(switchSession({}));
    });
    const B = store.getState().session.id;
    // B has no pin: it follows the window's selection, A keeps Y
    expect(await sendAndGetModel(ideMessenger, store, B, "b-window")).toBe(
      "Model X",
    );
    expect(await sendAndGetModel(ideMessenger, store, A, "a-parked")).toBe(
      "Model Y",
    );
  });

  it("with one session, choosing a model changes the window and pins nothing", async () => {
    const { store } = setup();
    await act(async () => {
      await store.dispatch(
        chooseChatModel({ modelTitle: "Model Y", selectedProfile: profile }),
      );
    });
    expect(store.getState().session.modelTitle).toBeUndefined();
    expect(store.getState().config.config.selectedModelByRole.chat?.title).toBe(
      "Model Y",
    );
    expect(selectSelectedChatModel(store.getState())?.title).toBe("Model Y");
  });

  it("a pin to a model that is no longer configured falls back to the window's", () => {
    const { store } = setup();
    store.dispatch(pinChatModel({ title: "Model Gone" }));
    expect(store.getState().session.modelTitle).toBe("Model Gone");
    expect(selectSelectedChatModel(store.getState())?.title).toBe("Model X");
  });

  it("a new session in the same slot does not inherit the pin", () => {
    const { store } = setup();
    store.dispatch(pinChatModel({ title: "Model Y" }));
    expect(selectSelectedChatModel(store.getState())?.title).toBe("Model Y");
    expect(NEW_SESSION_TYPE).toBe(newSession.type);
    store.dispatch(newSession());
    expect(store.getState().session.modelTitle).toBeUndefined();
    expect(selectSelectedChatModel(store.getState())?.title).toBe("Model X");
  });
});
