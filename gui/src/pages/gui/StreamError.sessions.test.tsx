import type { JSONContent } from "@tiptap/core";
import type { Editor } from "@tiptap/react";
import { act, screen, waitFor } from "@testing-library/react";
import type { ChatMessage, InputModifiers } from "core";
import { renderChatMessage } from "core/util/messageContent";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { MainEditorContext } from "../../components/mainInput/TipTapEditor/MainEditorProvider";
import { lastUserText, MockIdeMessenger } from "../../context/MockIdeMessenger";
import { useAppSelector } from "../../redux/hooks";
import {
  closeRuntime,
  switchSession,
} from "../../redux/sessions/runtimesSlice";
import { selectRuntime, withSession } from "../../redux/sessions/scope";
import { newSession } from "../../redux/slices/sessionSlice";
import { setupStore } from "../../redux/store";
import { streamResponseThunk } from "../../redux/thunks/streamResponse";
import { RESUME_PROMPT } from "../../util/resumeTurn";
import { addAndSelectChatModel } from "../../util/test/config";
import { renderWithProviders } from "../../util/test/render";

vi.mock("../../redux/util/getBaseSystemMessage", () => ({
  getBaseSystemMessage: vi.fn(() => "You are a helpful assistant."),
}));

vi.mock(
  "../../components/mainInput/TipTapEditor/utils/resolveEditorContent",
  () => ({ resolveEditorContent: vi.fn() }),
);
import { resolveEditorContent } from "../../components/mainInput/TipTapEditor/utils/resolveEditorContent";

/*
 * The error dialog belongs to the window, the failed request to a session. Its
 * "Resubmit last message" acts on the session that failed, shown or parked.
 */

const modifiers: InputModifiers = { useCodebase: false, noContext: true };

const doc = (text: string): JSONContent => ({
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text }] }],
});

/** What the window shows: the dialog the store holds */
function Dialog() {
  return (
    <>{useAppSelector((s) => (s.ui.showDialog ? s.ui.dialogMessage : null))}</>
  );
}

async function setup(partial?: string) {
  const ideMessenger = new MockIdeMessenger();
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
  vi.mocked(resolveEditorContent).mockImplementation(async (args: any) => ({
    selectedContextItems: [],
    selectedCode: [],
    content: args.editorState.content[0].content[0].text as string,
    legacyCommandWithInput: undefined,
  }));

  // The first request for "alpha" is held, then fails; all others are answered
  const requests: string[] = [];
  let fail!: () => void;
  const held = new Promise<void>((r) => (fail = r));
  let hasFailed = false;
  vi.spyOn(ideMessenger, "llmStreamChat").mockImplementation(async function* (
    msg: Parameters<typeof lastUserText>[0],
  ): AsyncGenerator<ChatMessage[], undefined> {
    const text = lastUserText(msg);
    requests.push(text);
    if (text.includes("alpha") && !hasFailed) {
      hasFailed = true;
      if (partial) yield [{ role: "assistant", content: partial }];
      await held;
      throw new Error("something went wrong");
    }
    yield [{ role: "assistant", content: `answer to ${text}` }];
    return undefined;
  } as never);

  const store = setupStore({ ideMessenger });
  store.dispatch(newSession());
  const editor = {
    getJSON: vi.fn(() => doc("draft on screen")),
    commands: { clearContent: vi.fn(), setContent: vi.fn() },
  };
  const { user } = await renderWithProviders(
    <MainEditorContext.Provider
      value={{
        mainEditor: editor as unknown as Editor,
        setMainEditor: () => {},
        inputId: null,
        setInputId: () => {},
        onEnterRef: { current: () => {} },
      }}
    >
      <Dialog />
    </MainEditorContext.Provider>,
    { store, mockIdeMessenger: ideMessenger },
  );
  await act(async () => {
    addAndSelectChatModel(store, ideMessenger, {
      model: "mock",
      provider: "mock",
      title: "Mock LLM",
      underlyingProviderName: "mock",
    });
  });

  const send = async (text: string) => {
    await act(async () => {
      void store.dispatch(
        withSession(
          store.getState().session.id,
          streamResponseThunk({ editorState: doc(text), modifiers }),
        ),
      );
    });
  };
  const textsOf = (id: string) =>
    selectRuntime(store.getState(), id)!.history.map((h) =>
      renderChatMessage(h.message),
    );
  const failNow = async () => {
    await act(async () => fail());
    await screen.findByText("Resubmit last message");
  };
  const resubmit = () => user.click(screen.getByText("Resubmit last message"));
  return { store, editor, requests, send, textsOf, failNow, resubmit };
}

