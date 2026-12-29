// File name: moveTerminalProcessToBackground.test.ts
// © 2026 Schwarzemona All rights reserved.
// © 2026 Schwarzemona All rights reserved.
import { describe, expect, it, vi } from "vitest";
import {
  abortStream,
  acceptToolCall,
  updateToolCallOutput,
} from "../slices/sessionSlice";
import { moveTerminalProcessToBackground } from "./moveTerminalProcessToBackground";

/** dispatch へ渡された Redux アクションだけを取り出す */
type UpdateToolCallOutputAction = ReturnType<typeof updateToolCallOutput>;

function selectDispatchedActions(dispatch: ReturnType<typeof vi.fn>) {
  return dispatch.mock.calls
    .map(([action]) => action)
    .filter(
      (action): action is { type: string } =>
        typeof action === "object" &&
        action !== null &&
        "type" in action &&
        typeof action.type === "string",
    );
}

describe("moveTerminalProcessToBackground", () => {
  it("LLM へ返すツール応答の本文にはツールコール ID だけを載せる", async () => {
    const toolCallId = "background-tool-call";
    const history = [
      {
        message: {
          id: "assistant-1",
          role: "assistant" as const,
          content: "run terminal",
        },
        toolCallStates: [
          {
            toolCallId,
            status: "calling" as const,
            toolCall: {
              id: toolCallId,
              function: {
                name: "run_terminal_command",
                arguments: JSON.stringify({ command: "node -e ''" }),
              },
              type: "function" as const,
            },
            output: [
              {
                name: "端末",
                description: "端末コマンド出力",
                content: "previous output",
                status: "",
              },
            ],
          },
        ],
      },
    ];

    const dispatch = vi.fn((action: unknown) => action);
    const getState = vi.fn(() => ({
      session: { history },
    }));
    const request = vi.fn(async () => undefined);
    const extra = {
      ideMessenger: {
        request,
      },
    };

    await moveTerminalProcessToBackground({ toolCallId })(
      dispatch,
      getState as never,
      extra as never,
    );

    const dispatchedActions = selectDispatchedActions(dispatch);
    const outputActions = dispatchedActions.filter(
      (action): action is UpdateToolCallOutputAction =>
        action.type === updateToolCallOutput.type,
    );

    expect(outputActions).toHaveLength(2);
    for (const action of outputActions) {
      expect(action.payload.contextItems[0]?.content).toBe(toolCallId);
    }

    expect(dispatchedActions.map((action) => action.type)).toEqual([
      moveTerminalProcessToBackground.pending.type,
      abortStream.type,
      updateToolCallOutput.type,
      acceptToolCall.type,
      updateToolCallOutput.type,
      moveTerminalProcessToBackground.fulfilled.type,
    ]);
    expect(request).toHaveBeenCalledWith("process/markAsBackgrounded", {
      toolCallId,
    });
  });
});
