import { ApplyState, ApplyToFilePayload, ToolCallState } from "core";
import { EDIT_MODE_STREAM_ID } from "core/edit/constants";
import { EditNotAppliedReason } from "core/edit/editFailure";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { logAgentModeEditOutcome } from "../../util/editOutcomeLogger";
import {
  selectApplyStateByToolCallId,
  selectToolCallById,
} from "../selectors/selectToolCalls";
import { updateEditStateApplyState } from "../slices/editState";
import {
  acceptToolCall,
  cancelToolCall,
  errorToolCall,
  setActive,
  updateApplyState,
  updateToolCallOutput,
} from "../slices/sessionSlice";
import { findToolCallById, logToolUsage } from "../util";
import { exitEdit } from "./edit";
import {
  captureApplyTurnSignal,
  clearApplyTurnSignal,
} from "./applyTurnSignals";
import {
  applyForEditTool,
  handleApplyStateUpdate,
} from "./handleApplyStateUpdate";
import { streamResponseAfterToolCall } from "./streamResponseAfterToolCall";

// Mock dependencies
vi.mock("../../util/editOutcomeLogger", () => ({
  logAgentModeEditOutcome: vi.fn(),
}));

vi.mock("../selectors/selectToolCalls", () => ({
  selectApplyStateByToolCallId: vi.fn(),
  selectToolCallById: vi.fn(),
}));

vi.mock("../slices/editState", () => ({
  updateEditStateApplyState: vi.fn(() => ({
    type: "editState/updateApplyState",
  })),
}));

vi.mock("../slices/sessionSlice", () => ({
  acceptToolCall: vi.fn(() => ({ type: "session/acceptToolCall" })),
  cancelToolCall: vi.fn(() => ({ type: "session/cancelToolCall" })),
  errorToolCall: vi.fn(() => ({ type: "session/errorToolCall" })),
  setActive: vi.fn(() => ({ type: "session/setActive" })),
  updateApplyState: vi.fn(() => ({ type: "session/updateApplyState" })),
  updateToolCallOutput: vi.fn(() => ({ type: "session/updateToolCallOutput" })),
}));

