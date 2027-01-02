import { createAsyncThunk } from "@reduxjs/toolkit";
import type { ModelDescription } from "core";
import { describe, expect, it, vi } from "vitest";
import { MockIdeMessenger } from "../../context/MockIdeMessenger";
import { createMockStore, getEmptyRootState } from "../../util/test/mockStore";
import type { AppThunkDispatch, RootState } from "../store";
import { resumeTurn } from "./resumeTurn";

vi.mock("../util/getBaseSystemMessage", () => ({
  getBaseSystemMessage: vi.fn(() => "You are a helpful assistant."),
}));

const sends: unknown[] = [];
vi.mock("./streamResponse", () => ({
  streamResponseThunk: createAsyncThunk(
    "chat/streamResponse",
    async (arg: unknown) => {
      sends.push(arg);
    },
  ),
}));

const cloud: ModelDescription = {
  title: "Claude",
  model: "claude-sonnet-5-5",
  provider: "anthropic",
  underlyingProviderName: "anthropic",
  contextManagement: { plannedCompaction: true },
  contextLength: 100_000,
};

const strata: ModelDescription = {
  title: "Qwen on Strata",
  model: "qwen3-coder",
  provider: "openai",
  underlyingProviderName: "openai",
  apiBase: "http://127.0.0.1:8086/v1",
  contextLength: 100_000,
};

function loopState(rounds: number, model: ModelDescription): RootState {
  const state = getEmptyRootState();
  state.session.id = "s1";
  state.session.mode = "agent";
  const history: any[] = [
    {
      message: { id: "u0", role: "user", content: "Fix the failing tests." },
      contextItems: [],
      editorState: { type: "doc" },
    },
  ];
  for (let r = 0; r < rounds; r++) {
    const id = `c${r}`;
    history.push({
      message: {
        id: `a${r}`,
        role: "assistant",
        content: "",
        toolCalls: [
          {
            id,
            type: "function",
            function: { name: "read_file", arguments: "{}" },
          },
        ],
      },
      contextItems: [],
      toolCallStates: [
        {
          toolCallId: id,
          toolCall: {
            id,
            type: "function",
            function: { name: "read_file", arguments: "{}" },
          },
          status: "done",
          parsedArgs: {},
          output: [
            {
              name: "file",
              description: "file",
              content: `${r} ${"word ".repeat(3_200)}`,
            },
          ],
        },
      ],
    });
    history.push({
      message: {
        id: `t${r}`,
        role: "tool",
        content: `${r} ${"word ".repeat(3_200)}`,
        toolCallId: id,
      },
      contextItems: [],
    });
  }
  history.push({
    message: { id: "partial", role: "assistant", content: "Working" },
    contextItems: [],
    interrupted: "reloaded",
  });
  state.session.history = history;
  state.config.config = {
    ...state.config.config,
    selectedModelByRole: {
      ...state.config.config.selectedModelByRole,
      chat: model,
    },
    modelsByRole: {
      ...state.config.config.modelsByRole,
      chat: [model],
    },
  };
  return state;
}

describe("resumeTurn", () => {
  it("does not send while core is still busy with this session", async () => {
    const messenger = new MockIdeMessenger();
    messenger.responseHandlers["llm/sessionBusy"] = (async () => true) as any;
    const state = getEmptyRootState();
    state.session.id = "s1";
    state.session.history = [
      {
        message: { id: "u0", role: "user", content: "Fix it" },
        contextItems: [],
        editorState: { type: "doc" },
      },
      {
        message: { id: "a0", role: "assistant", content: "Working" },
        contextItems: [],
        interrupted: "reloaded",
      },
    ] as any;
    const store = createMockStore(state, messenger);
    const posts: unknown[] = [];
    messenger.post = ((type: string, data: unknown) => {
      posts.push([type, data]);
    }) as typeof messenger.post;
    await (store.dispatch as AppThunkDispatch)(resumeTurn());
    expect((store.getState() as RootState).session.isStreaming).toBe(false);
    expect((store.getState() as RootState).session.history).toHaveLength(2);
    expect(posts).toContainEqual([
      "showToast",
      [
        "warning",
        "This chat is still finishing a request from before the reload. Resume when that request has stopped.",
      ],
    ]);
  });

  it(
    "does not prune in silence when a cloud resume has no prepared summary",
    { timeout: 20_000 },
    async () => {
      sends.length = 0;
      const messenger = new MockIdeMessenger();
      const store = createMockStore(loopState(23, cloud), messenger);
      await (store.dispatch as AppThunkDispatch)(resumeTurn());
      expect(sends).toHaveLength(0);
      const shown = (store.getState() as RootState).session.inlineErrorMessage;
      expect(shown).toMatchObject({ kind: "out-of-context" });
      const detail = typeof shown === "object" ? shown.detail : "";
      expect(detail).toContain("cloud model");
      expect(detail).toContain("no summary is prepared");
    },
  );

  it(
    "does not send a regenerated cloud turn when compaction returns none",
    { timeout: 20_000 },
    async () => {
      sends.length = 0;
      const messenger = new MockIdeMessenger();
      const state = getEmptyRootState();
      state.session.id = "s1";
      state.session.history = Array.from({ length: 14 }, (_, t) => [
        {
          message: {
            id: `u${t}`,
            role: "user",
            content: `${t} ${"word ".repeat(2_880)}`,
          },
          contextItems: [],
          editorState: { type: "doc" },
        },
        {
          message: {
            id: `a${t}`,
            role: "assistant",
            content: t === 13 ? "" : `${t} ${"word ".repeat(2_880)}`,
          },
          contextItems: [],
          ...(t === 13 ? { interrupted: "reloaded" } : {}),
        },
      ]).flat() as any;
      state.config.config = {
        ...state.config.config,
        selectedModelByRole: {
          ...state.config.config.selectedModelByRole,
          chat: cloud,
        },
        modelsByRole: {
          ...state.config.config.modelsByRole,
          chat: [cloud],
        },
      };
      const store = createMockStore(state, messenger);
      await (store.dispatch as AppThunkDispatch)(resumeTurn());
      expect(sends).toHaveLength(0);
      const shown = (store.getState() as RootState).session.inlineErrorMessage;
      expect(shown).toMatchObject({ kind: "out-of-context" });
      const detail = typeof shown === "object" ? shown.detail : "";
      expect(detail).toContain("no summary is prepared");
    },
  );

  it("still resumes below the force line, with no compaction", async () => {
    sends.length = 0;
    const messenger = new MockIdeMessenger();
    const store = createMockStore(loopState(2, strata), messenger);
    await (store.dispatch as AppThunkDispatch)(resumeTurn());
    expect(sends).toHaveLength(1);
  });
});
