import type { JSONContent } from "@tiptap/core";
import { configure, waitFor } from "@testing-library/react";
import type { ModelDescription, Session } from "core";
import { copyOf } from "core/util";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MockIdeMessenger } from "../../context/MockIdeMessenger";
import {
  registerSubagentRun,
  subagentServerSlots,
} from "../../util/subagents/registry";
import { acquireSubagentSlots } from "../../util/subagents/runSubagent";
import { scriptTurns } from "../../util/test/sessions";
import { setConfigResult } from "../slices/configSlice";
import { newSession } from "../slices/sessionSlice";
import { setupStore } from "../store";
import { streamResponseThunk } from "../thunks/streamResponse";
import {
  isPaused,
  pauseSession,
  requestPause,
  resumeSession,
} from "./runControl";
import { closeRuntime, runtimeClosed, switchSession } from "./runtimesSlice";
import { selectRuntime, withSession } from "./scope";
import { selectLiveStatus, selectQueuedAhead } from "./sessionView";
import { SLOT_ACTION_TYPES, requestSlots } from "./slots";
import { stopSession } from "./stopSession";

vi.mock("../util/getBaseSystemMessage", () => ({
  getBaseSystemMessage: vi.fn(() => "You are a helpful assistant."),
}));
vi.mock(
  "../../components/mainInput/TipTapEditor/utils/resolveEditorContent",
  () => ({ resolveEditorContent: vi.fn() }),
);
import { resolveEditorContent } from "../../components/mainInput/TipTapEditor/utils/resolveEditorContent";

/*
 * The request cap (plans/design/session-runtime.md, 4.4), through the thunks a
 * sent message runs. "S" is on screen; "A" to "D" are hidden.
 */

configure({ asyncUtilTimeout: 10_000 });
vi.setConfig({ testTimeout: 30_000 });

const HIDDEN = ["A", "B", "C", "D"];

const saved = (id: string, history: unknown[] = []): Session =>
  ({
    sessionId: id,
    title: `Chat ${id}`,
    workspaceDirectory: "",
    history: [
      { message: { id: "u", role: "user", content: "hi" }, contextItems: [] },
      {
        message: { id: "a", role: "assistant", content: "hello" },
        contextItems: [],
      },
      ...history,
    ],
  }) as unknown as Session;

const editorStateOf = (text: string): JSONContent => ({
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text }] }],
});

let servers = 0;

/** `slots`: the model is a local server that serves so many at once */
function setup({
  slots,
  hidden = HIDDEN,
}: { slots?: number; hidden?: string[] } = {}) {
  const ideMessenger = new MockIdeMessenger();
  const store = setupStore({ ideMessenger });
  store.dispatch(newSession());
  // One address for each test: the server slots are shared by the module
  const apiBase = slots ? `http://localhost:${9000 + ++servers}/v1` : undefined;
  const model = {
    model: "mock",
    provider: "mock",
    title: "Mock LLM",
    underlyingProviderName: "mock",
    ...(apiBase && { apiBase }),
  } as ModelDescription;
  const config = copyOf(store.getState().config.config);
  config.modelsByRole.chat = [model];
  config.selectedModelByRole.chat = model;
  store.dispatch(
    setConfigResult({ config, configLoadInterrupted: false, errors: [] }),
  );
  const asked = vi.fn(async () => slots);
  ideMessenger.responseHandlers["models/serverConcurrency"] = asked;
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
  for (const id of [...hidden, "S"]) {
    store.dispatch(switchSession({ load: saved(id) }));
  }
  const [S, A, B, C, D] = scriptTurns(
    ideMessenger,
    ["S", ...HIDDEN].map((id) => ({
      prompt: `ask-${id}`,
      reply: `reply-${id}`,
    })),
  );
  const sent = (id: string) =>
    void store.dispatch(
      withSession(
        id,
        streamResponseThunk({
          editorState: editorStateOf(`ask-${id}`),
          modifiers: { useCodebase: false, noContext: true },
        }) as never,
      ) as never,
    );
  const status = (id: string) => selectLiveStatus(store.getState(), id);
  const run = (id: string) => selectRuntime(store.getState(), id)?.run;
  const lastText = (id: string) =>
    selectRuntime(store.getState(), id)?.history.at(-1)?.message.content;
  const started = (stream: { started(): boolean }) =>
    waitFor(() => expect(stream.started()).toBe(true));
  const queued = (id: string) =>
    waitFor(() => expect(run(id)?.waitingForSlotSince).toBeDefined());
  const under = (id: string, thunk: unknown) =>
    store.dispatch(withSession(id, thunk as never) as never) as unknown;
  return {
    ideMessenger,
    store,
    model,
    apiBase,
    asked,
    streams: { S, A, B, C, D },
    slots: requestSlots(ideMessenger),
    send: sent,
    status,
    run,
    lastText,
    started,
    queued,
    under,
    ahead: (id: string) => selectQueuedAhead(store.getState(), id),
  };
}