vi.mock("../util", () => ({
  findToolCallById: vi.fn(),
  logToolUsage: vi.fn(),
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
    clearApplyTurnSignal("test-tool-call");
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

      expect(logToolUsage).toHaveBeenCalledWith(
        toolCallState,
        true,
        true,
        mockExtra.ideMessenger,
      );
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

  describe("accepting a finished edit", () => {
    const done: ApplyState = {
      streamId: "chat-stream",
      toolCallId: "call",
      status: "done",
      filepath: "test.txt",
      numDiffs: 1,
    };

    async function finish(editsLevel: string, setting: string, loop?: object) {
      vi.mocked(findToolCallById).mockReturnValue({
        ...UNUSED_TOOL_CALL_PARAMS,
        toolCallId: "call",
        status: "calling",
      } as ToolCallState);
      mockGetState.mockReturnValue({
        session: { history: [], loop },
        ui: {
          policyLevels: { edits: editsLevel },
          toolSettings: { unused: setting },
        },
      });
      await handleApplyStateUpdate(done)(mockDispatch, mockGetState, mockExtra);
      return mockExtra.ideMessenger.post.mock.calls.filter(
        ([name]: [string]) => name === "acceptDiff",
      ).length;
    }

    it("a loop's item never waits on a diff", async () => {
      expect(
        await finish("manual", "allowedWithPermission", {
          current: { kind: "item" },
        }),
      ).toBe(1);
    });

    it("Permissive accepts it without waiting for a click", async () => {
      expect(await finish("permissive", "allowedWithPermission")).toBe(1);
    });

    it("Cautious and Manual leave the diff for review", async () => {
      expect(await finish("cautious", "allowedWithPermission")).toBe(0);
      expect(await finish("manual", "allowedWithPermission")).toBe(0);
    });

    it("a tool set to run without asking still accepts it", async () => {
      expect(await finish("manual", "allowedWithoutPermission")).toBe(1);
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

      expect(logToolUsage).toHaveBeenCalledWith(
        toolCallState,
        true,
        true,
        mockExtra.ideMessenger,
      );
      expect(logAgentModeEditOutcome).toHaveBeenCalledWith(
        [],
        {},
        toolCallState,
        newApplyState,
        true,
        mockExtra.ideMessenger,
      );
      expect(acceptToolCall).toHaveBeenCalledWith({
        toolCallId: "test-tool-call",
      });
      expect(streamResponseAfterToolCall).toHaveBeenCalledWith({
        toolCallId: "test-tool-call",
      });
    });

    it("does not start the turn again when Stop already ended it", async () => {
      const toolCallState: ToolCallState = {
        toolCallId: "test-tool-call",
        status: "done",
        ...UNUSED_TOOL_CALL_PARAMS,
      };
      const newApplyState = { streamId: "chat-stream" };
      const stopped = new AbortController();
      stopped.abort();

      vi.mocked(findToolCallById).mockReturnValue(toolCallState);
      mockGetState.mockReturnValue({
        session: {
          history: [],
          streamAborter: stopped,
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

      expect(setActive).not.toHaveBeenCalled();
      expect(streamResponseAfterToolCall).not.toHaveBeenCalled();
    });

    it("does not start the turn again after Stop replaced the abort controller", async () => {
      const toolCallState: ToolCallState = {
        toolCallId: "test-tool-call",
        status: "done",
        ...UNUSED_TOOL_CALL_PARAMS,
      };
      const newApplyState = { streamId: "chat-stream" };
      const stopped = new AbortController();
      stopped.abort();
      captureApplyTurnSignal("test-tool-call", stopped.signal);

      vi.mocked(findToolCallById).mockReturnValue(toolCallState);
      mockGetState.mockReturnValue({
        session: {
          history: [],
          streamAborter: new AbortController(),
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

      expect(setActive).not.toHaveBeenCalled();
      expect(streamResponseAfterToolCall).not.toHaveBeenCalled();
    });

    it("says so when the save actions removed a line the edit added", async () => {
      const toolCallState: ToolCallState = {
        toolCallId: "test-tool-call",
        status: "done",
        toolCall: {
          id: "test-tool-call",
          type: "function",
          function: { name: "multi_edit", arguments: "{}" },
        },
        parsedArgs: {
          filepath: "test.txt",
          edits: [{ new_string: 'import { join } from "node:path";' }],
        },
      };
      vi.mocked(findToolCallById).mockReturnValue(toolCallState);
      mockGetState.mockReturnValue({
        session: { history: [], codeBlockApplyStates: { states: [] } },
        config: { config: {} },
      });

      await handleApplyStateUpdate({
        streamId: "chat-stream",
        toolCallId: "test-tool-call",
        status: "closed",
        filepath: "test.txt",
        numDiffs: 0,
        fileContent: "export const x = 1;\n",
        autoFormattingDiff: '-import { join } from "node:path";',
      })(mockDispatch, mockGetState, mockExtra);

      const items = vi
        .mocked(updateToolCallOutput)
        .mock.calls.flatMap(([arg]) => arg.contextItems ?? []);
      const note = items.find((i) => i.name === "Edit changed by save actions");
      expect(note?.content).toContain('import { join } from "node:path";');
      expect(note?.content).toContain("organize imports");
    });

    it("adds no such note when the added lines are all still there", async () => {
      const toolCallState: ToolCallState = {
        toolCallId: "test-tool-call",
        status: "done",
        toolCall: {
          id: "test-tool-call",
          type: "function",
          function: { name: "multi_edit", arguments: "{}" },
        },
        parsedArgs: { edits: [{ new_string: "export const x = 1;" }] },
      };
      vi.mocked(findToolCallById).mockReturnValue(toolCallState);
      mockGetState.mockReturnValue({
        session: { history: [], codeBlockApplyStates: { states: [] } },
        config: { config: {} },
      });

      await handleApplyStateUpdate({
        streamId: "chat-stream",
        toolCallId: "test-tool-call",
        status: "closed",
        filepath: "test.txt",
        numDiffs: 0,
        fileContent: "export const x = 1;\n",
        autoFormattingDiff: "+trailing",
      })(mockDispatch, mockGetState, mockExtra);

      const items = vi
        .mocked(updateToolCallOutput)
        .mock.calls.flatMap(([arg]) => arg.contextItems ?? []);
      expect(items.some((i) => i.name === "Edit changed by save actions")).toBe(
        false,
      );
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

      expect(logToolUsage).toHaveBeenCalledWith(
        toolCallState,
        false,
        true,
        mockExtra.ideMessenger,
      );
      expect(logAgentModeEditOutcome).toHaveBeenCalledWith(
        [],
        {},
        toolCallState,
        newApplyState,
        false,
        mockExtra.ideMessenger,
      );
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
      // The usage log records the tool's result: the edit failed
      expect(logToolUsage).toHaveBeenCalledWith(
        toolCallState,
        true,
        false,
        mockExtra.ideMessenger,
      );
    });

    it("an errored edit in edit mode is logged as a failure", async () => {
      const toolCallState: ToolCallState = {
        toolCallId: "test-tool-call",
        status: "errored",
        ...UNUSED_TOOL_CALL_PARAMS,
      };
      vi.mocked(findToolCallById).mockReturnValue(toolCallState);
      mockGetState.mockReturnValue({ session: { history: [] } });

      await handleApplyStateUpdate({
        streamId: EDIT_MODE_STREAM_ID,
        toolCallId: "test-tool-call",
        status: "closed",
        filepath: "test.txt",
        numDiffs: 1,
      })(mockDispatch, mockGetState, mockExtra);

      expect(logToolUsage).toHaveBeenCalledWith(
        toolCallState,
        true,
        false,
        mockExtra.ideMessenger,
      );
    });

    it("a call that failed and said nothing says no cause is known, never the bare 'Failed to edit'", async () => {
      const toolCallState: ToolCallState = {
        toolCallId: "test-tool-call",
        status: "errored",
        toolCall: {
          id: "test-tool-call",
          type: "function",
          function: { name: "multi_edit", arguments: "{}" },
        },
        parsedArgs: { filepath: "src/a.ts" },
      };
      vi.mocked(findToolCallById).mockReturnValue(toolCallState);
      mockGetState.mockReturnValue({
        session: { history: [], codeBlockApplyStates: { states: [] } },
        config: { config: {} },
      });

      await handleApplyStateUpdate({
        streamId: "chat-stream",
        toolCallId: "test-tool-call",
        status: "closed",
      })(mockDispatch, mockGetState, mockExtra);

      const content =
        vi.mocked(updateToolCallOutput).mock.calls[0][0].contextItems[0]
          .content;
      expect(content).toBe(
        "multi_edit did not change src/a.ts: the apply step failed and gave no reason.\nAn apply that fails can stop part-way, so src/a.ts may hold part of this edit. Tell the person that the apply step failed.",
      );
      expect(content).not.toMatch(/Failed to edit/);
    });

    it("a diff rejected in the editor cancels the call: it is not reported as a successful edit", async () => {
      const toolCallState: ToolCallState = {
        toolCallId: "test-tool-call",
        status: "calling",
        ...UNUSED_TOOL_CALL_PARAMS,
      };
      vi.mocked(findToolCallById).mockReturnValue(toolCallState);
      mockGetState.mockReturnValue({
        session: { history: [], codeBlockApplyStates: { states: [] } },
        config: { config: {} },
      });

      await handleApplyStateUpdate({
        streamId: "chat-stream",
        toolCallId: "test-tool-call",
        status: "closed",
        filepath: "test.txt",
        rejected: true,
      })(mockDispatch, mockGetState, mockExtra);

      expect(cancelToolCall).toHaveBeenCalledWith({
        toolCallId: "test-tool-call",
      });
      expect(acceptToolCall).not.toHaveBeenCalled();
      expect(updateToolCallOutput).not.toHaveBeenCalled();
      expect(streamResponseAfterToolCall).not.toHaveBeenCalled();
      expect(logToolUsage).toHaveBeenCalledWith(
        toolCallState,
        false,
        true,
        mockExtra.ideMessenger,
      );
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

      expect(logToolUsage).not.toHaveBeenCalled();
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

      expect(logAgentModeEditOutcome).not.toHaveBeenCalled();
      expect(acceptToolCall).toHaveBeenCalledWith({
        toolCallId: "test-tool-call",
      });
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
    clearApplyTurnSignal("test-tool-call");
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
      // The error's own text reaches the model, with what to do next
      expect(updateToolCallOutput).toHaveBeenCalledWith({
        toolCallId: "test-tool-call",
        contextItems: [
          {
            icon: "problems",
            name: "Apply Error",
            description: "Failed to apply changes",
            content:
              "unused did not change test.txt: the apply step failed.\nRequest failed.\nAn apply that fails can stop part-way, so test.txt may hold part of this edit. Tell the person that the apply step failed.",
            hidden: false,
          },
        ],
      });
    });

    it("names the cause the IDE returned: the file changed since it was read", async () => {
      const payload: ApplyToFilePayload & { toolCallId: string } = {
        toolCallId: "test-tool-call",
        streamId: "test-stream",
        filepath: "file:///w/src/a.ts",
        text: "new content",
        isSearchAndReplace: true,
      };
      vi.mocked(selectToolCallById).mockReturnValue({
        toolCallId: "test-tool-call",
        status: "calling",
        toolCall: {
          id: "test-tool-call",
          type: "function",
          function: { name: "single_find_and_replace", arguments: "{}" },
        },
        parsedArgs: { filepath: "src/a.ts" },
      });
      vi.mocked(selectApplyStateByToolCallId).mockReturnValue({
        status: "streaming",
        streamId: "test-stream",
      });
      mockGetState.mockReturnValue({});
      mockExtra.ideMessenger.request.mockResolvedValue({
        status: "success",
        content: { notApplied: EditNotAppliedReason.FileChanged },
      });

      await applyForEditTool(payload)(mockDispatch, mockGetState, mockExtra);

      expect(errorToolCall).toHaveBeenCalledWith({
        toolCallId: "test-tool-call",
      });
      // The path is the one the model gave, not the URI
      expect(
        vi.mocked(updateToolCallOutput).mock.calls[0][0].contextItems[0]
          .content,
      ).toBe(
        "single_find_and_replace did not change src/a.ts: the file changed since it was read (it was typed in, or changed on disk). Nothing from this call was written.\nsrc/a.ts changed after this edit read it, so the edit was built from text that is no longer there. Read src/a.ts with read_file and build the edit from what it holds now.",
      );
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
            name: "Apply Error",
            description: "Failed to apply changes",
            content:
              "unused did not change test.txt: the apply step failed and gave no reason.\nAn apply that fails can stop part-way, so test.txt may hold part of this edit. Tell the person that the apply step failed.",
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
