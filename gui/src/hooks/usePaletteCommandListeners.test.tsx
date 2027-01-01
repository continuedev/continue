import type { Session } from "core";
import { act, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import {
  MockIdeMessenger,
  lastUserMessageIncludes,
} from "../context/MockIdeMessenger";
import { switchSession } from "../redux/sessions/runtimesSlice";
import { selectRuntime } from "../redux/sessions/scope";
import { newSession } from "../redux/slices/sessionSlice";
import { setupStore } from "../redux/store";
import { RESUME_PROMPT } from "../util/resumeTurn";
import { addAndSelectMockLlm } from "../util/test/config";
import { renderWithProviders } from "../util/test/render";
import { PaletteCommandListeners } from "./usePaletteCommandListeners";

/*
 * A Command Palette command acts on the session on screen when it arrives
 * and keeps to it: a turn it starts goes on in that session after a switch.
 */

vi.mock("../redux/util/getBaseSystemMessage", () => ({
  getBaseSystemMessage: vi.fn(() => "You are a helpful assistant."),
}));

const stoppedSession: Session = {
  sessionId: "A",
  title: "A",
  workspaceDirectory: "",
  history: [
    {
      message: { role: "user", content: "alpha" },
      contextItems: [],
    },
    {
      message: { role: "assistant", content: "partial answer" },
      contextItems: [],
      interrupted: "stopped",
    },
  ],
};

function hostSends(messageType: string, data: unknown) {
  window.postMessage(
    { messageType, data, messageId: `m-${Math.random()}` },
    "*",
  );
}

describe("palette commands keep to the session they were given", () => {
  it("Resume from the palette goes on in its session after a switch", async () => {
    const ideMessenger = new MockIdeMessenger();
    const store = setupStore({ ideMessenger });
    ideMessenger.responseHandlers["llm/compileChat"] = async (data: any) => ({
      compiledChatMessages: data.messages,
      didPrune: false,
      contextPercentage: 0.1,
    });
    ideMessenger.responseHandlers["history/save"] = async () => undefined;
    ideMessenger.responseHandlers["history/saveDelta"] = async () => ({
      rev: null,
    });
    ideMessenger.responses["context/getSymbolsForFiles"] = {};
    await renderWithProviders(<PaletteCommandListeners />, {
      store,
      mockIdeMessenger: ideMessenger,
    });
    await act(async () => {
      addAndSelectMockLlm(store, ideMessenger);
      store.dispatch(newSession(stoppedSession));
    });
    const resumed = ideMessenger.scriptStream(
      lastUserMessageIncludes(RESUME_PROMPT),
      [
        { role: "assistant", content: "resumed " },
        { role: "assistant", content: "in-A" },
      ],
    );

    await act(async () => {
      hostSends("resumeResponse", undefined);
    });
    await waitFor(() => expect(resumed.started()).toBe(true), {
      timeout: 15_000,
    });

    // The person opens another session while the resumed reply streams
    await act(async () => {
      store.dispatch(switchSession({}));
    });
    expect(store.getState().session.id).not.toBe("A");
    expect(selectRuntime(store.getState(), "A")?.isStreaming).toBe(true);

    await act(async () => {
      resumed.release();
    });
    await waitFor(
      () =>
        expect(selectRuntime(store.getState(), "A")?.isStreaming).toBe(false),
      { timeout: 15_000 },
    );
    expect(
      JSON.stringify(selectRuntime(store.getState(), "A")?.history),
    ).toContain("in-A");
    expect(store.getState().session.history).toHaveLength(0);
    expect(store.getState().session.isStreaming).toBe(false);
  }, 30_000);
});
