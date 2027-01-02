import { createAsyncThunk, unwrapResult } from "@reduxjs/toolkit";
import { ContextItem, McpUiState, ToolCallState } from "core";
import {
  editFailureCauseOf,
  editFailureResult,
  isIdeEditTool,
} from "core/edit/editFailure";
import { contextClassFor } from "core/llm/contextThresholds";
import { CLIENT_TOOLS_IMPLS } from "core/tools/builtIn";
import {
  flagToolOutput,
  stripsHiddenCharacters,
} from "core/tools/permissions/injection";
import { nearContextLimit } from "core/tools/readDedup";
import { dedupIdeReadOutput } from "core/tools/readDedupIde";
import { afterNewestSummary } from "core/tools/readDedupWindow";
import {
  CHECKPOINT_TOOL_NAMES,
  resolveCheckpointTargets,
} from "core/util/checkpoints";
import { DEDUP_FILE_READS_DEFAULT } from "core/util/constants";
import { ContinueError, ContinueErrorReason } from "core/util/errors";

import {
  announceEvictedCheckpoints,
  snapshotForEditor,
} from "../../util/editorCheckpoint";
import { IIdeMessenger } from "../../context/IdeMessenger";
import { callClientTool } from "../../util/clientTools/callClientTool";
import { withClientStuckNote } from "../../util/clientTools/stuckNote";
import {
  allowOutsideWorkspaceOf,
  allowSecretFilesOf,
} from "../../util/outsideEdits";
import { runawayActionForLevel } from "../../util/runawayAction";
import { selectSelectedChatModel } from "../slices/configSlice";
import {
  acceptToolCall,
  addCheckpointSnapshot,
  errorToolCall,
  setInactive,
  setToolCallCalling,
  updateToolCallOutput,
} from "../slices/sessionSlice";
import { AppThunkDispatch, RootState, ThunkApiType } from "../store";
import { findToolCallById, logToolUsage } from "../util";
import { requestContextStart } from "../util/buildChatRequest";
import { streamResponseAfterToolCall } from "./streamResponseAfterToolCall";
import { noteWait } from "./turnWaits";

export const callToolById = createAsyncThunk<
  void,
  { toolCallId: string; isAutoApproved?: boolean; depth?: number },
  ThunkApiType
