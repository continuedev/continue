import { act, waitFor } from "@testing-library/react";
import { copyOf } from "core/util";
import { describe, expect, it, vi } from "vitest";
import { MockIdeMessenger } from "../../../context/MockIdeMessenger";
import { setConfigResult } from "../../../redux/slices/configSlice";
import { setupStore } from "../../../redux/store";
import { streamResponseThunk } from "../../../redux/thunks/streamResponse";

vi.mock("../../../redux/util/getBaseSystemMessage", () => ({
  getBaseSystemMessage: vi.fn(() => "You are a helpful assistant."),
}));

vi.mock(
  "../../../components/mainInput/TipTapEditor/utils/resolveEditorContent",
  () => ({
    resolveEditorContent: vi.fn(async () => ({
      selectedContextItems: [],
      selectedCode: [],
      content: "hi",
      legacyCommandWithInput: undefined,
    })),
  }),
);

describe("a stop the provider explained", () => {
  it("is shown when the reply came with no token counts", async () => {
    const ideMessenger = new MockIdeMessenger();
    const store = setupStore({ ideMessenger });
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
    ideMessenger.responseHandlers["llm/compileChat"] = async (data) => ({
      compiledChatMessages: data.messages,
      didPrune: false,
      contextPercentage: 0.1,
    });
    ideMessenger.responses["context/getSymbolsForFiles"] = {};
    ideMessenger
      .scriptStream(
        () => true,
        [
          {
            role: "assistant",
            content: "",
            response: {
              stopReason: "content_filter",
              stopDetail: "Gemini blocked the request.",
            },
          },
        ],
      )
      .release();

    await act(async () => {
      await store.dispatch(
        streamResponseThunk({
          editorState: { type: "doc", content: [] },
          modifiers: { useCodebase: false, noContext: true },
        }),
      );
    });

    await waitFor(() =>
      expect(store.getState().session.inlineErrorMessage).toMatchObject({
        detail: "Gemini blocked the request.",
      }),
    );
  });
});
