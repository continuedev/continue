import type { ChatHistoryItem, ChatMessage, Session } from "core";
import { act, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MockIdeMessenger } from "../context/MockIdeMessenger";
import { closeRuntime, switchSession } from "../redux/sessions/runtimesSlice";
import { selectRuntime, withSession } from "../redux/sessions/scope";
import { enqueueMessage, newSession } from "../redux/slices/sessionSlice";
import { setupStore } from "../redux/store";
import { addAndSelectMockLlm } from "../util/test/config";
import { renderWithProviders } from "../util/test/render";
import { QUEUE_SAVE_DELAY_MS } from "./useRuntimeRouting";

/*
 * The host does not know which session is shown (plans/design/session-runtime.md,
 * 1.5 and 1.6): an apply update goes to the session that owns its tool call, a
 * parked session's queue is saved, and its fetched pages stay until it closes.
 */

function sessionWithCall(id: string, toolCallId: string): Session {
  const item: ChatHistoryItem = {
    message: { role: "assistant", content: "editing" },
    contextItems: [],
    toolCallStates: [
      {
        toolCallId,
        toolCall: {
          id: toolCallId,
          type: "function",
          function: { name: "edit_existing_file", arguments: "{}" },
        },
        status: "calling",
        parsedArgs: {},
      },
    ],
  };
  return { sessionId: id, title: id, workspaceDirectory: "", history: [item] };
}

function hostSends(messageType: string, data: unknown) {
  window.postMessage(
    { messageType, data, messageId: `m-${Math.random()}` },
    "*",
  );
}

async function setup() {
  const ideMessenger = new MockIdeMessenger();
  const store = setupStore({ ideMessenger });
  const saves: string[] = [];
  ideMessenger.responseHandlers["history/save"] = async (s: Session) => {
    saves.push(s.sessionId);
    return undefined;
  };
  ideMessenger.responseHandlers["history/saveDelta"] = async (d: any) => {
    saves.push(d.sessionId);
    return { rev: null };
  };
  const post = vi.spyOn(ideMessenger, "post");
  await renderWithProviders(<div />, { store, mockIdeMessenger: ideMessenger });
  // A is shown (the empty session the window started with is replaced, which
  // closes it), then parked while B is shown
  await act(async () => {
    store.dispatch(newSession(sessionWithCall("A", "call-A")));
  });
  post.mockClear();
  await act(async () => {
    store.dispatch(switchSession({ load: sessionWithCall("B", "call-B") }));
  });
  expect(store.getState().session.id).toBe("B");
  expect(store.getState().runtimes.parked["A"]).toBeDefined();
  return { store, ideMessenger, post, saves };
}