>("chat/callTool", async (inputs, { dispatch, extra, getState }) => {
  const { toolCallId, isAutoApproved, depth = 0 } = inputs;

  const state = getState();
  const toolCallState = findToolCallById(state.session.history, toolCallId);
  if (!toolCallState) {
    console.warn(`Tool call with ID ${toolCallId} not found`);
    return;
  }

  if (toolCallState.status !== "generated") {
    return;
  }

  // A call the decision timer was holding, answered by the person before its
  // window ended: the trail records it with the timer's outcome. A window that
  // ends is recorded by lapseToolCall, which runs the call with isAutoApproved.
  const heldByTimer = toolCallState.askTimer;
  if (heldByTimer && !heldByTimer.kept && !isAutoApproved) {
    void extra.ideMessenger.request("audit/timer", {
      callId: toolCallId,
      resolved: {
        outcome: heldByTimer.proposed === "allow" ? "confirmed" : "overridden",
        final: "allow",
      },
      held: { proposed: heldByTimer.proposed, seconds: heldByTimer.seconds },
    });
  }

  const selectedChatModel = selectSelectedChatModel(state);

  if (!selectedChatModel) {
    throw new Error("No model selected");
  }

  // Stop (or a new session) aborts this signal while the tool runs. The tool
  // itself is not interrupted, but its result must not restart the agent loop.
  const streamAbortSignal = state.session.streamAborter.signal;
  // The request that produced this call. An edit's result is written when the
  // editor reports the apply, which can be after the next request has begun
  // (the other calls of the reply finished first): the turn must not then be
  // ended under that request, or its reply is cut ("streaming was already off").
  const requestAtStart = state.session.streamActivity?.sentAt;
  const newerRequestStarted = () => {
    const now = getState().session.streamActivity?.sentAt;
    return now !== undefined && now !== requestAtStart;
  };
  // After an endTurn tool, afterToolCall has already set streaming off. If a
  // later turn is preparing or streaming by the time this call finishes, that
  // turn owns the stream: ending it here cuts the reply ("streaming was
  // already off"). A Loop item after present_plan hit that race.
  const laterTurnOwnsStream = () => {
    const now = getState().session;
    return newerRequestStarted() || !!now.preparing || now.isStreaming;
  };

  dispatch(
    setToolCallCalling({
      toolCallId,
    }),
  );

  // Snapshot the files this call may change, so the turn can be rolled back
  await snapshotBeforeEdit(toolCallState, state.session.history, {
    dispatch,
    getState,
    ideMessenger: extra.ideMessenger,
    allowOutside: allowOutsideWorkspaceOf(state),
  });
  if (
    streamAbortSignal.aborted ||
    findToolCallById(getState().session.history, toolCallId)?.status ===
      "canceled"
  ) {
    return;
  }

  let output: ContextItem[] | undefined = undefined;
  let mcpUiState: McpUiState | undefined = undefined;
  let error: ContinueError | undefined = undefined;
  let streamResponse: boolean;
  let endTurn = false;

  // IMPORTANT:
  // Errors that occur while calling tool call implementations
  // Are caught and passed in output as context items
  // Errors that occur outside specifically calling the tool
  // Should not be caught here - should be handled as normal stream errors
  if (
    CLIENT_TOOLS_IMPLS.find(
      (toolName) => toolName === toolCallState.toolCall.function.name,
    )
  ) {
    // Tool is called on client side
    const {
      output: clientToolOutput,
      respondImmediately,
      error: clientToolError,
      endTurn: clientEndTurn,
    } = await callClientTool(toolCallState, {
      dispatch,
      ideMessenger: extra.ideMessenger,
      getState,
    });
    if (
      findToolCallById(getState().session.history, toolCallId)?.status ===
      "canceled"
    ) {
      return;
    }
    output = clientToolOutput;
    error = clientToolError;
    streamResponse = respondImmediately;
    endTurn = !!clientEndTurn && !clientToolError;
  } else {
    // Tool is called on core side
    const request = extra.ideMessenger.request("tools/call", {
      toolCall: toolCallState.toolCall,
      // The outside-paths check is off: the file tools may leave the workspace
      ...(allowOutsideWorkspaceOf(getState())
        ? { allowOutsideWorkspace: true }
        : {}),
      // protect-secrets off: the file tools may touch a secret-looking file
      ...(allowSecretFilesOf(getState()) ? { allowSecretFiles: true } : {}),
      // Output that looks like a runaway: stopped, unless Tools lets it run
      runawayAction: runawayActionForLevel(getState().ui?.policyLevels?.tools),
      // The session whose fetched pages the web tools read
      sessionId: getState().session.id,
    });
    const result = await noteWait(dispatch, toolCallId, "call", request);
    // Ended by the person while it ran (Stop): the call is cancelled, and
    // what comes back, an abort or a late result, is not used
    if (
      findToolCallById(getState().session.history, toolCallId)?.status ===
      "canceled"
    ) {
      return;
    }
    if (result.status === "error") {
      throw new Error(result.error);
    } else {
      output = result.content.contextItems;
      mcpUiState = result.content.mcpUiState;
      error = result.content.errorMessage
        ? new ContinueError(
            result.content.errorReason || ContinueErrorReason.Unspecified,
            result.content.errorMessage,
          )
        : undefined;
    }
    streamResponse = true;
  }

  const clientSide = !!CLIENT_TOOLS_IMPLS.find(
    (toolName) => toolName === toolCallState.toolCall.function.name,
  );

  if (error) {
    const toolName = toolCallState.toolCall.function.name;
    const errorItems: ContextItem[] = [
      {
        icon: "problems",
        name: "Tool Call Error",
        description: "Tool Call Failed",
        // An edit tool that throws here has written nothing yet: the
        // result names the cause the error carries
        content: isIdeEditTool(toolName)
          ? editFailureResult({
              tool: toolName,
              file: toolCallState.parsedArgs?.filepath,
              cause: editFailureCauseOf(error.reason),
              detail: error.message,
            })
          : // The tool's own message says what went wrong; no tail
            // tells the model to "try something else"
            `${toolName} failed with the message: ${error.message}`,
        hidden: false,
      },
    ];
    dispatch(
      updateToolCallOutput({
        toolCallId,
        contextItems: clientSide
          ? withClientStuckNote(
              getState().session.history,
              toolCallState.toolCall,
              errorItems,
              true,
            )
          : errorItems,
      }),
    );
  } else if (output?.length) {
    // Client-side injection hint (plan 7.4): tool output that reads like
    // instructions gets a reminder in front of it, so the model treats it as
    // data. The text is otherwise unchanged, except that an MCP result or a
    // file read flagged for hidden characters has them removed.
    const flagOptions = {
      stripHidden: stripsHiddenCharacters(
        toolCallState.toolCall.function.name,
        toolCallState.tool?.uri,
      ),
    };
    const first = flagToolOutput(output, flagOptions);
    // A read of a file the conversation already holds returns a note that
    // points at that copy, or a diff against it (readDedup.ts). A flagged
    // read stays whole; a diff is checked again, since its lines are file
    // text.
    const checked = first.flagged
      ? first.items
      : flagToolOutput(
          dedupReadOutput(toolCallState, output, getState()),
          flagOptions,
        ).items;
    output = clientSide
      ? withClientStuckNote(
          getState().session.history,
          toolCallState.toolCall,
          checked,
          false,
        )
      : checked;
    dispatch(
      updateToolCallOutput({
        toolCallId,
        contextItems: output,
        mcpUiState,
      }),
    );
  }

  if (streamResponse) {
    if (error) {
      logToolUsage(toolCallState, false, false, extra.ideMessenger, output);
      dispatch(
        errorToolCall({
          toolCallId,
        }),
      );
    } else {
      logToolUsage(toolCallState, true, true, extra.ideMessenger, output);
      dispatch(
        acceptToolCall({
          toolCallId,
        }),
      );
    }

    // The result stays on the tool call and is sent with the next request;
    // after Stop, do not start that request now
    if (streamAbortSignal.aborted) {
      return;
    }

    // Send to the LLM to continue the conversation
    const wrapped = await dispatch(
      streamResponseAfterToolCall({
        toolCallId,
        depth: depth + 1,
        ...(endTurn && { endTurn }),
      }),
    );
    unwrapResult(wrapped);
    if (endTurn && !laterTurnOwnsStream()) {
      dispatch(setInactive());
    }
  } else if (!newerRequestStarted()) {
    dispatch(setInactive());
  }
});

