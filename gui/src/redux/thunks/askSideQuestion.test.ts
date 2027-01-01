import { describe, expect, it, vi } from "vitest";
import { createMockStore, getEmptyRootState } from "../../util/test/mockStore";
import { askSideQuestion } from "./askSideQuestion";
import type { AppThunkDispatch, RootState } from "../store";

const mockModel = {
  title: "Mock LLM",
  model: "mock",
  provider: "mock",
  underlyingProviderName: "mock",
};

function stateWithHistory(): RootState {
  const state = getEmptyRootState();
  return {
    ...state,
    config: {
      ...state.config,
      config: {
        ...state.config.config,
        selectedModelByRole: {
          ...state.config.config.selectedModelByRole,
          chat: mockModel,
        },
      },
    },
    session: {
      ...state.session,
      id: "session-btw",
      history: [
        {
          message: { id: "1", role: "user", content: "Read the file" },
          contextItems: [],
        },
        {
          message: { id: "2", role: "assistant", content: "Done." },
          contextItems: [],
        },
      ],
      queuedMessages: [
        {
          id: "q1",
          editorState: {
            type: "doc",
            content: [
              {
                type: "paragraph",
                content: [{ type: "text", text: "later" }],
              },
            ],
          },
          modifiers: { useCodebase: false, noContext: true },
        },
      ],
      promptCache: {
        escalated: false,
        lastKey: { model: "mock", tools: "t", system: "s" },
        ledger: [],
      },
    },
  };
}

describe("askSideQuestion", () => {
  it("streams with tools off and leaves history, queue and cache ledger alone", async () => {
    const store = createMockStore(stateWithHistory());
    const getState = () => store.getState() as RootState;
    const dispatch = store.dispatch as AppThunkDispatch;
    const messenger = store.mockIdeMessenger;
    messenger.responses["llm/compileChat"] = {
      compiledChatMessages: [],
      didPrune: false,
      contextPercentage: 0.5,
    };
    messenger.setChatResponseText("A side answer.");
    const streamSpy = vi.spyOn(messenger, "llmStreamChat");

    const historyBefore = getState().session.history;
    const queueBefore = getState().session.queuedMessages;
    const cacheBefore = getState().session.promptCache;

    await dispatch(askSideQuestion({ question: "what did we do?" }));

    expect(getState().ui.sideQuestion).toEqual({
      question: "what did we do?",
      answer: "A side answer.",
      status: "ready",
    });
    expect(getState().session.history).toBe(historyBefore);
    expect(getState().session.queuedMessages).toBe(queueBefore);
    expect(getState().session.promptCache).toBe(cacheBefore);
    expect(getState().session.isStreaming).toBe(false);

    expect(streamSpy).toHaveBeenCalledTimes(1);
    const request = streamSpy.mock.calls[0][0];
    expect(request.completionOptions.tools).toBeUndefined();
    expect(request.blocksBusy).toBe(false);
    const last = request.messages[request.messages.length - 1];
    expect(last.role).toBe("user");
    expect(String(last.content)).toContain("what did we do?");
    expect(String(last.content)).toContain("Do not call tools");
  });
});