describe("host messages and saves with a parked session", () => {
  beforeEach(() => vi.restoreAllMocks());

  it("an apply update for a parked session's call lands there, not in the shown one", async () => {
    const { store } = await setup();
    await act(async () => {
      hostSends("updateApplyState", {
        streamId: "stream-A",
        toolCallId: "call-A",
        status: "streaming",
        filepath: "a.ts",
      });
    });
    await waitFor(() =>
      expect(
        selectRuntime(store.getState(), "A")?.codeBlockApplyStates.states.map(
          (s) => s.streamId,
        ),
      ).toEqual(["stream-A"]),
    );
    expect(store.getState().session.codeBlockApplyStates.states).toEqual([]);

    await act(async () => {
      hostSends("updateApplyState", {
        streamId: "stream-B",
        toolCallId: "call-B",
        status: "streaming",
      });
    });
    await waitFor(() =>
      expect(
        store
          .getState()
          .session.codeBlockApplyStates.states.map((s) => s.streamId),
      ).toEqual(["stream-B"]),
    );
    expect(
      selectRuntime(store.getState(), "A")?.codeBlockApplyStates.states.map(
        (s) => s.streamId,
      ),
    ).toEqual(["stream-A"]);
  });

  it("a closed apply for a parked session's call finishes the call and continues the turn in that session", async () => {
    const { store, ideMessenger } = await setup();
    await act(async () => {
      addAndSelectMockLlm(store, ideMessenger);
    });
    ideMessenger.responseHandlers["llm/compileChat"] = async (data: any) => ({
      compiledChatMessages: data.messages,
      didPrune: false,
      contextPercentage: 0.1,
    });
    const requests: ChatMessage[][] = [];
    const after = ideMessenger.scriptStream(
      (msg) => {
        requests.push(msg.messages);
        return true;
      },
      [{ role: "assistant", content: "continued-in-A" }],
    );
    after.release();
    const shownBefore = store.getState().session.history;

    await act(async () => {
      hostSends("updateApplyState", {
        streamId: "stream-A",
        toolCallId: "call-A",
        status: "closed",
        filepath: "a.ts",
      });
    });
    await waitFor(() => expect(after.started()).toBe(true));
    await waitFor(() => {
      const a = selectRuntime(store.getState(), "A")!;
      expect(a.isStreaming).toBe(false);
      expect(a.history.at(-1)?.message.content).toBe("continued-in-A");
    });
    const a = selectRuntime(store.getState(), "A")!;
    // (Loading A marked its running call interrupted, so its result is that)
    expect(
      a.history.some(
        (i) => i.message.role === "tool" && i.message.toolCallId === "call-A",
      ),
    ).toBe(true);
    // The request after the tools was A's: A's reply and its tool's result
    // (sent as text here, as the test config offers no tools)
    expect(requests).toHaveLength(1);
    const sent = JSON.stringify(requests[0]);
    expect(sent).toContain("editing");
    expect(sent).toContain("Tool output for edit_existing_file");
    // B, on screen, did not move
    expect(store.getState().session.id).toBe("B");
    expect(store.getState().session.history).toBe(shownBefore);
    expect(store.getState().session.isStreaming).toBe(false);
  });

  it("a parked session's partial tool output lands in its call, with no chat mounted", async () => {
    const { store } = await setup();
    const shownBefore = store.getState().session.history;
    const items = [
      { name: "out", description: "out", content: "partial-for-A" },
    ];
    hostSends("toolCallPartialOutput", {
      toolCallId: "call-A",
      contextItems: items,
    });
    await waitFor(() =>
      expect(
        selectRuntime(store.getState(), "A")?.history[0].toolCallStates?.[0]
          .output,
      ).toEqual(items),
    );
    expect(store.getState().session.history).toBe(shownBefore);

    // The shown session's own call still gets its own output
    hostSends("toolCallPartialOutput", {
      toolCallId: "call-B",
      contextItems: [{ ...items[0], content: "partial-for-B" }],
    });
    await waitFor(() =>
      expect(
        store.getState().session.history[0].toolCallStates?.[0].output?.[0]
          .content,
      ).toBe("partial-for-B"),
    );
    expect(
      selectRuntime(store.getState(), "A")?.history[0].toolCallStates?.[0]
        .output,
    ).toEqual(items);
  });

  it("web/closeSession is not posted for a parked id, and is when it closes", async () => {
    const { store, post } = await setup();
    const closes = () =>
      post.mock.calls
        .filter((c) => c[0] === "web/closeSession")
        .map((c) => c[1]);
    // A was parked when B was shown
    expect(closes()).toEqual([]);

    await act(async () => {
      store.dispatch(closeRuntime("A", "test") as never);
    });
    await waitFor(() => expect(closes()).toEqual([{ sessionId: "A" }]));
  });

  it("a parked session's queue is saved with it", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const { store, saves } = await setup();
      await act(async () => {
        store.dispatch(
          withSession("A", (dispatch) => {
            dispatch(
              enqueueMessage({
                editorState: { type: "doc", content: [] },
                modifiers: { useCodebase: false, noContext: true },
              }),
            );
          }) as never,
        );
      });
      expect(selectRuntime(store.getState(), "A")?.queuedMessages).toHaveLength(
        1,
      );
      expect(store.getState().session.queuedMessages).toHaveLength(0);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(QUEUE_SAVE_DELAY_MS + 50);
      });
      await waitFor(() => expect(saves).toContain("A"));
      expect(saves).not.toContain("B");
    } finally {
      vi.useRealTimers();
    }
  });
});
