import { createAsyncThunk } from "@reduxjs/toolkit";
import type { ModelDescription, Session } from "core";
import type { EndedCommand } from "core/util/backgroundNotice";
import { isBoundaryReport } from "core/util/boundaryReports";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MockIdeMessenger } from "../../context/MockIdeMessenger";
import { EMPTY_CONFIG, updateConfig } from "../slices/configSlice";
import { newSession } from "../slices/sessionSlice";
import { setupStore } from "../store";
import { deliverBackgroundReports } from "../thunks/backgroundReports";
import { pinToShown } from "../thunks/sendSessionInput";
import { tellAgentOfCommands } from "../thunks/tellAgentOfCommands";
import { switchSession } from "./runtimesSlice";
import { selectRuntime, withSession } from "./scope";

/*
 * A background command's ending is told to the session that started the
 * command, shown or parked, and never to the session that is on screen
 * instead.
 */

/** The session each request was for. */
let requests: string[] = [];
vi.mock("../thunks/streamNormalInput", () => ({
  streamNormalInput: createAsyncThunk(
    "chat/streamNormalInput",
    async (_arg: unknown, { getState }) => {
      requests.push((getState() as { session: { id: string } }).session.id);
    },
  ),
}));

afterEach(() => {
  requests = [];
});

/** A session whose agent ran one command, `callId`, and answered `answer`. */
const loaded = (id: string, callId: string, answer?: string): Session => {
  const toolCall = {
    id: callId,
    type: "function" as const,
    function: { name: "run_terminal_command", arguments: "{}" },
  };
  return {
    sessionId: id,
    title: id,
    workspaceDirectory: "",
    history: [
      { message: { role: "user", content: "go" }, contextItems: [] },
      {
        message: { role: "assistant", content: "", toolCalls: [toolCall] },
        contextItems: [],
        toolCallStates: [
          { toolCallId: callId, toolCall, status: "done", parsedArgs: {} },
        ],
      },
      {
        message: { role: "tool", toolCallId: callId, content: "started" },
        contextItems: [],
      },
      ...(answer
        ? [
            {
              message: { role: "assistant" as const, content: answer },
              contextItems: [],
            },
          ]
        : []),
    ],
  } as Session;
};

const ended = (key: string): EndedCommand => ({
  key,
  id: `cmd-${key}`,
  command: "npm test",
  kind: "exited",
  exitCode: 1,
  ranMs: 5000,
  tail: ["1 failed"],
  moreLines: 0,
  readWith: "read_command_output",
});

const MODEL: ModelDescription = {
  model: "mock",
  provider: "mock",
  title: "Mock LLM",
  underlyingProviderName: "mock",
};

function setup(a: Session) {
  const ideMessenger = new MockIdeMessenger();
  ideMessenger.responseHandlers["history/save"] = async () => undefined;
  ideMessenger.responseHandlers["history/saveDelta"] = async () => ({
    rev: null,
  });
  /** The sessions core was asked about, and what releases its answer. */
  const asked: string[] = [];
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  let hold = false;
  ideMessenger.responseHandlers["commands/endNotices"] = (async (data: {
    sessionId: string;
    toolCallIds: string[];
  }) => {
    asked.push(data.sessionId);
    if (hold) await held;
    return { ended: data.toolCallIds.map(ended), known: data.toolCallIds };
  }) as never;
  const store = setupStore({ ideMessenger });
  store.dispatch(
    updateConfig({
      ...EMPTY_CONFIG,
      modelsByRole: { ...EMPTY_CONFIG.modelsByRole, chat: [MODEL] },
      selectedModelByRole: { ...EMPTY_CONFIG.selectedModelByRole, chat: MODEL },
    }),
  );
  store.dispatch(newSession(a));
  return {
    store,
    ideMessenger,
    asked,
    holdAnswer: () => (hold = true),
    release,
  };
}

const reportsIn = (store: ReturnType<typeof setupStore>, id: string) =>
  selectRuntime(store.getState(), id)!.history.filter((item) =>
    isBoundaryReport(item.message),
  );

describe("a background command's report with two sessions", () => {
  it("is added to the parked session that ran the command, not the shown one", async () => {
    const { store, asked } = setup(loaded("A", "a1"));
    store.dispatch(switchSession({ load: loaded("B", "b1", "done") }));
    const shown = store.getState().session;

    const added = await store.dispatch(
      withSession("A", (dispatch, getState, extra) =>
        deliverBackgroundReports(getState, dispatch, extra.ideMessenger),
      ),
    );

    expect(added).toBe(true);
    expect(asked).toEqual(["A"]);
    expect(reportsIn(store, "A")).toHaveLength(1);
    expect(store.getState().session.id).toBe("B");
    expect(store.getState().session.history).toBe(shown.history);
  });

  it("'Tell the agent' stays with its session when the person switches while core answers", async () => {
    const { store, asked, holdAnswer, release } = setup(
      loaded("A", "a1", "it runs in the background"),
    );
    holdAnswer();

    const told = store.dispatch(pinToShown(tellAgentOfCommands()) as never);
    await vi.waitFor(() => expect(asked).toEqual(["A"]));
    store.dispatch(switchSession({ load: loaded("B", "b1", "done") }));
    const shown = store.getState().session;
    release();
    await told;

    expect(reportsIn(store, "A")).toHaveLength(1);
    expect(requests).toEqual(["A"]);
    expect(store.getState().session.id).toBe("B");
    expect(store.getState().session.history).toBe(shown.history);
  });

  it("with one session, the report and its turn are that session's", async () => {
    const { store } = setup(loaded("A", "a1", "it runs in the background"));

    await store.dispatch(pinToShown(tellAgentOfCommands()) as never);

    expect(reportsIn(store, "A")).toHaveLength(1);
    expect(requests).toEqual(["A"]);
    expect(store.getState().runtimes.parked).toEqual({});
  });
});
