import { createAsyncThunk } from "@reduxjs/toolkit";
import { ContextItem } from "core";
import { acceptToolCall, updateToolCallOutput } from "../slices/sessionSlice";
import { ThunkApiType } from "../store";
import { findToolCallById } from "../util";

/**
 * This thunk is used to move a terminal command to the background
 * when the user clicks the "Move to background" link in the UI
 *
 * Core resolves the waiting runTerminalCommand call at once, so the
 * original tools/call waiter finishes and the existing turn continues.
 * The process keeps running.
 */
export const moveTerminalProcessToBackground = createAsyncThunk<
  void,
  { toolCallId: string },
  ThunkApiType
>(
  "chat/moveTerminalProcessToBackground",
  async ({ toolCallId }, { dispatch, getState, extra }) => {
    // Find the current tool call using utility function
    const state = getState();
    const toolCall = findToolCallById(state.session.history, toolCallId);

    if (!toolCall) {
      console.error("Could not find tool call with ID:", toolCallId);
      return;
    }

    // The command already finished: leave its real result alone
    if (toolCall.status !== "calling") {
      return;
    }

    // Find existing terminal output to preserve it
    const existingOutput = toolCall.output?.find(
      (item) => item.name === "Terminal",
    );
    const existingContent = existingOutput?.content || "";
    const commandId = existingOutput?.commandOutput?.id;

    // The command keeps running and its output is kept (bounded, and in a
    // file once it is long): the model reads it with read_command_output
    const id = commandId ? ` (id ${commandId})` : "";
    const status = `Command moved to background${id}. It keeps running. Output is still captured; read it with read_command_output and end it with stop_command.`;

    const contextItems: ContextItem[] = [
      {
        name: "Terminal",
        description: "Terminal command output",
        content: existingContent,
        status: status,
        ...(existingOutput?.commandOutput
          ? { commandOutput: existingOutput.commandOutput }
          : {}),
      },
    ];

    // Update the tool call output
    dispatch(
      updateToolCallOutput({
        toolCallId,
        contextItems,
      }),
    );

    // Resolve the waiting tools/call; the original turn continues from there
    await extra.ideMessenger.request("process/markAsBackgrounded", {
      toolCallId,
    });

    // Mark the tool call as "done" in the UI
    // This will set isRunning to false in RunTerminalCommand.tsx
    dispatch(acceptToolCall({ toolCallId }));
  },
);
