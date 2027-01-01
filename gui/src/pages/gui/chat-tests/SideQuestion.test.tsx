import { act, fireEvent, waitFor } from "@testing-library/react";
import { addAndSelectMockLlm } from "../../../util/test/config";
import { renderWithProviders } from "../../../util/test/render";
import {
  getElementByTestId,
  getMainEditor,
  sendInputWithMockedResponse,
} from "../../../util/test/utils";
import { lastUserMessageIncludes } from "../../../context/MockIdeMessenger";
import { Chat } from "../Chat";

async function typeAndSend(text: string) {
  const editor = await getMainEditor();
  await act(async () => {
    editor.commands.setContent(text);
  });
  // Enter while the slash menu is open selects a command. Escape closes it;
  // the send button is disabled while a turn streams, so Enter submits.
  await act(async () => {
    fireEvent.keyDown(editor.view.dom, { key: "Escape" });
  });
  await act(async () => {
    fireEvent.keyDown(editor.view.dom, { key: "Enter" });
  });
}

const userMessages = (store: { getState: () => any }) =>
  store
    .getState()
    .session.history.filter((h: any) => h.message.role === "user")
    .map((h: any) =>
      typeof h.message.content === "string"
        ? h.message.content
        : h.message.content.map((p: any) => p.text).join(""),
    );

vi.setConfig({ testTimeout: 15000 });

describe("/btw side question", () => {
  test("answers above the input and does not write the history", async () => {
    const rendered = await renderWithProviders(<Chat />);
    await act(async () => {
      addAndSelectMockLlm(rendered.store, rendered.ideMessenger);
    });
    rendered.ideMessenger.setChatResponseText("Paris is the capital.");

    await typeAndSend("/btw what is the capital of France?");

    await waitFor(() =>
      expect(rendered.store.getState().ui.sideQuestion?.status).toBe("ready"),
    );
    await getElementByTestId("side-question-notice");
    expect(rendered.store.getState().ui.sideQuestion?.answer).toContain(
      "Paris is the capital.",
    );
    expect(userMessages(rendered.store)).toEqual([]);
    expect(rendered.store.getState().session.history).toHaveLength(0);
    expect(rendered.store.getState().session.queuedMessages).toHaveLength(0);
  });

  test("runs immediately while the agent works and does not queue", async () => {
    const rendered = await renderWithProviders(<Chat />);
    await act(async () => {
      addAndSelectMockLlm(rendered.store, rendered.ideMessenger);
    });
    const release = rendered.ideMessenger.holdStream();
    rendered.ideMessenger.scriptStream(
      lastUserMessageIncludes("what file is open"),
      [{ role: "assistant", content: "The mock file." }],
    );

    await sendInputWithMockedResponse(rendered.ideMessenger, "first", [
      { role: "assistant", content: "Working" },
    ]);
    await waitFor(() =>
      expect(rendered.store.getState().session.isStreaming).toBe(true),
    );

    const historyBefore = rendered.store.getState().session.history.length;
    const queueBefore = rendered.store.getState().session.queuedMessages.length;

    await typeAndSend("/btw what file is open?");

    await waitFor(() =>
      expect(rendered.store.getState().ui.sideQuestion?.answer).toContain(
        "The mock file.",
      ),
    );
    expect(rendered.store.getState().session.isStreaming).toBe(true);
    expect(rendered.store.getState().session.queuedMessages).toHaveLength(
      queueBefore,
    );
    expect(rendered.store.getState().session.history.length).toBe(
      historyBefore,
    );
    expect(userMessages(rendered.store)).toEqual(["first"]);

    release();
  });
});
