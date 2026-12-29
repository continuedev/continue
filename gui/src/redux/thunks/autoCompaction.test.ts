// File name: autoCompaction.test.ts
// © 2026 Schwarzemona All rights reserved.
import type {
  AssistantChatMessage,
  ModelDescription,
  PromptLog,
  Session,
} from "core";
import {
  AUTO_COMPACT_THRESHOLD,
  selectCompactionCutoffIndex,
} from "core/util/compactionCutoff";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { MockIdeMessenger } from "../../context/MockIdeMessenger";
import { createMockStore, getEmptyRootState } from "../../util/test/mockStore";
import type { RootState } from "../store";
import { cancelStream } from "./cancelStream";
import { streamNormalInput } from "./streamNormalInput";

vi.mock("../util/getBaseSystemMessage", () => ({
  getBaseSystemMessage: vi.fn(() => "You are a helpful assistant."),
}));

const SESSION_ID = "auto-compact-session";

const modelWithContextLength: ModelDescription = {
  title: "Claude Sonnet",
  model: "claude-3-5-sonnet-20241022",
  provider: "anthropic",
  underlyingProviderName: "anthropic",
  contextLength: 4000,
};

function makeHistory(count: number) {
  // cutoff は role を問わないが、user/assistant 交互の履歴で検証する
  return Array.from({ length: count }, (_, i) => ({
    message: {
      id: `msg-${i}`,
      role: i % 2 === 0 ? ("user" as const) : ("assistant" as const),
      content: longContent(i),
    },
    contextItems: [],
  }));
}

function longContent(i: number): string {
  return Array.from({ length: 100 }, (_, j) => `seed${i}chunk${j}abc`).join(
    " ",
  );
}

function createInitialState(
  model: ModelDescription,
  history: ReturnType<typeof makeHistory>,
  autoCompactConversation?: boolean,
): RootState {
  const state = getEmptyRootState();
  state.session.id = SESSION_ID;
  state.session.history = history;
  state.config.config.selectedModelByRole.chat = model;
  if (autoCompactConversation !== undefined) {
    state.config.config.experimental = {
      ...state.config.config.experimental,
      autoCompactConversation,
    };
  }
  return state;
}

function setupStreamingMock(messenger: MockIdeMessenger) {
  async function* simpleGenerator(): AsyncGenerator<
    AssistantChatMessage[],
    PromptLog
  > {
    yield [{ role: "assistant", content: "done" }];
    return {
      prompt: "prompt",
      completion: "done",
      modelProvider: "anthropic",
      modelTitle: "Claude Sonnet",
    };
  }
  messenger.llmStreamChat = vi.fn().mockImplementation(() => simpleGenerator());
}

beforeEach(() => vi.clearAllMocks());

