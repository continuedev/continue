import { createAsyncThunk } from "@reduxjs/toolkit";
import type { ChatMessage, Session, ToolStatus } from "core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MockIdeMessenger } from "../../context/MockIdeMessenger";
import {
  answerInterruptConfirm,
  askToStopResponse,
} from "../thunks/interruptConfirm";
import { pinToShown } from "../thunks/sendSessionInput";
import { streamResponseAfterToolCall } from "../thunks/streamResponseAfterToolCall";
import {
  newSession,
  setToolCallCalling,
  streamUpdate,
} from "../slices/sessionSlice";
import { setupStore } from "../store";
import { switchSession } from "./runtimesSlice";
import { selectRuntime, withSession } from "./scope";

/*
 * Tool rounds, Stop and streamed fragments with one session on screen and
 * another parked: each acts on its own session only.
 */

/** For each request: the session it was for and the tool results it held. */
let requests: { sessionId: string; results: string[] }[] = [];
vi.mock("../thunks/streamNormalInput", () => ({
  streamNormalInput: createAsyncThunk(
    "chat/streamNormalInput",
    async (_arg: unknown, { getState }) => {
      const { session } = getState() as {
        session: { id: string; history: any[] };
      };
      requests.push({
        sessionId: session.id,
        results: session.history
          .filter((item) => item.message.role === "tool")
          .map((item) => item.message.toolCallId),
      });
    },
  ),
}));

afterEach(() => {
  requests = [];
});

const loaded = (id: string, callIds: string[], status: ToolStatus): Session => {
  const calls = callIds.map((callId) => ({
    id: callId,
    type: "function" as const,
    function: { name: "create_new_file", arguments: "{}" },
  }));
  return {
    sessionId: id,
    title: id,
    workspaceDirectory: "",
    history: [
      {
        message: { role: "user", content: "go" },
        contextItems: [],
      },
      {
        message: {
          role: "assistant",
          content: "",
          toolCalls: calls,
        },
        contextItems: [],
        toolCallStates: calls.map((toolCall) => ({
          toolCallId: toolCall.id,
          toolCall,
          status,
          parsedArgs: {},
          output: [{ name: "Result", description: "", content: toolCall.id }],
        })),
      },
    ],
  };
};

/** A is loaded and then parked behind B */
function parked(a: Session, b: Session) {
  const ideMessenger = new MockIdeMessenger();
  const cancelled: string[] = [];
  ideMessenger.responseHandlers["history/save"] = async () => undefined;
  ideMessenger.responseHandlers["history/saveDelta"] = async () => ({
    rev: null,
  });
  ideMessenger.responseHandlers["tools/cancel"] = (async (data: {
    toolCallId: string;
  }) => {
    cancelled.push(data.toolCallId);
  }) as never;
  const store = setupStore({ ideMessenger });
  store.dispatch(newSession(a));
  const switchToB = () => store.dispatch(switchSession({ load: b }));
  return { store, cancelled, switchToB };
}

const statuses = (
  store: ReturnType<typeof setupStore>,
  sessionId: string,
): string[] =>
  selectRuntime(store.getState(), sessionId)!.history.flatMap((item) =>
    (item.toolCallStates ?? []).map((s) => s.status),
  );

describe("one request per tool round, in a parked session", () => {
  it("sends one request for that session, after both results are written there", async () => {
    const { store, switchToB } = parked(
      loaded("A", ["a1", "a2"], "done"),
      loaded("B", ["b1"], "done"),
    );
    switchToB();
    const shown = store.getState().session;

    await Promise.all(
      ["a1", "a2"].map((toolCallId) =>
        store.dispatch(
          withSession(
            "A",
            streamResponseAfterToolCall({ toolCallId }),
          ) as never,
        ),
      ),
    );

    expect(requests).toEqual([{ sessionId: "A", results: ["a1", "a2"] }]);
    expect(store.getState().session.history).toBe(shown.history);
  });
});

describe("Stop while a tool runs, asked in one session and answered in another", () => {
  it("ends the tool of the session it was asked in, and leaves the other's running", async () => {
    const { store, cancelled, switchToB } = parked(
      loaded("A", ["a1"], "generated"),
      loaded("B", ["b1"], "generated"),
    );
    store.dispatch(setToolCallCalling({ toolCallId: "a1" }));

    const stopped = store.dispatch(pinToShown(askToStopResponse()) as never);
    switchToB();
    store.dispatch(setToolCallCalling({ toolCallId: "b1" }));
    const question = store.getState().ui.interruptConfirm!;
    expect(question.action).toBe("stopRunning");
    await store.dispatch(
      answerInterruptConfirm({ id: question.id, confirmed: true }),
    );
    await stopped;

    expect(statuses(store, "A")).toEqual(["canceled"]);
    expect(statuses(store, "B")).toEqual(["calling"]);
    expect(cancelled).toEqual(["a1"]);
  });
});

describe("a call fragment for a parked session", () => {
  it("rejoins its call there, across a tool result written in between", () => {
    const { store, switchToB } = parked(
      {
        ...loaded("A", [], "done"),
        history: [
          {
            message: { role: "user", content: "go" },
            contextItems: [],
          },
        ],
      },
      loaded("B", ["b1"], "done"),
    );
    const chunk = (message: ChatMessage) =>
      store.dispatch(
        withSession("A", (dispatch) =>
          dispatch(streamUpdate([message])),
        ) as never,
      );
    const piece = (name: string | undefined, args: string): ChatMessage => ({
      role: "assistant",
      content: "",
      toolCalls: [
        { id: "run", type: "function", function: { name, arguments: args } },
      ],
    });
    chunk(piece("run_terminal_command", '{"command":'));
    switchToB();
    const shown = store.getState().session;
    chunk({ role: "tool", content: "done", toolCallId: "other" });
    chunk(piece(undefined, ' "x"}'));

    const calls = selectRuntime(store.getState(), "A")!.history.flatMap(
      (item) => item.toolCallStates ?? [],
    );
    expect(calls.map((c) => c.toolCall.function)).toEqual([
      { name: "run_terminal_command", arguments: '{"command": "x"}' },
    ]);
    expect(store.getState().session.history).toBe(shown.history);
  });
});