const settle = () => new Promise((r) => setTimeout(r, 30));

/** A and B stream; C and D wait, in that order */
async function full() {
  const t = setup();
  t.send("A");
  await t.started(t.streams.A);
  t.send("B");
  await t.started(t.streams.B);
  t.send("C");
  await t.queued("C");
  t.send("D");
  await t.queued("D");
  return t;
}

beforeEach(() => {
  vi.mocked(resolveEditorContent).mockImplementation(async (args: any) => ({
    selectedContextItems: [],
    selectedCode: [],
    content: args.editorState.content[0].content[0].text as string,
    legacyCommandWithInput: undefined,
  }));
});

describe("one session", () => {
  it("does not wait and does not ask the server", async () => {
    const t = setup({ slots: 1, hidden: [] });
    // Its own subagent holds the only slot of the server
    const release = await subagentServerSlots(t.apiBase!, 1).acquire();
    const slot = t.slots.request({
      sessionId: "S",
      model: t.model,
      signal: new AbortController().signal,
      dispatch: t.store.dispatch,
      getState: t.store.getState,
      holdOnPause: true,
    });
    expect(slot.wait).toBeUndefined();
    slot.release();
    t.send("S");
    await t.started(t.streams.S);
    t.streams.S.release();
    await waitFor(() => expect(t.status("S")).toBe("done"));
    expect(t.asked).not.toHaveBeenCalled();
    expect(t.slots.inFlight).toBe(0);
    release();
  });
});

