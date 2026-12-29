// File name: respondToQuestion.test.ts
// © 2026 Schwarzemona All rights reserved.
import type { ToolCallState } from "core";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { acceptToolCall, updateToolCallOutput } from "../slices/sessionSlice";
import { findToolCallById } from "../util";
import {
  formatQuestionAnswer,
  respondToQuestionThunk,
} from "./respondToQuestion";
import { streamResponseAfterToolCall } from "./streamResponseAfterToolCall";

vi.mock("../slices/sessionSlice", () => ({
  acceptToolCall: vi.fn(() => ({ type: "session/acceptToolCall" })),
  updateToolCallOutput: vi.fn(() => ({
    type: "session/updateToolCallOutput",
  })),
}));

vi.mock("../util", () => ({
  findToolCallById: vi.fn(),
}));

vi.mock("./streamResponseAfterToolCall", () => ({
  streamResponseAfterToolCall: vi.fn(() => ({
    type: "session/streamResponseAfterToolCall",
  })),
}));

function makeToolCallState(
  status: ToolCallState["status"],
  parsedArgs: Record<string, unknown>,
): ToolCallState {
  return {
    toolCallId: "tc1",
    status,
    toolCall: {
      id: "tc1",
      type: "function",
      function: { name: "ask_question", arguments: "{}" },
    },
    parsedArgs,
  };
}

describe("formatQuestionAnswer", () => {
  it("reports selected option with its index", () => {
    expect(formatQuestionAnswer("方針B", ["方針A", "方針B"])).toBe(
      'ユーザーが選択肢 2 を選択: "方針B"',
    );
  });

  it("reports free-form answer when options exist", () => {
    expect(formatQuestionAnswer("その他", ["方針A"])).toBe(
      'ユーザーが自由記述で回答: "その他"',
    );
  });

  it("reports plain answer without options", () => {
    expect(formatQuestionAnswer("いいえ")).toBe('ユーザーの回答: "いいえ"');
  });
});

describe("respondToQuestionThunk", () => {
  let mockDispatch: ReturnType<typeof vi.fn>;
  let mockGetState: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.clearAllMocks();
    mockDispatch = vi.fn(() => ({ unwrap: () => undefined }));
    mockGetState = vi.fn(() => ({ session: { history: [] } }));
  });

  it("finalizes a waiting question and resumes streaming", async () => {
    const toolCallState = makeToolCallState("calling", {
      question: "どの方針で進めますか?",
      options: ["方針A", "方針B"],
    });
    vi.mocked(findToolCallById).mockReturnValue(toolCallState);

    const thunk = respondToQuestionThunk({
      toolCallId: "tc1",
      answer: "方針A",
    });
    await thunk(mockDispatch as never, mockGetState as never, {} as never);

    expect(updateToolCallOutput).toHaveBeenCalledWith({
      toolCallId: "tc1",
      contextItems: [
        expect.objectContaining({
          content: 'ユーザーが選択肢 1 を選択: "方針A"',
        }),
      ],
    });
    expect(acceptToolCall).toHaveBeenCalledWith({ toolCallId: "tc1" });
    expect(streamResponseAfterToolCall).toHaveBeenCalledWith({
      toolCallId: "tc1",
    });
  });

  it("ignores answers for calls that are no longer waiting", async () => {
    const toolCallState = makeToolCallState("done", { question: "q" });
    vi.mocked(findToolCallById).mockReturnValue(toolCallState);

    const thunk = respondToQuestionThunk({ toolCallId: "tc1", answer: "a" });
    await thunk(mockDispatch as never, mockGetState as never, {} as never);

    expect(updateToolCallOutput).not.toHaveBeenCalled();
    expect(acceptToolCall).not.toHaveBeenCalled();
    expect(streamResponseAfterToolCall).not.toHaveBeenCalled();
  });

  it("ignores answers for missing tool calls", async () => {
    vi.mocked(findToolCallById).mockReturnValue(undefined);

    const thunk = respondToQuestionThunk({
      toolCallId: "missing",
      answer: "a",
    });
    await thunk(mockDispatch as never, mockGetState as never, {} as never);

    expect(updateToolCallOutput).not.toHaveBeenCalled();
  });
});
