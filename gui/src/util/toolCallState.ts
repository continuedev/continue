import { ToolCallDelta, ToolCallRecovery, ToolCallState } from "core";
import { BuiltInToolNames } from "core/tools/builtIn";
import { jsonRecovery, textCallRecovery } from "core/tools/callRecovery";
import { incrementalParseJson } from "core/util/incrementalParseJson";
import { losslessJsonObject } from "core/util/truncatedJson";

// Merge streamed tool calls
// See example of data coming in here:
// https://platform.openai.com/docs/guides/function-calling?api-mode=chat#streaming
export function addToolCallDeltaToState(
  toolCallDelta: ToolCallDelta,
  currentState: ToolCallState | undefined,
): ToolCallState {
  const currentCall = currentState?.toolCall;

  // If we have a current state and the delta has a different ID, ignore the
  // delta. A call that has no id yet (its first delta had only an index)
  // takes the id the later delta brings.
  if (
    currentState &&
    toolCallDelta.id &&
    currentCall?.id &&
    currentCall.id !== toolCallDelta.id
  ) {
    return currentState;
  }

  // These will/should not be partially streamed
  const callType = toolCallDelta.type ?? "function";
  const callId = currentCall?.id || toolCallDelta.id || "";

  // These may be streamed in chunks
  const currentName = currentCall?.function.name ?? "";
  const currentArgs = currentCall?.function.arguments ?? "";

  const nameDelta = toolCallDelta.function?.name ?? "";
  const argsDelta = toolCallDelta.function?.arguments ?? "";

  let mergedName = currentName;
  if (nameDelta.startsWith(currentName)) {
    // Case where model progresssively streams name but full name each time e.g. "readFi" -> "readFil" -> "readFile"
    mergedName = nameDelta;
  } else if (!currentName.startsWith(nameDelta)) {
    mergedName = currentName + nameDelta;
  }

  // Similar logic for args, with an extra JSON check
  let mergedArgs = currentArgs;
  try {
    // If args is JSON parseable, it is complete, don't add to it
    JSON.parse(currentArgs);
  } catch (e) {
    // Model streams in args in parts e.g. "{"file": "file1"" -> ", "line": 1}"
    mergedArgs = currentArgs + argsDelta;

    // Note, removed case where model progresssively streams args but full args each time e.g. "{"file": "file1"}" -> "{"file": "file1", "line": 1}"
    // Because no apis do this and difficult to detect reliably
  }

  const [_, parsedArgs] = incrementalParseJson(mergedArgs || "{}");

  // The index the call was first given stays: a fragment attached to it by
  // the matcher (core/tools/streamedToolCalls.ts) may carry another
  const index = currentState?.index ?? toolCallDelta.index;

  return {
    status: "generating",
    toolCall: {
      id: callId,
      type: callType,
      function: {
        name: mergedName,
        arguments: mergedArgs,
      },
    },
    toolCallId: callId,
    parsedArgs,
    ...(index !== undefined ? { index } : {}),
  };
}

/**
 * What to change in a call that has arrived whole, before anything checks it.
 * Argument text that is not valid JSON only for a trailing comma or a raw line
 * break in a string is rewritten as JSON, so that the permission check, the
 * card and the tool all get the same arguments (core reads the text again when
 * it runs the call, and reads nothing from broken text). Any other broken text
 * is left alone: that call is refused, not repaired, since the parser would
 * drop part of it. A call made from text is noted as one.
 */
export function arrivalRepair({ toolCallId, toolCall }: ToolCallState): {
  recoveries: ToolCallRecovery[];
  repaired?: { argumentsText: string; args: Record<string, unknown> };
} {
  const raw = toolCall.function.arguments ?? "";
  const recoveries = textCallRecovery(toolCallId, toolCall.function.name);
  const [valid] = incrementalParseJson(raw);
  const args = valid ? undefined : losslessJsonObject(raw);
  if (!args) return { recoveries };
  recoveries.push(jsonRecovery(raw, args));
  return {
    recoveries,
    repaired: { argumentsText: JSON.stringify(args), args },
  };
}

const editToolNames: string[] = [
  BuiltInToolNames.EditExistingFile,
  BuiltInToolNames.SingleFindAndReplace,
  BuiltInToolNames.MultiEdit,
];
export function isEditTool(toolName: string) {
  return editToolNames.includes(toolName);
}
