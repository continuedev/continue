// Modified in the "Continue非公式日本語版" fork (© Schwarzemona) - see FORK_CHANGES.md
import type { ApplyState, ApplyToFilePayload, Tool, ToolCallState } from "core";
import { EDIT_MODE_STREAM_ID } from "core/edit/constants";
import { BuiltInToolNames } from "core/tools/builtIn";
import { beforeEach, describe, expect, it, test, vi } from "vitest";
import {
  acquireEditToolLock,
  releaseEditToolLock,
} from "../../util/clientTools/editToolQueue";
import {
  selectApplyStateByToolCallId,
  selectToolCallById,
} from "../selectors/selectToolCalls";
import { updateEditStateApplyState } from "../slices/editState";
import {
  acceptToolCall,
  errorToolCall,
  updateApplyState,
  updateToolCallOutput,
} from "../slices/sessionSlice";
import { findToolCallById } from "../util";
import { exitEdit } from "./edit";
import {
  applyForEditTool,
  handleApplyStateUpdate,
} from "./handleApplyStateUpdate";
import { streamResponseAfterToolCall } from "./streamResponseAfterToolCall";

// Mock dependencies
vi.mock("../selectors/selectToolCalls", async (importOriginal) => {
  // resolveStaticToolPolicy は実装を使用し、セレクタのみモックする
  const original = (await importOriginal()) as any;
  return {
    ...original,
    selectApplyStateByToolCallId: vi.fn(),
    selectToolCallById: vi.fn(),
  };
});

vi.mock("../slices/editState", () => ({
  updateEditStateApplyState: vi.fn(() => ({
    type: "editState/updateApplyState",
  })),
}));

vi.mock("../slices/sessionSlice", () => ({
  acceptToolCall: vi.fn(() => ({ type: "session/acceptToolCall" })),
  errorToolCall: vi.fn(() => ({ type: "session/errorToolCall" })),
  updateApplyState: vi.fn(() => ({ type: "session/updateApplyState" })),
  updateToolCallOutput: vi.fn(() => ({ type: "session/updateToolCallOutput" })),
}));

vi.mock("../util", () => ({
  findToolCallById: vi.fn(),
}));

vi.mock("./edit", () => ({
  exitEdit: vi.fn(() => ({ type: "edit/exitEdit" })),
}));

vi.mock("./streamResponseAfterToolCall", () => ({
  streamResponseAfterToolCall: vi.fn(() => ({
    type: "session/streamResponseAfterToolCall",
  })),
}));

const UNUSED_TOOL_CALL_PARAMS = {
  toolCall: {
    id: "name",
    function: {
      name: "unused",
      arguments: "unused",
    },
    type: "function" as const,
  },
  parsedArgs: {},
};

