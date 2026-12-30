import type { JSONContent } from "@tiptap/core";
import type { ChatMessage, InputModifiers } from "core";
import { act, configure, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { copyOf } from "core/util";
import { MockIdeMessenger } from "../../../context/MockIdeMessenger";
import {
  isPaused,
  mayStartRequest,
  pauseSession,
  reachPause,
  resumeSession,
} from "../../../redux/sessions/runControl";
import { switchSession } from "../../../redux/sessions/runtimesSlice";
import { selectRuntime, withSession } from "../../../redux/sessions/scope";
import { setConfigResult } from "../../../redux/slices/configSlice";
import {
  enqueueMessage,
  newSession,
  requestQueuedMessagesSend,
  startPreparing,
} from "../../../redux/slices/sessionSlice";
import { setupStore } from "../../../redux/store";
import { callToolById } from "../../../redux/thunks/callToolById";
import { cancelStream } from "../../../redux/thunks/cancelStream";
import { streamResponseThunk } from "../../../redux/thunks/streamResponse";

vi.mock("../../../redux/util/getBaseSystemMessage", () => ({
  getBaseSystemMessage: vi.fn(() => "You are a helpful assistant."),
}));

vi.mock(
  "../../../components/mainInput/TipTapEditor/utils/resolveEditorContent",
  () => ({ resolveEditorContent: vi.fn() }),
);
import { resolveEditorContent } from "../../../components/mainInput/TipTapEditor/utils/resolveEditorContent";

/*
 * Pause and Resume (plans/design/session-runtime.md, 4.2), at store level:
 * a paused session finishes what is in flight, stops before the next model
 * request, and Resume sends exactly one.
 */

// The machine running these can be slow; waiting longer costs nothing when it is not
configure({ asyncUtilTimeout: 10000 });
vi.setConfig({ testTimeout: 30000 });

const modifiers: InputModifiers = { useCodebase: false, noContext: true };

const READ_FILE_CALL: ChatMessage[] = [
  {
    role: "assistant",
    content: "",
    toolCalls: [
      {
        id: "tool-call-1",
        type: "function",
        function: { name: "read_file", arguments: '{"filepath": "test.js"}' },
      },
    ],
  },
];
const DONE: ChatMessage[] = [{ role: "assistant", content: "all done" }];

function editorStateOf(text: string): JSONContent {
  return {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  };
}

function setup() {
  const ideMessenger = new MockIdeMessenger();
  const store = setupStore({ ideMessenger });
  // Every store starts from one shared initial state, whose abort controller a
  // Stop in an earlier test may have fired: start from a session of its own
  store.dispatch(newSession());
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
  // A tool call that stays running until the test lets it finish
  let releaseTool: () => void = () => {};
  let toolStarted: () => void = () => {};
  const started = new Promise<void>((r) => (toolStarted = r));
  ideMessenger.responseHandlers["tools/call"] = async () => {
    toolStarted();
    await new Promise<void>((release) => (releaseTool = release));
    return {
      contextItems: [
        { name: "test.js", description: "test.js", content: "contents" },
      ],
    };
  };
  const streamChat = vi.spyOn(ideMessenger, "llmStreamChat");
  const id = store.getState().session.id;
  return {
    store,
    ideMessenger,
    streamChat,
    id,
    toolStarted: started,
    releaseTool: () => releaseTool(),
  };
}

type Setup = ReturnType<typeof setup>;

const run = (s: Setup) => selectRuntime(s.store.getState(), s.id)!.run;
const runtime = (s: Setup) => selectRuntime(s.store.getState(), s.id)!;
const toolStatus = (s: Setup) =>
  runtime(s)
    .history.flatMap((h) => h.toolCallStates ?? [])
    .find((tc) => tc.toolCallId === "tool-call-1")?.status;
const toolMessages = (s: Setup) =>
  runtime(s).history.filter((h) => h.message.role === "tool");

function send(s: Setup, text: string) {
  void s.store.dispatch(
    withSession(
      s.id,
      streamResponseThunk({
        editorState: editorStateOf(text),
        modifiers,
      }) as never,
    ) as never,
  );
}

const approve = (s: Setup) =>
  void s.store.dispatch(
    withSession(s.id, callToolById({ toolCallId: "tool-call-1" })) as never,
  );

const pause = (s: Setup) =>
  act(async () => {
    s.store.dispatch(withSession(s.id, (d) => d(pauseSession())) as never);
  });

const resume = (s: Setup) =>
  act(async () => {
    await s.store.dispatch(withSession(s.id, resumeSession()) as never);
  });

const settle = () => new Promise((r) => setTimeout(r, 200));

/** A turn whose model asked for one tool call, approved and now running */
async function toolRunning(s: Setup) {
  s.ideMessenger.chatResponse = READ_FILE_CALL;
  send(s, "read it");
  await waitFor(() => expect(toolStatus(s)).toBe("generated"));
  approve(s);
  await s.toolStarted;
  expect(toolStatus(s)).toBe("calling");
}

/** A session held after its tool round, one request sent so far */
async function pausedAfterTools() {
  const s = setup();
  await toolRunning(s);
  await pause(s);
  await act(async () => {
    s.releaseTool();
    await settle();
  });
  await waitFor(() => expect(run(s)?.resumeAs).toBe("after-tools"));
  await waitFor(() => expect(runtime(s).isStreaming).toBe(false));
  expect(s.streamChat).toHaveBeenCalledTimes(1);
  return s;
}

/** Queues a message typed while the agent works */
const queue = (s: Setup, text: string) =>
  s.store.dispatch(
    withSession(s.id, (d) =>
      d(enqueueMessage({ editorState: editorStateOf(text), modifiers })),
    ) as never,
  );

describe("Pause and Resume", () => {
  beforeEach(() => {
    vi.mocked(resolveEditorContent).mockReset();
  });

  it("pause during a tool call: the call finishes, no second request; Resume sends exactly one", async () => {
    const s = setup();
    await toolRunning(s);

    await pause(s);
    expect(run(s)?.pauseRequested).toBe(true);
    expect(run(s)?.pausedAt).toBeUndefined();
    expect(mayStartRequest(runtime(s))).toBe(false);

    await act(async () => {
      s.releaseTool();
      await settle();
    });

    // The tool finished and its result is recorded, but nothing was sent on
    await waitFor(() => expect(toolStatus(s)).toBe("done"));
    expect(toolMessages(s)).toHaveLength(1);
    expect(s.streamChat).toHaveBeenCalledTimes(1);
    expect(run(s)?.pausedAt).toBeTypeOf("number");
    expect(run(s)?.pauseRequested).toBeUndefined();
    expect(run(s)?.resumeAs).toBe("after-tools");
    expect(runtime(s).isStreaming).toBe(false);

    s.ideMessenger.chatResponse = DONE;
    await resume(s);
    await waitFor(() => expect(s.streamChat).toHaveBeenCalledTimes(2));
    await settle();
    expect(s.streamChat).toHaveBeenCalledTimes(2);
    expect(runtime(s).history.at(-1)?.message.content).toBe("all done");
    expect(isPaused(runtime(s))).toBe(false);
    expect(runtime(s).isStreaming).toBe(false);

    // A second Resume has nothing to do
    await resume(s);
    await settle();
    expect(s.streamChat).toHaveBeenCalledTimes(2);
  });

  it("pause while text streams: the stream completes and nothing continues", async () => {
    const s = setup();
    const held = s.ideMessenger.scriptStream(
      () => true,
      [
        { role: "assistant", content: "part one " },
        { role: "assistant", content: "part two" },
      ],
    );
    send(s, "talk");
    await waitFor(() => expect(held.started()).toBe(true));
    expect(runtime(s).isStreaming).toBe(true);
    // A message queued meanwhile must not go out while paused
    s.store.dispatch(
      withSession(s.id, (d) =>
        d(
          enqueueMessage({
            editorState: editorStateOf("later"),
            modifiers,
          } as never),
        ),
      ) as never,
    );

    await pause(s);
    expect(run(s)?.pausedAt).toBeUndefined();
    await act(async () => {
      held.release();
      await settle();
    });

    await waitFor(() => expect(runtime(s).isStreaming).toBe(false));
    expect(runtime(s).history.at(-1)?.message.content).toBe(
      "part one part two",
    );
    expect(s.streamChat).toHaveBeenCalledTimes(1);
    // The turn ended by itself: the pause is reached at its end
    expect(run(s)?.pausedAt).toBeTypeOf("number");
    expect(run(s)?.resumeAs).toBeUndefined();
    expect(runtime(s).isQueueSendRequested).toBe(false);
    expect(runtime(s).queuedMessages).toHaveLength(1);

    // Resume has nothing to continue; the queue is asked to go
    await resume(s);
    expect(isPaused(runtime(s))).toBe(false);
    expect(runtime(s).isQueueSendRequested).toBe(true);
    expect(s.streamChat).toHaveBeenCalledTimes(1);
  });

  it("pause while a call waits for approval takes effect at once; approving runs the call and the request after it waits", async () => {
    const s = setup();
    s.ideMessenger.chatResponse = READ_FILE_CALL;
    send(s, "read it");
    await waitFor(() => expect(toolStatus(s)).toBe("generated"));
    await waitFor(() => expect(runtime(s).isStreaming).toBe(false));

    await pause(s);
    expect(run(s)?.pausedAt).toBeTypeOf("number");
    expect(toolStatus(s)).toBe("generated");

    // The person approves: that is their act, so the tool runs
    approve(s);
    await s.toolStarted;
    await act(async () => {
      s.releaseTool();
      await settle();
    });
    await waitFor(() => expect(toolStatus(s)).toBe("done"));
    expect(toolMessages(s)).toHaveLength(1);
    expect(s.streamChat).toHaveBeenCalledTimes(1);
    expect(run(s)?.resumeAs).toBe("after-tools");

    s.ideMessenger.chatResponse = DONE;
    await resume(s);
    await waitFor(() => expect(s.streamChat).toHaveBeenCalledTimes(2));
    await settle();
    expect(s.streamChat).toHaveBeenCalledTimes(2);
  });

  it("Resume while a call approved under the pause still runs only lifts the pause; the call's own continuation sends the one request", async () => {
    const s = setup();
    s.ideMessenger.chatResponse = READ_FILE_CALL;
    send(s, "read it");
    await waitFor(() => expect(toolStatus(s)).toBe("generated"));
    await waitFor(() => expect(runtime(s).isStreaming).toBe(false));
    await pause(s);
    expect(run(s)?.pausedAt).toBeTypeOf("number");
    approve(s);
    await s.toolStarted;
    expect(toolStatus(s)).toBe("calling");

    queue(s, "later");

    s.ideMessenger.chatResponse = DONE;
    await resume(s);
    expect(isPaused(runtime(s))).toBe(false);
    // Nothing was started beside the running call
    expect(runtime(s).isQueueSendRequested).toBe(false);
    expect(s.streamChat).toHaveBeenCalledTimes(1);

    await act(async () => {
      s.releaseTool();
      await settle();
    });
    await waitFor(() => expect(s.streamChat).toHaveBeenCalledTimes(2));
    await settle();
    expect(s.streamChat).toHaveBeenCalledTimes(2);
    expect(runtime(s).history.at(-1)?.message.content).toBe("all done");
    expect(runtime(s).isStreaming).toBe(false);
  });

  it("Resume before the pause is reached, while the tool runs, does not ask for the queue send mid-turn", async () => {
    const s = setup();
    await toolRunning(s);
    queue(s, "later");
    await pause(s);
    expect(run(s)?.pausedAt).toBeUndefined();

    await resume(s);
    expect(isPaused(runtime(s))).toBe(false);
    expect(toolStatus(s)).toBe("calling");
    expect(runtime(s).isQueueSendRequested).toBe(false);

    s.ideMessenger.chatResponse = DONE;
    await act(async () => {
      s.releaseTool();
      await settle();
    });
    await waitFor(() => expect(s.streamChat).toHaveBeenCalledTimes(2));
    // The turn's own end asks for it
    await waitFor(() => expect(runtime(s).isQueueSendRequested).toBe(true));
  });

  it("Resume marks the turn busy before it lifts the pause", async () => {
    const s = await pausedAfterTools();
    s.ideMessenger.chatResponse = DONE;
    const idle: boolean[] = [];
    const stop = s.store.subscribe(() => {
      const rt = runtime(s);
      if (!isPaused(rt) && s.streamChat.mock.calls.length === 1) {
        idle.push(!rt.isStreaming);
      }
    });
    await resume(s);
    stop();
    expect(idle.length).toBeGreaterThan(0);
    expect(idle).not.toContain(true);
  });

  it("Resume while the person's own message is being prepared adds no request beside it", async () => {
    const s = await pausedAfterTools();
    s.ideMessenger.chatResponse = DONE;
    await act(async () => {
      s.store.dispatch(withSession(s.id, (d) => d(startPreparing())) as never);
    });
    await resume(s);
    await settle();
    expect(isPaused(runtime(s))).toBe(false);
    expect(runtime(s).isStreaming).toBe(false);
    expect(s.streamChat).toHaveBeenCalledTimes(1);
  });

  it("a continuation that throws leaves the session inactive", async () => {
    const s = await pausedAfterTools();
    s.ideMessenger.responseHandlers["llm/compileChat"] = async () => {
      throw new Error("the request could not be built");
    };
    await resume(s);
    await settle();
    expect(s.streamChat).toHaveBeenCalledTimes(1);
    expect(isPaused(runtime(s))).toBe(false);
    expect(runtime(s).isStreaming).toBe(false);
  });

  it("Resume after tools with no tool round left in the history leaves the session inactive", async () => {
    const s = setup();
    await act(async () => {
      s.store.dispatch(
        withSession(s.id, (d) =>
          d(reachPause({ at: 1, resumeAs: "after-tools" })),
        ) as never,
      );
    });
    await resume(s);
    await settle();
    expect(s.streamChat).not.toHaveBeenCalled();
    expect(isPaused(runtime(s))).toBe(false);
    expect(runtime(s).isStreaming).toBe(false);
  });

  it("Resume while a call still waits for approval does not send the queue, which would cancel the call", async () => {
    const s = setup();
    s.ideMessenger.chatResponse = READ_FILE_CALL;
    send(s, "read it");
    await waitFor(() => expect(toolStatus(s)).toBe("generated"));
    await waitFor(() => expect(runtime(s).isStreaming).toBe(false));
    queue(s, "later");
    await pause(s);
    await resume(s);
    expect(isPaused(runtime(s))).toBe(false);
    expect(toolStatus(s)).toBe("generated");
    expect(runtime(s).isQueueSendRequested).toBe(false);
  });

  it("Resume after the person's own message was answered under the pause sends nothing more", async () => {
    const s = await pausedAfterTools();
    s.ideMessenger.chatResponse = DONE;
    send(s, "something else");
    await waitFor(() => expect(s.streamChat).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(runtime(s).isStreaming).toBe(false));
    expect(isPaused(runtime(s))).toBe(true);

    await resume(s);
    await settle();
    expect(isPaused(runtime(s))).toBe(false);
    expect(runtime(s).isStreaming).toBe(false);
    expect(s.streamChat).toHaveBeenCalledTimes(2);
  });

  it("Resume with nothing paused is a no-op", async () => {
    const s = setup();
    s.ideMessenger.chatResponse = DONE;
    send(s, "hello");
    await waitFor(() => expect(runtime(s).history.length).toBe(2));
    await waitFor(() => expect(runtime(s).isStreaming).toBe(false));
    const before = runtime(s);
    await resume(s);
    await settle();
    expect(s.streamChat).toHaveBeenCalledTimes(1);
    expect(runtime(s)).toBe(before);
  });

  it("a second Pause is a no-op", async () => {
    const s = setup();
    await toolRunning(s);
    await pause(s);
    const first = run(s);
    await pause(s);
    expect(run(s)).toBe(first);

    await act(async () => {
      s.releaseTool();
      await settle();
    });
    await waitFor(() => expect(run(s)?.pausedAt).toBeTypeOf("number"));
    const reached = run(s);
    await pause(s);
    expect(run(s)).toBe(reached);
  });

  it("Stop while paused clears the pause and sends nothing", async () => {
    const s = setup();
    await toolRunning(s);
    await pause(s);
    await act(async () => {
      s.releaseTool();
      await settle();
    });
    await waitFor(() => expect(run(s)?.pausedAt).toBeTypeOf("number"));

    await act(async () => {
      await s.store.dispatch(withSession(s.id, cancelStream()) as never);
    });
    expect(isPaused(runtime(s))).toBe(false);
    expect(run(s)?.resumeAs).toBeUndefined();
    expect(s.streamChat).toHaveBeenCalledTimes(1);

    // Resume after Stop is a no-op too
    await resume(s);
    await settle();
    expect(s.streamChat).toHaveBeenCalledTimes(1);
  });

  it("Stop with a pause requested but not reached clears it", async () => {
    const s = setup();
    await toolRunning(s);
    await pause(s);
    await act(async () => {
      await s.store.dispatch(withSession(s.id, cancelStream()) as never);
    });
    expect(isPaused(runtime(s))).toBe(false);
    await act(async () => {
      s.releaseTool();
      await settle();
    });
    // Stop's own rule: the result is kept, the agent does not continue
    expect(s.streamChat).toHaveBeenCalledTimes(1);
  });

  it("the retry after an empty reply is a request, so a pause holds it", async () => {
    const s = setup();
    await toolRunning(s);
    // The request that follows the tool result is held; it will answer nothing
    const second = s.ideMessenger.scriptStream(
      // The tool result goes out merged into a user turn after the assistant's
      (msg) => msg.messages.length >= 4,
      [{ role: "assistant", content: "" }],
    );
    await act(async () => {
      s.releaseTool();
    });
    await waitFor(() => expect(second.started()).toBe(true));
    expect(s.streamChat).toHaveBeenCalledTimes(2);

    await pause(s);
    await act(async () => {
      second.release();
      await settle();
    });
    await waitFor(() => expect(runtime(s).isStreaming).toBe(false));
    // The retry did not go out
    expect(s.streamChat).toHaveBeenCalledTimes(2);
    expect(run(s)?.pausedAt).toBeTypeOf("number");
    expect(run(s)?.resumeAs).toBe("request");

    s.ideMessenger.chatResponse = DONE;
    await resume(s);
    await waitFor(() => expect(s.streamChat).toHaveBeenCalledTimes(3));
    await settle();
    expect(s.streamChat).toHaveBeenCalledTimes(3);
    expect(runtime(s).history.at(-1)?.message.content).toBe("all done");
  });

  it("pauses a parked session through its scope and leaves the shown one alone", async () => {
    const s = setup();
    await toolRunning(s);
    await act(async () => {
      s.store.dispatch(switchSession({}));
    });
    const shown = s.store.getState().session.id;
    expect(shown).not.toBe(s.id);

    await pause(s);
    expect(s.store.getState().runtimes.parked[s.id].run?.pauseRequested).toBe(
      true,
    );
    expect(s.store.getState().session.run).toBeUndefined();

    await act(async () => {
      s.releaseTool();
      await settle();
    });
    await waitFor(() => expect(run(s)?.pausedAt).toBeTypeOf("number"));
    expect(s.streamChat).toHaveBeenCalledTimes(1);
    expect(s.store.getState().session.run).toBeUndefined();
    expect(mayStartRequest(s.store.getState().session)).toBe(true);
  });

  it("the queue send is held while paused and the predicate says so", async () => {
    const s = setup();
    await pause(s);
    expect(isPaused(runtime(s))).toBe(true);
    s.store.dispatch(
      withSession(s.id, (d) =>
        d(
          enqueueMessage({
            editorState: editorStateOf("later"),
            modifiers,
          } as never),
        ),
      ) as never,
    );
    s.store.dispatch(
      withSession(s.id, (d) => d(requestQueuedMessagesSend())) as never,
    );
    expect(runtime(s).isQueueSendRequested).toBe(false);
  });
});
