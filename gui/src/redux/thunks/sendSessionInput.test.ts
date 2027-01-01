import type { Session } from "core";
import { describe, expect, it } from "vitest";
import { MockIdeMessenger } from "../../context/MockIdeMessenger";
import { switchSession } from "../sessions/runtimesSlice";
import { selectRuntime, withSession } from "../sessions/scope";
import {
  enqueueMessage,
  newSession,
  requestQueuedMessagesSend,
  setIsPruned,
  setMainEditorContentTrigger,
  setMode,
  setQueuePaused,
} from "../slices/sessionSlice";
import { updateConfig } from "../slices/configSlice";
import { setupStore } from "../store";
import { sendQueuedSessionMessages } from "./sendSessionInput";

const mockModel = {
  title: "Mock LLM",
  model: "mock",
  provider: "mock",
  underlyingProviderName: "mock",
  contextLength: 100_000,
};

const strataModel = {
  title: "Qwen on Strata",
  model: "qwen3-coder",
  provider: "openai",
  underlyingProviderName: "openai",
  apiBase: "http://127.0.0.1:8086/v1",
  contextLength: 100_000,
};

/*
 * A queued send that finds no chat model (none is selected in this store).
 */

const loaded = (id: string): Session => ({
  sessionId: id,
  title: id,
  workspaceDirectory: "",
  history: [
    { message: { role: "user", content: "hi" }, contextItems: [] },
    { message: { role: "assistant", content: "hello" }, contextItems: [] },
  ],
});

const queued = (text: string) =>
  enqueueMessage({
    editorState: {
      type: "doc",
      content: [{ type: "paragraph", content: [{ type: "text", text }] }],
    },
    modifiers: { useCodebase: false, noContext: true },
  });

const queuedTexts = (messages: { editorState: unknown }[]) =>
  messages.map((m) => JSON.stringify(m.editorState));

function setup() {
  const ideMessenger = new MockIdeMessenger();
  const store = setupStore({ ideMessenger });
  store.dispatch(newSession(loaded("A")));
  store.dispatch(withSession("A", (d) => d(queued("later"))) as never);
  return { store, ideMessenger };
}

function selectModel(
  store: ReturnType<typeof setupStore>,
  model: typeof mockModel | typeof strataModel,
) {
  const config = store.getState().config.config;
  store.dispatch(
    updateConfig({
      ...config,
      modelsByRole: { ...config.modelsByRole, chat: [model] },
      selectedModelByRole: { ...config.selectedModelByRole, chat: model },
    }),
  );
}

function selectMockModel(store: ReturnType<typeof setupStore>) {
  selectModel(store, mockModel);
}

function setupWithModel() {
  const ctx = setup();
  selectMockModel(ctx.store);
  return ctx;
}

describe("a queued send with no model", () => {
  it("in a session that is not on screen, keeps the message queued: nobody is there to see it go", () => {
    const { store } = setup();
    store.dispatch(switchSession({ load: loaded("B") }));
    expect(store.getState().session.id).toBe("B");

    const outcome = store.dispatch(sendQueuedSessionMessages("A"));

    expect(outcome).toBe("no-model");
    const a = selectRuntime(store.getState(), "A")!;
    expect(a.queuedMessages).toHaveLength(1);
    expect(a.history).toHaveLength(2);
  });

  it("in the session on screen, keeps the chips so the message is not lost", () => {
    const { store } = setup();
    const outcome = store.dispatch(sendQueuedSessionMessages("A"));
    expect(outcome).toBe("no-model");
    expect(store.getState().session.queuedMessages).toHaveLength(1);
    expect(
      JSON.stringify(store.getState().session.queuedMessages[0]),
    ).toContain("later");
  });
});