describe("handleApplyStateUpdate", () => {
  let mockDispatch: any;
  let mockGetState: any;
  let mockExtra: any;

  beforeEach(() => {
    vi.clearAllMocks();
    mockDispatch = vi.fn();
    mockGetState = vi.fn();
    mockExtra = {
      ideMessenger: {
        post: vi.fn(),
        request: vi.fn(),
      },
    };
  });

  describe("edit mode handling", () => {
    it("should handle edit mode apply state updates", async () => {
      const applyState: ApplyState = {
        streamId: EDIT_MODE_STREAM_ID,
        toolCallId: "test-tool-call",
        status: "streaming",
        filepath: "test.txt",
        numDiffs: 1,
      };

      const thunk = handleApplyStateUpdate(applyState);
      await thunk(mockDispatch, mockGetState, mockExtra);

      expect(updateEditStateApplyState).toHaveBeenCalledWith(applyState);
      expect(mockDispatch).toHaveBeenCalledWith(
        expect.objectContaining({ type: "editState/updateApplyState" }),
      );
    });

    it("should exit edit mode when status is closed", async () => {
      const toolCallState: ToolCallState = {
        toolCallId: "test-tool-call",
        status: "done",
        ...UNUSED_TOOL_CALL_PARAMS,
      };
      vi.mocked(findToolCallById).mockReturnValue(toolCallState);

      mockGetState.mockReturnValue({
        session: { history: [] },
      });

      const applyState: ApplyState = {
        streamId: EDIT_MODE_STREAM_ID,
        toolCallId: "test-tool-call",
        status: "closed",
        filepath: "test.txt",
        numDiffs: 1,
      };

      const thunk = handleApplyStateUpdate(applyState);
      await thunk(mockDispatch, mockGetState, mockExtra);

      expect(exitEdit).toHaveBeenCalledWith({});
      expect(mockDispatch).toHaveBeenCalledWith(
        expect.objectContaining({ type: "edit/exitEdit" }),
      );
    });
  });

  describe("chat/agent mode handling", () => {
    it("should handle non-edit mode apply state updates", async () => {
      const applyState: ApplyState = {
        streamId: "chat-stream",
        toolCallId: "test-tool-call",
        status: "streaming",
        filepath: "test.txt",
        numDiffs: 1,
      };

      const thunk = handleApplyStateUpdate(applyState);
      await thunk(mockDispatch, mockGetState, mockExtra);

      expect(updateApplyState).toHaveBeenCalledWith(applyState);
      expect(mockDispatch).toHaveBeenCalledWith(
        expect.objectContaining({ type: "session/updateApplyState" }),
      );
    });
  });

  describe("closed status handling", () => {
    it("should handle accepted tool call closure", async () => {
      const toolCallState: ToolCallState = {
        toolCallId: "test-tool-call",
        status: "done",
        ...UNUSED_TOOL_CALL_PARAMS,
      };
      const newApplyState = { streamId: "chat-stream" };

      vi.mocked(findToolCallById).mockReturnValue(toolCallState);
      mockGetState.mockReturnValue({
        session: {
          history: [],
          codeBlockApplyStates: {
            states: [newApplyState],
          },
        },
        config: { config: {} },
      });

      const applyState: ApplyState = {
        streamId: "chat-stream",
        toolCallId: "test-tool-call",
        status: "closed",
        filepath: "test.txt",
        numDiffs: 1,
      };

      const thunk = handleApplyStateUpdate(applyState);
      await thunk(mockDispatch, mockGetState, mockExtra);

      expect(acceptToolCall).toHaveBeenCalledWith({
        toolCallId: "test-tool-call",
      });
      expect(streamResponseAfterToolCall).toHaveBeenCalledWith({
        toolCallId: "test-tool-call",
      });
    });

    it("should handle canceled tool call closure", async () => {
      const toolCallState: ToolCallState = {
        toolCallId: "test-tool-call",
        status: "canceled",
        ...UNUSED_TOOL_CALL_PARAMS,
      };
      const newApplyState = { streamId: "chat-stream" };

      vi.mocked(findToolCallById).mockReturnValue(toolCallState);
      mockGetState.mockReturnValue({
        session: {
          history: [],
          codeBlockApplyStates: {
            states: [newApplyState],
          },
        },
        config: { config: {} },
      });

      const applyState: ApplyState = {
        streamId: "chat-stream",
        toolCallId: "test-tool-call",
        status: "closed",
        filepath: "test.txt",
        numDiffs: 1,
      };

      const thunk = handleApplyStateUpdate(applyState);
      await thunk(mockDispatch, mockGetState, mockExtra);

      expect(acceptToolCall).not.toHaveBeenCalled();
      expect(streamResponseAfterToolCall).not.toHaveBeenCalled();
    });

    it("should handle errored tool call closure", async () => {
      const toolCallState: ToolCallState = {
        toolCallId: "test-tool-call",
        status: "errored",
        ...UNUSED_TOOL_CALL_PARAMS,
      };
      const newApplyState = { streamId: "chat-stream" };

      vi.mocked(findToolCallById).mockReturnValue(toolCallState);
      mockGetState.mockReturnValue({
        session: {
          history: [],
          codeBlockApplyStates: {
            states: [newApplyState],
          },
        },
        config: { config: {} },
      });

      const applyState: ApplyState = {
        streamId: "chat-stream",
        toolCallId: "test-tool-call",
        status: "closed",
        filepath: "test.txt",
        numDiffs: 1,
      };

      const thunk = handleApplyStateUpdate(applyState);
      await thunk(mockDispatch, mockGetState, mockExtra);

      expect(acceptToolCall).not.toHaveBeenCalled();
      expect(streamResponseAfterToolCall).toHaveBeenCalledWith({
        toolCallId: "test-tool-call",
      });
    });

    it("should handle closure when no tool call found", async () => {
      vi.mocked(findToolCallById).mockReturnValue(undefined);
      mockGetState.mockReturnValue({
        session: {
          history: [],
          codeBlockApplyStates: {
            states: [],
          },
        },
      });

      const applyState: ApplyState = {
        streamId: "chat-stream",
        toolCallId: "test-tool-call",
        status: "closed",
        filepath: "test.txt",
        numDiffs: 1,
      };

      const thunk = handleApplyStateUpdate(applyState);
      await thunk(mockDispatch, mockGetState, mockExtra);

      expect(acceptToolCall).not.toHaveBeenCalled();
      expect(streamResponseAfterToolCall).not.toHaveBeenCalled();
    });

    it("should handle closure when no apply state found", async () => {
      const toolCallState: ToolCallState = {
        toolCallId: "test-tool-call",
        status: "done",
        ...UNUSED_TOOL_CALL_PARAMS,
      };

      vi.mocked(findToolCallById).mockReturnValue(toolCallState);
      mockGetState.mockReturnValue({
        session: {
          history: [],
          codeBlockApplyStates: {
            states: [],
          },
        },
        config: { config: {} },
      });

      const applyState: ApplyState = {
        streamId: "chat-stream",
        toolCallId: "test-tool-call",
        status: "closed",
        filepath: "test.txt",
        numDiffs: 1,
      };

      const thunk = handleApplyStateUpdate(applyState);
      await thunk(mockDispatch, mockGetState, mockExtra);

      expect(acceptToolCall).toHaveBeenCalledWith({
        toolCallId: "test-tool-call",
      });
    });
  });

  describe("tool output on closed", () => {
    const setupAcceptedToolCall = () => {
      vi.mocked(findToolCallById).mockReturnValue({
        toolCallId: "test-tool-call",
        status: "done",
        ...UNUSED_TOOL_CALL_PARAMS,
      });
      mockGetState.mockReturnValue({
        session: { history: [], codeBlockApplyStates: { states: [] } },
        config: { config: {} },
        ui: { toolSettings: {} },
      });
    };

    const closedApplyState = (overrides: Partial<ApplyState>): ApplyState => ({
      streamId: "chat-stream",
      toolCallId: "test-tool-call",
      status: "closed",
      filepath: "test.ts",
      numDiffs: 0,
      ...overrides,
    });

    // dispatch された updateToolCallOutput の contextItems を取り出す
    const getOutputContextItems = () => {
      const calls = vi.mocked(updateToolCallOutput).mock.calls;
      expect(calls).toHaveLength(1);
      return calls[0][0].contextItems;
    };

    it("does not put the autoformatting diff into the tool output", async () => {
      setupAcceptedToolCall();

      const thunk = handleApplyStateUpdate(
        closedApplyState({
          autoFormatted: true,
          fileContent: "const a = 1;\nconst b = 2;\n",
        }),
      );
      await thunk(mockDispatch, mockGetState, mockExtra);

      const contextItems = getOutputContextItems();
      expect(contextItems[0].name).toBe("オートフォーマットが適用されました");
      // 旧実装はフォーマッタ差分（変更なし行を含め実質ファイル全体）を
      // この content に載せていた。コンテキスト圧迫のため廃止した。
      expect(contextItems[0].content).not.toContain("const a = 1;");
      expect(contextItems[0].content).toBe(
        "編集に成功しました（オートフォーマット適用済み）",
      );
    });

    it("reports a plain success message when nothing was autoformatted", async () => {
      setupAcceptedToolCall();

      const thunk = handleApplyStateUpdate(
        closedApplyState({ fileContent: "const a = 1;\n" }),
      );
      await thunk(mockDispatch, mockGetState, mockExtra);

      const contextItems = getOutputContextItems();
      expect(contextItems[0].name).toBe("編集成功");
      expect(contextItems[0].content).toBe("編集に成功しました");
    });
  });

  describe("auto-accept on done", () => {
    const multiEditTool = {
      type: "function",
      function: { name: BuiltInToolNames.MultiEdit },
      displayTitle: "Multi Edit",
      readonly: false,
      group: "Built-In",
      defaultToolPolicy: "allowedWithoutPermission",
    } satisfies Tool;

    const makeEditToolCallState = (
      overrides: Partial<ToolCallState> = {},
    ): ToolCallState => ({
      toolCallId: "test-tool-call",
      status: "calling",
      toolCall: {
        id: "test-tool-call",
        type: "function",
        function: { name: BuiltInToolNames.MultiEdit, arguments: "{}" },
      },
      parsedArgs: {},
      tool: multiEditTool,
      ...overrides,
    });

    const doneApplyState: ApplyState = {
      streamId: "chat-stream",
      toolCallId: "test-tool-call",
      status: "done",
      filepath: "test.txt",
      numDiffs: 1,
    };

    it("posts acceptDiff when toolSettings resolves to allowedWithoutPermission", async () => {
      vi.mocked(findToolCallById).mockReturnValue(makeEditToolCallState());
      mockGetState.mockReturnValue({
        session: { history: [], codeBlockApplyStates: { states: [] } },
        config: { config: {} },
        ui: {
          toolSettings: {
            [BuiltInToolNames.MultiEdit]: "allowedWithoutPermission",
          },
        },
      });

      const thunk = handleApplyStateUpdate(doneApplyState);
      await thunk(mockDispatch, mockGetState, mockExtra);

      expect(mockExtra.ideMessenger.post).toHaveBeenCalledWith("acceptDiff", {
        streamId: "chat-stream",
        filepath: "test.txt",
      });
    });

    it("posts acceptDiff when toolSettings is empty and the tool default is allowedWithoutPermission", async () => {
      vi.mocked(findToolCallById).mockReturnValue(makeEditToolCallState());
      mockGetState.mockReturnValue({
        session: { history: [], codeBlockApplyStates: { states: [] } },
        config: { config: {} },
        ui: { toolSettings: {} },
      });

      const thunk = handleApplyStateUpdate(doneApplyState);
      await thunk(mockDispatch, mockGetState, mockExtra);

      expect(mockExtra.ideMessenger.post).toHaveBeenCalledWith("acceptDiff", {
        streamId: "chat-stream",
        filepath: "test.txt",
      });
    });

    it("does not post acceptDiff when the tool is set to manual approval", async () => {
      vi.mocked(findToolCallById).mockReturnValue(
        makeEditToolCallState({
          tool: {
            ...multiEditTool,
            defaultToolPolicy: "allowedWithPermission",
          },
        }),
      );
      mockGetState.mockReturnValue({
        session: { history: [], codeBlockApplyStates: { states: [] } },
        config: { config: {} },
        ui: {
          toolSettings: {
            [BuiltInToolNames.MultiEdit]: "allowedWithPermission",
          },
        },
      });

      const thunk = handleApplyStateUpdate(doneApplyState);
      await thunk(mockDispatch, mockGetState, mockExtra);

      expect(mockExtra.ideMessenger.post).not.toHaveBeenCalledWith(
        "acceptDiff",
        expect.anything(),
      );
    });

    it("does not post acceptDiff for a canceled tool call", async () => {
      vi.mocked(findToolCallById).mockReturnValue(
        makeEditToolCallState({ status: "canceled" }),
      );
      mockGetState.mockReturnValue({
        session: { history: [], codeBlockApplyStates: { states: [] } },
        config: { config: {} },
        ui: { toolSettings: {} },
      });

      const thunk = handleApplyStateUpdate(doneApplyState);
      await thunk(mockDispatch, mockGetState, mockExtra);

      expect(mockExtra.ideMessenger.post).not.toHaveBeenCalledWith(
        "acceptDiff",
        expect.anything(),
      );
    });
  });

  describe("edge cases", () => {
    it("should handle apply state without toolCallId", async () => {
      const applyState: ApplyState = {
        streamId: "chat-stream",
        status: "streaming",
        filepath: "test.txt",
        numDiffs: 1,
      };

      const thunk = handleApplyStateUpdate(applyState);
      await thunk(mockDispatch, mockGetState, mockExtra);

      expect(updateApplyState).toHaveBeenCalledWith(applyState);
      expect(acceptToolCall).not.toHaveBeenCalled();
      expect(streamResponseAfterToolCall).not.toHaveBeenCalled();
    });

    it("should handle different status values", async () => {
      const statusValues: ApplyState["status"][] = [
        "not-started",
        "streaming",
        "done",
        "closed",
      ];

      for (const status of statusValues) {
        vi.clearAllMocks();

        const applyState: ApplyState = {
          streamId: "chat-stream",
          toolCallId: "test-tool-call",
          status,
          filepath: "test.txt",
          numDiffs: 1,
        };

        const thunk = handleApplyStateUpdate(applyState);
        await thunk(mockDispatch, mockGetState, mockExtra);

        expect(updateApplyState).toHaveBeenCalledWith(applyState);
      }
    });
  });
});

