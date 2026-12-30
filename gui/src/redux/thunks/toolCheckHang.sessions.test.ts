import type { JSONContent } from "@tiptap/core";
import type { ChatMessage, InputModifiers } from "core";
import { copyOf } from "core/util";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  lastUserMessageIncludes,
  MockIdeMessenger,
} from "../../context/MockIdeMessenger";
import {
  describeActivity,
  selectActivityInput,
} from "../../util/streamActivity";
import { switchSession } from "../sessions/runtimesSlice";
import {
  selectRuntime,
  selectScopedRoot,
  withSession,
} from "../sessions/scope";
import { setConfigResult } from "../slices/configSlice";
import { newSession } from "../slices/sessionSlice";
import { setupStore } from "../store";
import { streamResponseThunk } from "./streamResponse";
import { TOOL_CHECK_BOUND_MS } from "./toolCheck";

vi.mock("../util/getBaseSystemMessage", () => ({
  getBaseSystemMessage: vi.fn(() => "You are a helpful assistant."),
}));
vi.mock(
  "../../components/mainInput/TipTapEditor/utils/resolveEditorContent",
  () => ({
    resolveEditorContent: vi.fn(async (args: any) => ({
      selectedContextItems: [],
      selectedCode: [],
      content: args.editorState.content[0].content[0].text as string,
      legacyCommandWithInput: undefined,
    })),
  }),
);

/*
 * The time limits of the tool check (toolCheck.ts) with two sessions: a check
 * that never answers in a session that is not on screen ends that session's
 * call, and the session on screen is not touched by it.
 */

vi.setConfig({ testTimeout: 30000 });

const modifiers: InputModifiers = { useCodebase: false, noContext: true };

const READ_FILE_CALL: ChatMessage[] = [
  {
    role: "assistant",
    content: "",
    toolCalls: [
      {
        id: "call-a",
        type: "function",
        function: { name: "read_file", arguments: '{"filepath": "a.js"}' },
      },
    ],
  },
];

function editorStateOf(text: string): JSONContent {
  return {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  };
}

const never = () => new Promise<never>(() => {});
const tick = (ms: number) => new Promise((r) => setTimeout(r, ms));

function setup() {
  const ideMessenger = new MockIdeMessenger();
  const store = setupStore({ ideMessenger });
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
  ideMessenger.responseHandlers["tools/preprocessArgs"] = (async () => ({
    preprocessedArgs: undefined,
  })) as never;
  // The rules check never answers
  ideMessenger.responseHandlers["tools/evaluatePolicy"] = never as never;
  const streamChat = vi.spyOn(ideMessenger, "llmStreamChat");
  return { store, ideMessenger, streamChat, A: store.getState().session.id };
}

let saved: typeof TOOL_CHECK_BOUND_MS;
beforeEach(() => {
  saved = { ...TOOL_CHECK_BOUND_MS };
  TOOL_CHECK_BOUND_MS.rules = 1_000;
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  Object.assign(TOOL_CHECK_BOUND_MS, saved);
  vi.restoreAllMocks();
});

describe("the tool check's time limit with a session that is not on screen", () => {
  it("refuses that session's call when its rules check never answers, and leaves the shown session alone", async () => {
    const { store, ideMessenger, streamChat, A } = setup();
    const first = ideMessenger.scriptStream(
      lastUserMessageIncludes("read it"),
      READ_FILE_CALL,
    );
    first.release();
    ideMessenger.chatResponse = [{ role: "assistant", content: "all done" }];

    void store.dispatch(
      withSession(
        A,
        streamResponseThunk({
          editorState: editorStateOf("read it"),
          modifiers,
        }) as never,
      ) as never,
    );
    const callOf = () =>
      selectRuntime(store.getState(), A)
        ?.history.flatMap((h) => h.toolCallStates ?? [])
        .find((c) => c.toolCallId === "call-a");
    const lineOf = (id: string) =>
      describeActivity(
        selectActivityInput(selectScopedRoot(store.getState(), id)),
        Date.now(),
      ).text;

    // A's check is under way: its line says so
    for (
      let i = 0;
      i < 50 && lineOf(A) !== "Checking your rules for the action";
      i++
    ) {
      await tick(20);
    }
    expect(lineOf(A)).toBe("Checking your rules for the action");
    expect(callOf()?.status).toBe("generated");

    // The person opens another session; A is parked mid-check
    store.dispatch(switchSession({}));
    const B = store.getState().session.id;
    expect(B).not.toBe(A);
    expect(store.getState().runtimes.parked[A]).toBeDefined();
    // The shown session's line is its own, not A's check
    expect(lineOf(B)).not.toBe("Checking your rules for the action");
    expect(store.getState().session.streamActivity).toBeUndefined();

    // The bound passes: A's call is refused in A, and A's turn goes on
    for (let i = 0; i < 150 && callOf()?.status !== "errored"; i++) {
      await tick(20);
    }
    expect(callOf()?.status).toBe("errored");
    expect(callOf()?.output?.[0]?.content ?? "").toContain(
      "was not run: the editor did not answer the rules check",
    );
    for (let i = 0; i < 150 && streamChat.mock.calls.length < 2; i++) {
      await tick(20);
    }
    for (
      let i = 0;
      i < 150 && selectRuntime(store.getState(), A)?.isStreaming;
      i++
    ) {
      await tick(20);
    }
    expect(streamChat).toHaveBeenCalledTimes(2);
    expect(
      selectRuntime(store.getState(), A)?.history.at(-1)?.message.content,
    ).toBe("all done");

    // Nothing of it reached the session on screen
    const shown = store.getState().session;
    expect(shown.id).toBe(B);
    expect(shown.history).toEqual([]);
    expect(shown.isStreaming).toBe(false);
    expect(shown.streamActivity).toBeUndefined();
  });
});
