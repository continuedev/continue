import { BuiltInToolNames } from "core/tools/builtIn";
import { ContinueError, ContinueErrorReason } from "core/util/errors";
import { STUCK_NOTE_MARK } from "core/util/stuckNotes";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createMockStore, getEmptyRootState } from "../../util/test/mockStore";
import { RootState } from "../store";
import { callToolById } from "./callToolById";

vi.mock("../../util/clientTools/callClientTool", () => ({
  callClientTool: vi.fn(),
}));

vi.mock("./streamResponseAfterToolCall", () => ({
  streamResponseAfterToolCall: vi.fn(() => async () => ({})),
}));

function taskCall(
  id: string,
  action: string,
  status: "generated" | "errored",
  output?: string,
) {
  return {
    toolCallId: id,
    toolCall: {
      id,
      type: "function" as const,
      function: {
        name: BuiltInToolNames.TaskList,
        arguments: JSON.stringify({ action }),
      },
    },
    parsedArgs: { action },
    status,
    ...(output
      ? {
          output: [
            {
              name: "Tool Call Error",
              description: "Tool Call Failed",
              content: output,
            },
          ],
        }
      : {}),
  };
}

function storeWithCalls(
  calls: ReturnType<typeof taskCall>[],
): ReturnType<typeof createMockStore> {
  const state = getEmptyRootState();
  state.config.config.selectedModelByRole.chat = {
    title: "Test model",
    model: "test-model",
    provider: "anthropic",
    underlyingProviderName: "anthropic",
  };
  state.session.isStreaming = true;
  state.session.history = [
    { message: { id: "u1", role: "user", content: "list" }, contextItems: [] },
    {
      message: { id: "a1", role: "assistant", content: "" },
      contextItems: [],
      toolCallStates: calls,
    },
  ] as never;
  return createMockStore(state);
}

describe("callToolById stuck notes for client-side tools", () => {
  afterEach(() => {
    delete process.env.CONTINUE_CLI_DISABLE_STUCK_NOTES;
  });

  it("appends a stuck note when a client-side tool fails the same way again", async () => {
    const { callClientTool } =
      await import("../../util/clientTools/callClientTool");
    vi.mocked(callClientTool).mockResolvedValue({
      output: undefined,
      respondImmediately: true,
      error: new ContinueError(
        ContinueErrorReason.Unspecified,
        "Cannot find module 'x'",
      ),
    });

    const first = storeWithCalls([taskCall("t1", "show", "generated")]);
    await first.dispatch(callToolById({ toolCallId: "t1" }) as never);
    const firstOut = (first.getState() as RootState).session.history[1]
      .toolCallStates![0].output![0].content;
    expect(firstOut).not.toContain(STUCK_NOTE_MARK);

    const second = storeWithCalls([
      taskCall(
        "t1",
        "show",
        "errored",
        "task_list failed with the message: Cannot find module 'x'",
      ),
      taskCall("t2", "hide", "generated"),
    ]);
    await second.dispatch(callToolById({ toolCallId: "t2" }) as never);
    const secondOut = (second.getState() as RootState).session.history[1]
      .toolCallStates![1].output![0].content;
    expect(secondOut).toContain(STUCK_NOTE_MARK);
    expect(secondOut).toContain("same error");
  });

  it("does not append a note when CONTINUE_CLI_DISABLE_STUCK_NOTES=1", async () => {
    process.env.CONTINUE_CLI_DISABLE_STUCK_NOTES = "1";
    const { callClientTool } =
      await import("../../util/clientTools/callClientTool");
    vi.mocked(callClientTool).mockResolvedValue({
      output: undefined,
      respondImmediately: true,
      error: new ContinueError(
        ContinueErrorReason.Unspecified,
        "Cannot find module 'x'",
      ),
    });

    const store = storeWithCalls([
      taskCall(
        "t1",
        "show",
        "errored",
        "task_list failed with the message: Cannot find module 'x'",
      ),
      taskCall("t2", "hide", "generated"),
    ]);
    await store.dispatch(callToolById({ toolCallId: "t2" }) as never);
    const out = (store.getState() as RootState).session.history[1]
      .toolCallStates![1].output![0].content;
    expect(out).not.toContain(STUCK_NOTE_MARK);
  });
});