describe("streamNormalInput automatic compaction", () => {
  it("contextPercentage が閾値以上なら送信前に圧縮を発動し、圧縮後の再コンパイルで続行する", async () => {
    const history = makeHistory(30);
    const store = createMockStoreFor(history, modelWithContextLength);
    const messenger = store.mockIdeMessenger;

    let compileCount = 0;
    messenger.responseHandlers["llm/compileChat"] = async () => {
      compileCount++;
      return {
        compiledChatMessages: [{ role: "user", content: "compiled" }] as any,
        didPrune: false,
        contextPercentage:
          compileCount === 1 ? AUTO_COMPACT_THRESHOLD + 0.05 : 0.3,
      };
    };

    let compactIndex = -1;
    const compactHandler = vi.fn(async (data: { index: number }) => {
      compactIndex = data.index;
      return undefined;
    });
    messenger.responseHandlers["conversation/compact"] = compactHandler;

    // core 側 compact を模して、cutoff 項目に summary を付与した履歴を返す
    messenger.responseHandlers["history/load"] = async () => {
      const compacted = (store.getState() as RootState).session.history.map(
        (item) => ({ ...item }),
      );
      if (compactIndex >= 0 && compacted[compactIndex]) {
        compacted[compactIndex].conversationSummary = "自動生成された要約";
      }
      return {
        sessionId: SESSION_ID,
        title: "Auto Compact Session",
        workspaceDirectory: "file:///Users/user/workspace1",
        history: compacted,
        chatModelTitle: null,
      } satisfies Session;
    };

    setupStreamingMock(messenger);

    await store.dispatch(streamNormalInput({}) as any);

    const expectedCutoff = selectCompactionCutoffIndex({
      history: history,
      contextLength: modelWithContextLength.contextLength!,
    });

    expect(expectedCutoff).toBeGreaterThan(0);
    expect(compactHandler).toHaveBeenCalledTimes(1);
    expect(compactIndex).toBe(expectedCutoff);
    // 1 回目(閾値超過検出) + 圧縮後再コンパイル
    expect(compileCount).toBe(2);
    expect(messenger.llmStreamChat).toHaveBeenCalledTimes(1);
    expect((store.getState() as RootState).session.contextPercentage).toBe(0.3);
  });

  it("沈黙の tool ループ中も、tool 連鎖の切れ目で圧縮が発動する", async () => {
    // [user, assistant(tc)+toolCallStates, tool] の連鎖が末尾まで続く歴史。
    // role 制限前はこの形だと cutoff が見つからず圧縮がスキップされていた。
    const chain: any[] = [
      {
        message: { id: "msg-0", role: "user", content: longContent(0) },
        contextItems: [],
      },
    ];
    for (let k = 1; k <= 10; k++) {
      const callId = `tc-${k}`;
      chain.push({
        message: {
          id: `msg-a-${k}`,
          role: "assistant",
          content: longContent(k),
          toolCalls: [
            {
              id: callId,
              type: "function",
              function: { name: "read_file", arguments: "{}" },
            },
          ],
        },
        contextItems: [],
        toolCallStates: [
          {
            toolCallId: callId,
            toolCall: {
              id: callId,
              type: "function",
              function: { name: "read_file", arguments: "{}" },
            },
            status: "done",
            parsedArgs: {},
            output: [
              {
                name: "Tool Result",
                description: "mock",
                content: longContent(100 + k),
                icon: "code",
              },
            ],
          },
        ],
      });
      chain.push({
        message: {
          id: `msg-t-${k}`,
          role: "tool",
          content: "tool output",
          toolCallId: callId,
        },
        contextItems: [],
      });
    }

    const history = chain as ReturnType<typeof makeHistory>;
    const store = createMockStoreFor(history, modelWithContextLength);
    const messenger = store.mockIdeMessenger;

    let compileCount = 0;
    messenger.responseHandlers["llm/compileChat"] = async () => {
      compileCount++;
      return {
        compiledChatMessages: [{ role: "user", content: "compiled" }] as any,
        didPrune: false,
        contextPercentage:
          compileCount === 1 ? AUTO_COMPACT_THRESHOLD + 0.05 : 0.3,
      };
    };

    let compactIndex = -1;
    const compactHandler = vi.fn(async (data: { index: number }) => {
      compactIndex = data.index;
      return undefined;
    });
    messenger.responseHandlers["conversation/compact"] = compactHandler;
    messenger.responseHandlers["history/load"] = async () => {
      const compacted = (store.getState() as RootState).session.history.map(
        (item) => ({ ...item }),
      );
      if (compactIndex >= 0 && compacted[compactIndex]) {
        compacted[compactIndex].conversationSummary = "自動生成された要約";
      }
      return {
        sessionId: SESSION_ID,
        title: "Auto Compact Session",
        workspaceDirectory: "file:///Users/user/workspace1",
        history: compacted,
        chatModelTitle: null,
      } satisfies Session;
    };
    setupStreamingMock(messenger);

    await store.dispatch(streamNormalInput({}) as any);

    const expectedCutoff = selectCompactionCutoffIndex({
      history: history,
      contextLength: modelWithContextLength.contextLength!,
    });

    // cutoff は tool 連鎖の切れ目(tool 末尾)であり、分断しない assistant 境界
    expect(expectedCutoff).toBeGreaterThan(0);
    expect((history as any)[expectedCutoff].message.role).toBe("tool");
    expect((history as any)[expectedCutoff + 1].message.role).toBe("assistant");
    // tool ループ中でも圧縮が発動し、圧縮後再コンパイルで続行する
    expect(compactHandler).toHaveBeenCalledTimes(1);
    expect(compactIndex).toBe(expectedCutoff);
    expect(compileCount).toBe(2);
    expect(messenger.llmStreamChat).toHaveBeenCalledTimes(1);
  });

  it("contextPercentage が閾値未満なら圧縮を発動しない", async () => {
    const history = makeHistory(30);
    const store = createMockStoreFor(history, modelWithContextLength);
    const messenger = store.mockIdeMessenger;

    let compileCount = 0;
    messenger.responseHandlers["llm/compileChat"] = async () => {
      compileCount++;
      return {
        compiledChatMessages: [{ role: "user", content: "compiled" }] as any,
        didPrune: false,
        contextPercentage: 0.5,
      };
    };
    const compactHandler = vi.fn(async () => undefined);
    messenger.responseHandlers["conversation/compact"] = compactHandler;
    setupStreamingMock(messenger);

    await store.dispatch(streamNormalInput({}) as any);

    expect(compactHandler).not.toHaveBeenCalled();
    expect(compileCount).toBe(1);
  });

  it("experimental.autoCompactConversation = false なら圧縮を発動しない", async () => {
    const history = makeHistory(30);
    const store = createMockStoreFor(history, modelWithContextLength, false);
    const messenger = store.mockIdeMessenger;

    let compileCount = 0;
    messenger.responseHandlers["llm/compileChat"] = async () => {
      compileCount++;
      return {
        compiledChatMessages: [{ role: "user", content: "compiled" }] as any,
        didPrune: false,
        contextPercentage: AUTO_COMPACT_THRESHOLD + 0.05,
      };
    };
    const compactHandler = vi.fn(async () => undefined);
    messenger.responseHandlers["conversation/compact"] = compactHandler;
    setupStreamingMock(messenger);

    await store.dispatch(streamNormalInput({}) as any);

    expect(compactHandler).not.toHaveBeenCalled();
    expect(compileCount).toBe(1);
  });

  it("contextLength 不明のモデルでは圧縮を発動しない", async () => {
    const history = makeHistory(30);
    const modelWithoutContextLength: ModelDescription = {
      title: "Claude Sonnet",
      model: "claude-3-5-sonnet-20241022",
      provider: "anthropic",
      underlyingProviderName: "anthropic",
    };
    const store = createMockStoreFor(history, modelWithoutContextLength);
    const messenger = store.mockIdeMessenger;

    messenger.responseHandlers["llm/compileChat"] = async () => ({
      compiledChatMessages: [{ role: "user", content: "compiled" }] as any,
      didPrune: false,
      contextPercentage: AUTO_COMPACT_THRESHOLD + 0.05,
    });
    const compactHandler = vi.fn(async () => undefined);
    messenger.responseHandlers["conversation/compact"] = compactHandler;
    setupStreamingMock(messenger);

    await store.dispatch(streamNormalInput({}) as any);

    expect(compactHandler).not.toHaveBeenCalled();
  });

  it("圧縮中は cutoff index で compactionLoading が有効化され、終了後に解除される", async () => {
    const history = makeHistory(30);
    const store = createMockStoreFor(history, modelWithContextLength);
    const messenger = store.mockIdeMessenger;
    const expectedCutoff = selectCompactionCutoffIndex({
      history: history,
      contextLength: modelWithContextLength.contextLength!,
    });

    let compileCount = 0;
    messenger.responseHandlers["llm/compileChat"] = async () => {
      compileCount++;
      return {
        compiledChatMessages: [{ role: "user", content: "compiled" }] as any,
        didPrune: false,
        contextPercentage:
          compileCount === 1 ? AUTO_COMPACT_THRESHOLD + 0.05 : 0.3,
      };
    };

    let loadingDuringCompact: boolean | undefined;
    let compactIndex = -1;
    messenger.responseHandlers["conversation/compact"] = vi.fn(
      async (data: { index: number }) => {
        compactIndex = data.index;
        loadingDuringCompact = (store.getState() as RootState).session
          .compactionLoading[data.index];
        return undefined;
      },
    );
    messenger.responseHandlers["history/load"] = async () => {
      const compacted = (store.getState() as RootState).session.history.map(
        (item) => ({ ...item }),
      );
      if (compactIndex >= 0 && compacted[compactIndex]) {
        compacted[compactIndex].conversationSummary = "自動生成された要約";
      }
      return {
        sessionId: SESSION_ID,
        title: "Auto Compact Session",
        workspaceDirectory: "file:///Users/user/workspace1",
        history: compacted,
        chatModelTitle: null,
      } satisfies Session;
    };
    setupStreamingMock(messenger);

    await store.dispatch(streamNormalInput({}) as any);

    expect(loadingDuringCompact).toBe(true);
    expect(
      (store.getState() as RootState).session.compactionLoading[expectedCutoff],
    ).toBeUndefined();
  });

  it("圧縮待機中に停止すると圧縮後の再コンパイルと回答生成は発動しない", async () => {
    const history = makeHistory(30);
    const store = createMockStoreFor(history, modelWithContextLength);
    const messenger = store.mockIdeMessenger;

    let compileCount = 0;
    messenger.responseHandlers["llm/compileChat"] = async () => {
      compileCount++;
      return {
        compiledChatMessages: [{ role: "user", content: "compiled" }] as any,
        didPrune: false,
        contextPercentage:
          compileCount === 1 ? AUTO_COMPACT_THRESHOLD + 0.05 : 0.3,
      };
    };

    const compactHandler = vi.fn(async () => {
      // compact 待機中に停止をシミュレート(isStreaming=false + streamAborter abort)
      store.dispatch(cancelStream() as any);
      return undefined;
    });
    messenger.responseHandlers["conversation/compact"] = compactHandler;
    setupStreamingMock(messenger);

    await store.dispatch(streamNormalInput({}) as any);

    // 圧縮は発動したが、中断後の再コンパイルは走らない
    expect(compactHandler).toHaveBeenCalledTimes(1);
    expect(compileCount).toBe(1);
    // 停止済みの signal で llmStreamChat を発火すると core 側が中止できず
    // API 要求が走り続けるため、回答生成自体を発火しない
    expect(messenger.llmStreamChat).not.toHaveBeenCalled();
    expect((store.getState() as RootState).session.isStreaming).toBe(false);
  });
});

function createMockStoreFor(
  history: ReturnType<typeof makeHistory>,
  model: ModelDescription,
  autoCompactConversation?: boolean,
) {
  return createMockStore(
    createInitialState(model, history, autoCompactConversation),
  );
}
