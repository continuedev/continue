import { Tool, ToolCallState } from "core";
import {
  changedParts,
  changedWhileWaitingText,
} from "core/context/mcp/mcpDefinitionNotes";
import { setToolCallChangedNote } from "../slices/sessionSlice";
import { AppThunkDispatch, RootState } from "../store";

/** What differs between the tool a call was made against and the one now. */
function differences(call: ToolCallState, tools: Tool[]): string[] {
  const before = call.tool!;
  const after = tools.find((t) => t.uri === before.uri);
  if (!after) {
    // A server with no tools at all is down or off, not changed
    return tools.some((t) => t.group === before.group)
      ? ["the server no longer lists it"]
      : [];
  }
  const what = after.mcpDefinition
    ? changedParts(before.mcpDefinition!, after.mcpDefinition)
    : [];
  const flagged = after.mcpDefinitionChange?.summary;
  if (flagged && flagged !== before.mcpDefinitionChange?.summary) {
    // The pin summary names the launch too, which the hashes do not cover
    if (after.mcpDefinitionChange!.kind === "launch" || !what.length) {
      what.push(flagged);
    }
  }
  return what;
}

/**
 * A new config arrived: every MCP call waiting on an approval card whose tool
 * is no longer the one the card was opened for says so on the card. Core
 * refuses such a call if it is accepted (mcpCallApprovals.ts).
 */
export function noteChangedPendingCalls(tools: Tool[]) {
  return (dispatch: AppThunkDispatch, getState: () => RootState) => {
    for (const item of getState().session.history) {
      for (const call of item.toolCallStates ?? []) {
        if (call.status !== "generated" || !call.tool?.mcpDefinition) continue;
        const what = differences(call, tools);
        if (!what.length && !call.changedNote) continue;
        dispatch(
          setToolCallChangedNote({
            toolCallId: call.toolCallId,
            // None when it changed back to what the card was opened for
            note: what.length
              ? changedWhileWaitingText(
                  call.tool.group,
                  call.tool.originalFunctionName ?? call.tool.function.name,
                  what,
                )
              : undefined,
          }),
        );
      }
    }
  };
}
