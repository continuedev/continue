import { act, screen, waitFor } from "@testing-library/react";
import type { Session } from "core";
import { describe, expect, it } from "vitest";
import { MockIdeMessenger } from "../../../../context/MockIdeMessenger";
import { switchSession } from "../../../../redux/sessions/runtimesSlice";
import { selectRuntime } from "../../../../redux/sessions/scope";
import {
  newSession,
  setActive,
  setToolCallCalling,
} from "../../../../redux/slices/sessionSlice";
import { setupStore } from "../../../../redux/store";
import { renderWithProviders } from "../../../../util/test/render";
import { InterruptConfirm } from "../../../InterruptConfirm";
import { LumpToolbar } from "./LumpToolbar";

const loaded = (id: string, callId: string): Session => ({
  sessionId: id,
  title: id,
  workspaceDirectory: "",
  history: [
    {
      message: { role: "user", content: "go" },
      contextItems: [],
    },
    {
      message: { role: "assistant", content: "" },
      contextItems: [],
      toolCallStates: [
        {
          toolCallId: callId,
          status: "generated",
          parsedArgs: {},
          toolCall: {
            id: callId,
            type: "function",
            function: { name: "grep_search", arguments: "{}" },
          },
        },
      ],
    },
  ],
});

describe("the toolbar's Stop with two sessions", () => {
  it("answered after a switch, it ends the tool of the session it was clicked in", async () => {
    const ideMessenger = new MockIdeMessenger();
    const cancelled: unknown[] = [];
    ideMessenger.responseHandlers["tools/cancel"] = (async (data: unknown) => {
      cancelled.push(data);
    }) as never;
    const store = setupStore({ ideMessenger });
    await renderWithProviders(
      <>
        <LumpToolbar />
        <InterruptConfirm />
      </>,
      { store: store as never, mockIdeMessenger: ideMessenger },
    );
    await act(async () => {
      store.dispatch(newSession(loaded("A", "a1")));
      store.dispatch(setToolCallCalling({ toolCallId: "a1" }));
      store.dispatch(setActive());
    });

    await act(async () => {
      screen.getByRole("button", { name: /^Stop/ }).click();
    });
    await waitFor(() =>
      expect(store.getState().ui.interruptConfirm?.action).toBe("stopRunning"),
    );
    await act(async () => {
      store.dispatch(switchSession({ load: loaded("B", "b1") }));
      store.dispatch(setToolCallCalling({ toolCallId: "b1" }));
      store.dispatch(setActive());
    });
    await act(async () => {
      screen.getByRole("button", { name: "Stop and end it" }).click();
    });

    const status = (id: string) =>
      selectRuntime(store.getState(), id)?.history[1].toolCallStates?.[0]
        .status;
    await waitFor(() => expect(status("A")).toBe("canceled"));
    expect(status("B")).toBe("calling");
    expect(cancelled).toEqual([{ toolCallId: "a1" }]);
  });
});