/**
 * The read's output as it will be stored. The window is exactly the history
 * the next request is built from (buildChatRequest's `requestContextStart`:
 * a Loop run with a fresh context starts at its prompt), and of that, what
 * follows the newest summary, so only a copy that is sent can be pointed at.
 */
function dedupReadOutput(
  toolCallState: ToolCallState,
  output: ContextItem[],
  state: RootState,
): ContextItem[] {
  try {
    // History ageing may mask the copy a note would point at in a later
    // request, so the full text is kept then
    if (state.config?.config?.historyAgeing) return output;
    const history = state.session.history;
    const requestHistory = history.slice(requestContextStart(state, history));
    const model = selectSelectedChatModel(state);
    return dedupIdeReadOutput(
      toolCallState.toolCall.function.name,
      toolCallState.parsedArgs,
      output,
      requestHistory,
      {
        enabled:
          state.config?.config?.ui?.dedupFileReads ?? DEDUP_FILE_READS_DEFAULT,
        nearLimit: nearContextLimit(
          afterNewestSummary(requestHistory),
          model?.contextLength,
          contextClassFor(model?.apiBase),
        ),
      },
    );
  } catch (e) {
    console.warn("Read dedup failed; the full text is kept", e);
    return output;
  }
}

/**
 * Record the prior contents of the file an edit tool is about to change,
 * under the turn (latest user message) it belongs to. Failures are logged and
 * never block the tool call.
 */
async function snapshotBeforeEdit(
  toolCallState: ToolCallState,
  history: RootState["session"]["history"],
  {
    dispatch,
    getState,
    ideMessenger,
    allowOutside,
  }: {
    dispatch: AppThunkDispatch;
    getState: () => RootState;
    ideMessenger: IIdeMessenger;
    allowOutside?: boolean;
  },
) {
  const toolName = toolCallState.toolCall.function.name;
  if (!CHECKPOINT_TOOL_NAMES.includes(toolName)) {
    return;
  }
  try {
    const turnId = history.findLast((item) => item.message.role === "user")
      ?.message.id;
    if (!turnId) {
      return;
    }
    const uris = await resolveCheckpointTargets(
      toolName,
      toolCallState.parsedArgs,
      ideMessenger.ide,
      { allowOutside },
    );
    const sessionId = getState().session.id;
    for (const uri of uris) {
      dispatch(
        addCheckpointSnapshot({
          turnId,
          file: await snapshotForEditor(ideMessenger, uri, sessionId),
        }),
      );
    }
    announceEvictedCheckpoints(
      getState().session.checkpoints,
      (text) => ideMessenger.post("showToast", ["warning", text]),
      sessionId,
    );
  } catch (e) {
    console.warn("Failed to snapshot file before edit", e);
  }
}