/** A waits for its answer and is parked; B is shown with a finished turn */
async function parkedAndShown(partial?: string) {
  const s = await setup(partial);
  const A = s.store.getState().session.id;
  await s.send("alpha");
  await waitFor(() => expect(s.requests).toHaveLength(1));
  if (partial) await waitFor(() => expect(s.textsOf(A)).toContain(partial));
  await act(async () => {
    s.store.dispatch(switchSession({}));
  });
  const B = s.store.getState().session.id;
  expect(B).not.toBe(A);
  await s.send("beta");
  await waitFor(() => expect(s.textsOf(B)).toContain("answer to beta"));
  await waitFor(() =>
    expect(s.store.getState().session.isStreaming).toBe(false),
  );
  return { ...s, A, B };
}

const settle = () =>
  act(async () => {
    await new Promise((r) => setTimeout(r, 200));
  });

describe("Resubmit with two sessions", () => {
  beforeEach(() => {
    vi.mocked(resolveEditorContent).mockReset();
  });

  it("sends the parked session's own failed message again, in that session", async () => {
    const s = await parkedAndShown();
    await s.failNow();
    const shown = s.store.getState().session.history;

    await s.resubmit();
    await waitFor(() => expect(s.textsOf(s.A)).toContain("answer to alpha"));
    await settle();

    expect(s.requests).toEqual(["alpha", "beta", "alpha"]);
    expect(s.textsOf(s.A)).toEqual(["alpha", "answer to alpha"]);
    // The session on screen and its draft are left alone
    expect(s.store.getState().session.id).toBe(s.B);
    expect(s.store.getState().session.history).toBe(shown);
    expect(s.editor.commands.clearContent).not.toHaveBeenCalled();
    // It was sent, so it does not go back to the input when A is shown
    expect(
      selectRuntime(s.store.getState(), s.A)?.mainEditorContentTrigger,
    ).toBeUndefined();
    expect(s.store.getState().ui.showDialog).toBe(false);
  });

  it("resumes the parked session's turn when part of its answer was kept", async () => {
    const s = await parkedAndShown("half an answer");
    await s.failNow();
    const shown = s.store.getState().session.history;

    await s.resubmit();
    await waitFor(() => expect(s.requests).toHaveLength(3));
    await settle();

    expect(s.requests[2]).toContain(RESUME_PROMPT);
    expect(s.textsOf(s.A).slice(0, 2)).toEqual(["alpha", "half an answer"]);
    expect(s.textsOf(s.A).at(-1)).toContain("answer to");
    expect(s.store.getState().session.history).toBe(shown);
    expect(s.editor.commands.clearContent).not.toHaveBeenCalled();
  });

  it("uses the input when the session that failed is shown again", async () => {
    const s = await parkedAndShown();
    await s.failNow();
    await act(async () => {
      s.store.dispatch(switchSession({ to: s.A }));
    });

    await s.resubmit();
    await waitFor(() =>
      expect(s.textsOf(s.A)).toContain("answer to draft on screen"),
    );
    expect(s.editor.commands.clearContent).toHaveBeenCalledTimes(1);
    expect(s.textsOf(s.B)).toEqual(["beta", "answer to beta"]);
  });

  it("sends nothing when the session that failed was closed", async () => {
    const s = await parkedAndShown();
    await s.failNow();
    await act(async () => {
      s.store.dispatch(closeRuntime(s.A, "closed"));
    });
    await s.resubmit();
    await settle();
    expect(s.requests).toEqual(["alpha", "beta"]);
    expect(s.editor.commands.clearContent).not.toHaveBeenCalled();
    expect(s.store.getState().ui.showDialog).toBe(false);
  });
});

describe("Resubmit with one session", () => {
  it("sends the input and clears it, as before", async () => {
    const s = await setup();
    const id = s.store.getState().session.id;
    await s.send("alpha");
    await waitFor(() => expect(s.requests).toHaveLength(1));
    await s.failNow();
    await s.resubmit();
    await waitFor(() =>
      expect(s.textsOf(id)).toEqual([
        "draft on screen",
        "answer to draft on screen",
      ]),
    );
    expect(s.editor.commands.clearContent).toHaveBeenCalledTimes(1);
  });
});