describe("applyForEditTool", () => {
  let mockDispatch: any;
  let mockGetState: any;
  let mockExtra: any;

  beforeEach(() => {
    vi.clearAllMocks();
    mockDispatch = vi.fn();
    mockGetState = vi.fn();
    mockExtra = {
      ideMessenger: {
        request: vi.fn(),
      },
    };
  });

  describe("successful application", () => {
    it("should successfully apply changes to file", async () => {
      const payload: ApplyToFilePayload & { toolCallId: string } = {
        toolCallId: "test-tool-call",
        streamId: "test-stream",
        filepath: "test.txt",
        text: "new content",
        isSearchAndReplace: true,
      };

      mockExtra.ideMessenger.request.mockResolvedValue({ status: "success" });

      const thunk = applyForEditTool(payload);
      await thunk(mockDispatch, mockGetState, mockExtra);

      expect(updateApplyState).toHaveBeenCalledWith({
        streamId: "test-stream",
        toolCallId: "test-tool-call",
        status: "not-started",
      });
      expect(mockDispatch).toHaveBeenCalledWith(
        expect.objectContaining({ type: "session/updateApplyState" }),
      );
      expect(mockExtra.ideMessenger.request).toHaveBeenCalledWith(
        "applyToFile",
        payload,
      );
    });
  });

  describe("error handling", () => {
    it("should handle IDE messenger request failure", async () => {
      const payload: ApplyToFilePayload & { toolCallId: string } = {
        toolCallId: "test-tool-call",
        streamId: "test-stream",
        filepath: "test.txt",
        text: "new content",
        isSearchAndReplace: true,
      };

      const toolCallState: ToolCallState = {
        toolCallId: "test-tool-call",
        status: "calling",
        ...UNUSED_TOOL_CALL_PARAMS,
      };
      const applyState: ApplyState = {
        status: "streaming",
        streamId: "test-stream",
      };

      vi.mocked(selectToolCallById).mockReturnValue(toolCallState);
      vi.mocked(selectApplyStateByToolCallId).mockReturnValue(applyState);
      mockGetState.mockReturnValue({});

      mockExtra.ideMessenger.request.mockRejectedValue(
        new Error("Request failed"),
      );

      const thunk = applyForEditTool(payload);
      await thunk(mockDispatch, mockGetState, mockExtra);

      expect(errorToolCall).toHaveBeenCalledWith({
        toolCallId: "test-tool-call",
      });
      expect(updateToolCallOutput).toHaveBeenCalledWith({
        toolCallId: "test-tool-call",
        contextItems: [
          {
            icon: "problems",
            name: "適用エラー",
            description: "変更の適用に失敗しました",
            content: `変更の適用に失敗しました`,
            hidden: false,
          },
        ],
      });
    });

    it("should handle IDE messenger error response", async () => {
      const payload: ApplyToFilePayload & { toolCallId: string } = {
        toolCallId: "test-tool-call",
        streamId: "test-stream",
        filepath: "test.txt",
        text: "new content",
        isSearchAndReplace: true,
      };

      const toolCallState: ToolCallState = {
        toolCallId: "test-tool-call",
        status: "calling",
        ...UNUSED_TOOL_CALL_PARAMS,
      };
      const applyState: ApplyState = {
        status: "streaming",
        streamId: "test-stream",
      };

      vi.mocked(selectToolCallById).mockReturnValue(toolCallState);
      vi.mocked(selectApplyStateByToolCallId).mockReturnValue(applyState);
      mockGetState.mockReturnValue({});

      mockExtra.ideMessenger.request.mockResolvedValue({ status: "error" });

      const thunk = applyForEditTool(payload);
      await thunk(mockDispatch, mockGetState, mockExtra);

      expect(errorToolCall).toHaveBeenCalledWith({
        toolCallId: "test-tool-call",
      });
      expect(updateToolCallOutput).toHaveBeenCalledWith({
        toolCallId: "test-tool-call",
        contextItems: [
          {
            icon: "problems",
            name: "適用エラー",
            description: "変更の適用に失敗しました",
            content: `変更の適用に失敗しました`,
            hidden: false,
          },
        ],
      });
    });

    it("should not error if tool call is not in calling state", async () => {
      const payload: ApplyToFilePayload & { toolCallId: string } = {
        toolCallId: "test-tool-call",
        streamId: "test-stream",
        filepath: "test.txt",
        text: "new content",
        isSearchAndReplace: true,
      };

      const toolCallState: ToolCallState = {
        toolCallId: "test-tool-call",
        status: "done",
        ...UNUSED_TOOL_CALL_PARAMS,
      };
      const applyState: ApplyState = {
        status: "streaming",
        streamId: "test-stream",
      };

      vi.mocked(selectToolCallById).mockReturnValue(toolCallState);
      vi.mocked(selectApplyStateByToolCallId).mockReturnValue(applyState);
      mockGetState.mockReturnValue({});

      mockExtra.ideMessenger.request.mockRejectedValue(
        new Error("Request failed"),
      );

      const thunk = applyForEditTool(payload);
      await thunk(mockDispatch, mockGetState, mockExtra);

      expect(errorToolCall).not.toHaveBeenCalled();
      expect(updateToolCallOutput).not.toHaveBeenCalled();
    });

    it("should not error if apply state is closed", async () => {
      const payload: ApplyToFilePayload & { toolCallId: string } = {
        toolCallId: "test-tool-call",
        streamId: "test-stream",
        filepath: "test.txt",
        text: "new content",
        isSearchAndReplace: true,
      };

      const toolCallState: ToolCallState = {
        toolCallId: "test-tool-call",
        status: "calling",
        ...UNUSED_TOOL_CALL_PARAMS,
      };
      const applyState: ApplyState = {
        status: "closed",
        streamId: "test-stream",
      }; // Already closed

      vi.mocked(selectToolCallById).mockReturnValue(toolCallState);
      vi.mocked(selectApplyStateByToolCallId).mockReturnValue(applyState);
      mockGetState.mockReturnValue({});

      mockExtra.ideMessenger.request.mockRejectedValue(
        new Error("Request failed"),
      );

      const thunk = applyForEditTool(payload);
      await thunk(mockDispatch, mockGetState, mockExtra);

      expect(errorToolCall).not.toHaveBeenCalled();
      expect(updateToolCallOutput).not.toHaveBeenCalled();
    });

    it("should not error if tool call state is not found", async () => {
      const payload: ApplyToFilePayload & { toolCallId: string } = {
        toolCallId: "test-tool-call",
        streamId: "test-stream",
        filepath: "test.txt",
        text: "new content",
        isSearchAndReplace: true,
      };

      vi.mocked(selectToolCallById).mockReturnValue(undefined); // Tool call not found
      vi.mocked(selectApplyStateByToolCallId).mockReturnValue({
        status: "streaming",
        streamId: "test-stream",
      });
      mockGetState.mockReturnValue({});

      mockExtra.ideMessenger.request.mockRejectedValue(
        new Error("Request failed"),
      );

      const thunk = applyForEditTool(payload);
      await thunk(mockDispatch, mockGetState, mockExtra);

      expect(errorToolCall).not.toHaveBeenCalled();
      expect(updateToolCallOutput).not.toHaveBeenCalled();
    });

    it("should not error if apply state is not found", async () => {
      const payload: ApplyToFilePayload & { toolCallId: string } = {
        toolCallId: "test-tool-call",
        streamId: "test-stream",
        filepath: "test.txt",
        text: "new content",
        isSearchAndReplace: true,
      };

      vi.mocked(selectApplyStateByToolCallId).mockReturnValue(undefined); // Apply state not found
      mockGetState.mockReturnValue({});

      mockExtra.ideMessenger.request.mockRejectedValue(
        new Error("Request failed"),
      );

      const thunk = applyForEditTool(payload);
      await thunk(mockDispatch, mockGetState, mockExtra);

      expect(errorToolCall).not.toHaveBeenCalled();
      expect(updateToolCallOutput).not.toHaveBeenCalled();
    });
  });

  describe("edge cases", () => {
    it("should handle different payload types", async () => {
      const payloads: (ApplyToFilePayload & { toolCallId: string })[] = [
        {
          toolCallId: "test-1",
          streamId: "stream-1",
          filepath: "file1.txt",
          text: "content 1",
          isSearchAndReplace: false,
        },
        {
          toolCallId: "test-2",
          streamId: "stream-2",
          filepath: "file2.js",
          text: "content 2",
          isSearchAndReplace: true,
        },
      ];

      for (const payload of payloads) {
        vi.clearAllMocks();
        mockExtra.ideMessenger.request.mockResolvedValue({ status: "success" });

        const thunk = applyForEditTool(payload);
        await thunk(mockDispatch, mockGetState, mockExtra);

        expect(mockExtra.ideMessenger.request).toHaveBeenCalledWith(
          "applyToFile",
          payload,
        );
        expect(updateApplyState).toHaveBeenCalledWith({
          streamId: payload.streamId,
          toolCallId: payload.toolCallId,
          status: "not-started",
        });
      }
    });
  });
});

test("handleApplyStateUpdate releases the edit tool lock when apply state is closed", async () => {
  const mockDispatch = vi.fn();
  const mockGetState = vi.fn(() => ({
    session: { history: [], codeBlockApplyStates: { states: [] } },
    config: { config: {} },
  })) as any;
  const mockExtra = {
    ideMessenger: { post: vi.fn(), request: vi.fn() },
  } as any;
  vi.mocked(findToolCallById).mockReturnValue(undefined);

  await acquireEditToolLock("edit-tool-call");

  let nextAcquired = false;
  const next = acquireEditToolLock("next-tool-call").then(() => {
    nextAcquired = true;
  });
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(nextAcquired).toBe(false);

  const thunk = handleApplyStateUpdate({
    streamId: "chat-stream",
    toolCallId: "edit-tool-call",
    status: "closed",
    filepath: "test.txt",
  });
  await thunk(mockDispatch, mockGetState, mockExtra);

  await next;
  expect(nextAcquired).toBe(true);
  releaseEditToolLock("next-tool-call");
});