describe("a queued send with several messages", () => {
  it("takes one message and answers the request: the rest wait for the end of its turn", () => {
    const { store } = setupWithModel();
    store.dispatch(withSession("A", (d) => d(queued("after that"))) as never);
    store.dispatch(requestQueuedMessagesSend());

    store.dispatch(sendQueuedSessionMessages("A"));

    const session = store.getState().session;
    expect(session.queuedMessages).toHaveLength(1);
    expect(JSON.stringify(session.queuedMessages[0])).toContain("after that");
    expect(session.isQueueSendRequested).toBe(false);
  });

  it("does not auto-send while the queue is paused", () => {
    const { store } = setupWithModel();
    store.dispatch(setQueuePaused(true));
    store.dispatch(requestQueuedMessagesSend());

    const outcome = store.dispatch(sendQueuedSessionMessages("A"));

    expect(outcome).toBeUndefined();
    expect(store.getState().session.queuedMessages).toHaveLength(1);
    expect(store.getState().session.isQueuePaused).toBe(true);
  });
});

describe("a queued send that does not land", () => {
  it("puts refused chips back separately and in order", async () => {
    const { store, ideMessenger } = setupWithModel();
    store.dispatch(withSession("A", (d) => d(queued("second"))) as never);
    store.dispatch(withSession("A", (d) => d(queued("third"))) as never);
    const ids = store.getState().session.queuedMessages.map((m) => m.id);
    ideMessenger.responses["llm/sessionBusy"] = true;

    store.dispatch(sendQueuedSessionMessages("A", ids));

    await expect
      .poll(() => store.getState().session.queuedMessages.length)
      .toBe(3);
    expect(queuedTexts(store.getState().session.queuedMessages)).toEqual([
      expect.stringContaining("later"),
      expect.stringContaining("second"),
      expect.stringContaining("third"),
    ]);
    expect(store.getState().session.isQueuePaused).toBe(true);
    expect(store.getState().session.history).toHaveLength(2);
  });

  it("puts chips back when a compaction hold takes the send", async () => {
    const { store } = setupWithModel();
    store.dispatch(
      newSession({
        ...loaded("A"),
        history: Array.from({ length: 12 }, (_, t) => [
          {
            message: {
              role: "user" as const,
              content: `${t} ${"q".repeat(14_400)}`,
            },
            contextItems: [],
          },
          {
            message: {
              role: "assistant" as const,
              content: `${t} ${"a".repeat(14_400)}`,
            },
            contextItems: [],
          },
        ]).flat(),
      }),
    );
    selectModel(store, strataModel);
    store.dispatch(setMode("chat"));
    store.dispatch(withSession("A", (d) => d(queued("hold me"))) as never);
    store.dispatch(withSession("A", (d) => d(queued("and me"))) as never);
    store.dispatch(setIsPruned(true));
    const ids = store.getState().session.queuedMessages.map((m) => m.id);

    store.dispatch(sendQueuedSessionMessages("A", ids));

    await expect
      .poll(() => store.getState().session.queuedMessages.length)
      .toBe(2);
    expect(queuedTexts(store.getState().session.queuedMessages)).toEqual([
      expect.stringContaining("hold me"),
      expect.stringContaining("and me"),
    ]);
    expect(store.getState().session.compactionHold).toBeUndefined();
    expect(
      store
        .getState()
        .session.history.filter((h) => h.message.role === "user")
        .map((h) => h.message.content)
        .some((c) => String(c).includes("hold me")),
    ).toBe(false);
  });

  it("puts chips back when the send is parked on the editor", async () => {
    const { store, ideMessenger } = setupWithModel();
    store.dispatch(withSession("A", (d) => d(queued("keep me"))) as never);
    const ids = store.getState().session.queuedMessages.map((m) => m.id);
    const editorState = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [{ type: "text", text: "later keep me" }],
        },
      ],
    };
    let releaseBusy: () => void = () => {};
    ideMessenger.responseHandlers["llm/sessionBusy"] = async () => {
      await new Promise<void>((resolve) => {
        releaseBusy = resolve;
      });
      return false;
    };

    store.dispatch(sendQueuedSessionMessages("A", ids));
    store.dispatch(setMainEditorContentTrigger(editorState));

    await expect
      .poll(() => store.getState().session.queuedMessages.length)
      .toBe(2);
    expect(queuedTexts(store.getState().session.queuedMessages)).toEqual([
      expect.stringContaining("later"),
      expect.stringContaining("keep me"),
    ]);
    expect(store.getState().session.mainEditorContentTrigger).toBeUndefined();
    releaseBusy();
  });
});