describe("the cap", () => {
  it("lets two hidden requests through; the rest wait in order, and the shown one never does", async () => {
    const t = await full();
    expect(t.streams.C.started()).toBe(false);
    expect([t.status("C"), t.ahead("C")]).toEqual(["queued", 0]);
    expect([t.status("D"), t.ahead("D")]).toEqual(["queued", 1]);
    expect(t.status("A")).toBe("working");
    expect(t.ahead("A")).toBeUndefined();

    t.send("S");
    await t.started(t.streams.S);
    expect(t.slots.inFlight).toBe(3);
    // The slot it leaves is not for a hidden session
    t.streams.S.release();
    await waitFor(() => expect(t.status("S")).toBe("done"));
    await settle();
    expect(t.streams.C.started()).toBe(false);

    t.streams.B.release();
    await t.started(t.streams.C);
    expect(t.streams.D.started()).toBe(false);
    expect(t.status("C")).toBe("working");
    expect([t.status("D"), t.ahead("D")]).toEqual(["queued", 0]);

    t.streams.A.release();
    await t.started(t.streams.D);
    t.streams.C.release();
    t.streams.D.release();
    await waitFor(() => {
      expect(t.lastText("C")).toBe("reply-C");
      expect(t.lastText("D")).toBe("reply-D");
      expect(t.slots.inFlight).toBe(0);
    });
  });

  it("showing a queued session lets it go at once, ahead of the others", async () => {
    const t = await full();
    t.store.dispatch(switchSession({ to: "D" }));
    await t.started(t.streams.D);
    expect(t.run("D")?.waitingForSlotSince).toBeUndefined();
    expect(t.streams.C.started()).toBe(false);
  });

  it("showing a running session frees its place for the next", async () => {
    const t = await full();
    t.store.dispatch(switchSession({ to: "A" }));
    await t.started(t.streams.C);
    expect(t.streams.D.started()).toBe(false);
  });

  it("a request that goes on after its session is left keeps new ones waiting", async () => {
    const t = setup();
    t.send("S");
    await t.started(t.streams.S);
    t.send("A");
    await t.started(t.streams.A);
    t.store.dispatch(switchSession({ to: "D" }));
    t.send("B");
    await t.queued("B");
    t.streams.S.release();
    await t.started(t.streams.B);
  });

  it("Stop gives up the place in the line, and frees a slot that is held", async () => {
    const t = await full();
    await t.under("C", stopSession());
    // Nothing was answered: the message goes back to the chat's input
    expect(t.status("C")).toBe("done");
    expect(selectRuntime(t.store.getState(), "C")).toMatchObject({
      isStreaming: false,
      mainEditorContentTrigger: editorStateOf("ask-C"),
    });
    expect(t.run("C")?.waitingForSlotSince).toBeUndefined();
    expect(t.ahead("D")).toBe(0);

    // The mock stream ends with its signal, as the real one does
    await t.under("A", stopSession());
    await t.started(t.streams.D);
    expect(t.streams.C.started()).toBe(false);
  });

  it("closing a session frees its slot or its place", async () => {
    const t = await full();
    t.store.dispatch(closeRuntime("C", "closed") as never);
    t.store.dispatch(closeRuntime("A", "closed") as never);
    await t.started(t.streams.D);
    await settle();
    expect(t.streams.C.started()).toBe(false);
    expect(t.slots.inFlight).toBe(2);
  });

  it("a request that fails frees its slot", async () => {
    const t = setup();
    let fail = () => {};
    const failed = new Promise<void>((resolve) => (fail = resolve));
    const original = t.ideMessenger.llmStreamChat.bind(t.ideMessenger);
    vi.spyOn(t.ideMessenger, "llmStreamChat").mockImplementation(
      (msg, signal) => {
        if (JSON.stringify(msg.messages).includes("ask-A")) {
          // eslint-disable-next-line require-yield
          return (async function* () {
            await failed;
            throw new Error("The server said no");
          })();
        }
        return original(msg, signal);
      },
    );
    t.send("B");
    await t.started(t.streams.B);
    t.send("A");
    await waitFor(() => expect(t.slots.inFlight).toBe(2));
    t.send("C");
    await t.queued("C");
    fail();
    await t.started(t.streams.C);
    // The message went back to the input, as after any failed first request
    expect(selectRuntime(t.store.getState(), "A")?.isStreaming).toBe(false);
    expect(t.slots.inFlight).toBe(2);
  });

  it("Pause while it waits holds it before the request; Resume puts it back in line", async () => {
    const t = await full();
    t.under("C", (d: any) => void d(pauseSession()));
    await waitFor(() => expect(t.status("C")).toBe("paused"));
    expect(t.run("C")?.resumeAs).toBe("request");
    expect(t.ahead("D")).toBe(0);

    void t.under("C", resumeSession());
    await t.queued("C");
    expect(isPaused(selectRuntime(t.store.getState(), "C")!)).toBe(false);
    expect(t.ahead("C")).toBe(1);

    t.streams.A.release();
    t.streams.B.release();
    await t.started(t.streams.C);
    t.streams.C.release();
    await waitFor(() => expect(t.lastText("C")).toBe("reply-C"));
  });

  it("Pause and Resume in one tick leave the turn going", async () => {
    const t = await full();
    t.under("C", (d: any) => void d(pauseSession()));
    void t.under("C", resumeSession());
    await settle();
    await t.queued("C");
    t.streams.A.release();
    t.streams.B.release();
    await t.started(t.streams.C);
  });
});

