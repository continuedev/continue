import { createAsyncThunk } from "@reduxjs/toolkit";
import { BuiltInToolNames } from "core/tools/builtIn";
import { findResumableTurn } from "../../util/resumeTurn";
import {
  selectPendingToolCalls,
  selectToolCallsByStatus,
} from "../selectors/selectToolCalls";
import {
  cancelToolCall,
  pauseQueuedMessages,
  updateToolCallOutput,
} from "../slices/sessionSlice";
import { ThunkApiType } from "../store";
import { logToolUsage } from "../util";
import {
  findBackgroundedTerminalCalls,
  stoppedBackgroundOutput,
} from "../../util/backgroundedTerminals";
import { cancelStream } from "./cancelStream";
import { chooseLoopMode, resumeLoopThunk, stopLoopThunk } from "./loop";
import { roundsRaise } from "core/util/loopWaiting";
import { resumeTurn } from "./resumeTurn";
import { boundText, isTimedOut, requestWithin } from "./toolCheck";
import { selectTurnBusy } from "./turnWaits";

/*
 * The Command Palette's actions on the chat (NI13). Each is what its button
 * does, so a command and the button cannot drift apart, and answers whether
 * there was anything to act on, for the extension to say so when not.
 */

/**
 * The Stop button: running tools are ended and the reply is cancelled
 * (LumpToolbar's "Stop" and "Stop Terminal"). A terminal command is killed;
 * another tool is asked to stop (`tools/cancel`: tools that take an abort
 * signal, such as MCP calls, do) and the call is marked cancelled, whatever
 * the tool does after that. With `leaveRunning` the tools are left alone and
 * only the reply is cancelled: their results are kept for the next request.
 */
export const stopResponseThunk = createAsyncThunk<
  boolean,
  { leaveRunning?: boolean } | undefined,
  ThunkApiType
>("palette/stopResponse", async (options, { dispatch, getState, extra }) => {
  const state = getState();
  const leaveRunning = options?.leaveRunning === true;
  const running = leaveRunning ? [] : selectToolCallsByStatus(state, "calling");
  const terminals = running.filter(
    (call) =>
      call.toolCall?.function?.name === BuiltInToolNames.RunTerminalCommand,
  );
  const others = running.filter((call) => !terminals.includes(call));
  const backgrounded = leaveRunning
    ? []
    : findBackgroundedTerminalCalls(state.session.history);
  // Includes the gap after a tool result: the continuation marks the turn
  // busy before the next request starts, so Stop still cancels it.
  // Check before killing a calling terminal: that kill marks the call
  // canceled, and the turn would otherwise look idle.
  const streaming = selectTurnBusy(getState());
  await Promise.all(
    others.map(async (call) => {
      // The call is over as far as the chat goes; the tool may still finish
      dispatch(cancelToolCall({ toolCallId: call.toolCallId }));
      logToolUsage(call, false, true, extra.ideMessenger);
      try {
        await requestWithin(extra.ideMessenger, "cancel", "tools/cancel", {
          toolCallId: call.toolCallId,
        });
      } catch (error) {
        console.error(`Failed to cancel tool call ${call.toolCallId}:`, error);
      }
    }),
  );
  await Promise.all(
    terminals.map(async (call) => {
      try {
        const reply = await requestWithin(
          extra.ideMessenger,
          "cancel",
          "process/killTerminalProcess",
          { toolCallId: call.toolCallId },
        );
        if (isTimedOut(reply)) {
          extra.ideMessenger.post("showToast", [
            "warning",
            `The extension did not confirm within ${boundText("cancel")} that the command was ended. Check the terminal, and end it there if it still runs.`,
          ]);
        }
        dispatch(cancelToolCall({ toolCallId: call.toolCallId }));
        logToolUsage(call, false, true, extra.ideMessenger);
      } catch (error) {
        console.error(
          `Failed to cancel terminal command ${call.toolCallId}:`,
          error,
        );
      }
    }),
  );
  await Promise.all(
    backgrounded.map(async (call) => {
      try {
        await extra.ideMessenger.request("process/killTerminalProcess", {
          toolCallId: call.toolCallId,
        });
        dispatch(
          updateToolCallOutput({
            toolCallId: call.toolCallId,
            contextItems: stoppedBackgroundOutput(call),
          }),
        );
      } catch (error) {
        console.error(
          `Failed to stop backgrounded terminal command ${call.toolCallId}:`,
          error,
        );
      }
    }),
  );
  if (streaming) await dispatch(cancelStream());
  // After approval wait, isStreaming is already false while a tool is
  // calling. Stop still ends the person's turn, so a waiting queue pauses.
  if (getState().session.queuedMessages.length) {
    dispatch(pauseQueuedMessages());
  }
  return (
    terminals.length > 0 ||
    others.length > 0 ||
    backgrounded.length > 0 ||
    streaming
  );
});

/** Resume under a stopped, failed or interrupted turn (ResumeResponse). */
export const resumeResponseThunk = createAsyncThunk<
  boolean,
  undefined,
  ThunkApiType
>("palette/resumeResponse", async (_, { dispatch, getState }) => {
  const state = getState();
  if (
    state.session.isStreaming ||
    selectPendingToolCalls(state).length > 0 ||
    !findResumableTurn(state.session.history)
  ) {
    return false;
  }
  await dispatch(resumeTurn());
  return true;
});

export type StartLoopResult = "resumed" | "chosen" | "running" | "needs-limit";

/**
 * Start Loop: a stopped loop that can go on is resumed (the loop strip's
 * Resume); otherwise Loop is picked in the mode picker, and the plan the next
 * message presents starts it. A loop already going is left alone.
 */
export const startLoopFromPaletteThunk = createAsyncThunk<
  StartLoopResult,
  undefined,
  ThunkApiType
>("palette/startLoop", async (_, { dispatch, getState }) => {
  const { loop } = getState().session;
  if (loop && loop.status !== "stopped") return "running";
  // Stopped at its rounds limit: a plain resume would stop again at once, so
  // the panel (already shown) offers the higher limit
  if (loop && roundsRaise(loop)) return "needs-limit";
  if (loop && loop.stopReason !== "done") {
    await dispatch(resumeLoopThunk());
    return "resumed";
  }
  await dispatch(chooseLoopMode());
  return "chosen";
});

/** The loop strip's Stop: after the running item, or the wave's workers now. */
export const stopLoopFromPaletteThunk = createAsyncThunk<
  boolean,
  undefined,
  ThunkApiType
>("palette/stopLoop", async (_, { dispatch, getState }) => {
  const { loop } = getState().session;
  if (!loop || loop.status === "stopped" || loop.stopRequested) return false;
  await dispatch(stopLoopThunk());
  return true;
});