describe("a server with one slot", () => {
  it("hidden sessions take turns, and the shown one goes at once", async () => {
    const t = setup({ slots: 1 });
    t.send("A");
    await t.started(t.streams.A);
    t.send("B");
    await t.queued("B");
    expect(t.status("B")).toBe("queued");

    t.send("S");
    await t.started(t.streams.S);
    // Both are on the server: the hidden one waits for both to end
    t.streams.A.release();
    await waitFor(() => expect(t.status("A")).toBe("done"));
    await settle();
    expect(t.streams.B.started()).toBe(false);
    t.streams.S.release();
    await t.started(t.streams.B);
    t.streams.B.release();
    await waitFor(() =>
      expect(subagentServerSlots(t.apiBase!, 1).running).toBe(0),
    );
  });

  it("counts a request that began before a second session was there", async () => {
    const t = setup({ slots: 1, hidden: [] });
    t.send("S");
    await t.started(t.streams.S);
    expect(t.asked).not.toHaveBeenCalled();
    t.store.dispatch(switchSession({ load: saved("A") }));
    t.store.dispatch(switchSession({ load: saved("B") }));
    t.send("A");
    await t.queued("A");
    t.streams.S.release();
    await t.started(t.streams.A);
  });

  it("the shown session does not wait for a subagent, its own or another's", async () => {
    const t = setup({ slots: 1 });
    const signal = new AbortController().signal;
    // Holds the slot for its whole run, also while it waits for an approval
    const release = await acquireSubagentSlots(t.ideMessenger, t.model, signal);
    t.send("S");
    await t.started(t.streams.S);

    // The next subagent waits for the chat and for the first subagent
    let second: (() => void) | undefined;
    void acquireSubagentSlots(t.ideMessenger, t.model, signal).then(
      (r) => (second = r),
    );
    release();
    await settle();
    expect(second).toBeUndefined();
    t.streams.S.release();
    await waitFor(() => expect(second).toBeDefined());
    second!();
    expect(subagentServerSlots(t.apiBase!, 1).running).toBe(0);
  });

  it("a hidden session waits for another's subagent, not for its own", async () => {
    const t = setup({ slots: 1 });
    const release = await acquireSubagentSlots(
      t.ideMessenger,
      t.model,
      new AbortController().signal,
    );
    t.send("A");
    await t.queued("A");

    const child = {
      message: { id: "s", role: "assistant", content: "" },
      contextItems: [],
      toolCallStates: [
        {
          toolCallId: "sub-1",
          status: "done",
          subagent: { status: "running", toolCalls: [] },
          toolCall: {
            id: "sub-1",
            type: "function",
            function: { name: "subagent", arguments: "{}" },
          },
        },
      ],
    };
    t.store.dispatch(switchSession({ load: saved("B2", [child]) }));
    t.store.dispatch(switchSession({ to: "S" }));
    // A loaded session's runs are over: this one is live again in the registry
    const end = registerSubagentRun("sub-1", new AbortController());
    const slot = t.slots.request({
      sessionId: "B2",
      model: t.model,
      signal: new AbortController().signal,
      dispatch: t.store.dispatch,
      getState: t.store.getState,
      holdOnPause: true,
    });
    await expect(slot.wait).resolves.toBe("go");
    expect(t.streams.A.started()).toBe(false);
    slot.release();
    end();
    await settle();
    expect(t.streams.A.started()).toBe(false);
    release();
    await t.started(t.streams.A);
  });

  it("Stop while it waits for the server leaves nothing held", async () => {
    const t = setup({ slots: 1 });
    t.send("A");
    await t.started(t.streams.A);
    t.send("B");
    await t.queued("B");
    await t.under("B", stopSession());
    t.streams.A.release();
    await waitFor(() => expect(t.status("A")).toBe("done"));
    await settle();
    expect(t.streams.B.started()).toBe(false);
    expect(subagentServerSlots(t.apiBase!, 1).running).toBe(0);
    expect(t.slots.inFlight).toBe(0);
  });

  it("a chat that waits for the server does not keep one of the window's slots", async () => {
    const t = setup({ slots: 1 });
    const release = await subagentServerSlots(t.apiBase!, 1).acquire();
    t.send("A");
    await t.queued("A");
    t.send("B");
    await t.queued("B");
    expect([t.ahead("A"), t.ahead("B")]).toEqual([0, 1]);
    expect(t.slots.inFlight).toBe(0);
    release();
    await t.started(t.streams.A);
  });
});

it("the action types spelled out are real ones", () => {
  expect([...SLOT_ACTION_TYPES].sort()).toEqual(
    [switchSession.type, runtimeClosed.type, requestPause.type].sort(),
  );
});
