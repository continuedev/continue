import { ToolCallState } from "core";
import { BuiltInToolNames } from "core/tools/builtIn";
import { EditOperation } from "core/tools/definitions/multiEdit";
import { memo } from "react";
import { CreateFile } from "./CreateFile";
import { EditFile } from "./EditFile";
import { FindAndReplaceDisplay } from "./FindAndReplace";
import { RunTerminalCommand } from "./RunTerminalCommand";

/*
 * Arguments are whatever JSON the model sent: a path or a command can arrive as
 * an array or an object, and the cards call string methods on them. The first
 * value that is a string is shown; anything else shows as empty.
 */
function text(...values: unknown[]): string {
  const found = values.find((value) => typeof value === "string");
  return typeof found === "string" ? found : "";
}

function isEdit(edit: unknown): edit is EditOperation {
  const entry = edit as Partial<EditOperation> | null;
  return (
    typeof entry?.old_string === "string" &&
    typeof entry.new_string === "string"
  );
}

/* A well-formed list is returned as it is, so the diff is not redone each render. */
function editList(...values: unknown[]): EditOperation[] {
  const found = values.find((value) => Array.isArray(value)) as
    unknown[] | undefined;
  if (!found) return [];
  if (found.every(isEdit)) return found;
  return found.map((edit) => {
    const entry = (edit ?? {}) as Partial<EditOperation>;
    return {
      old_string: text(entry.old_string),
      new_string: text(entry.new_string),
      replace_all: entry.replace_all,
    };
  });
}

function FunctionSpecificToolCallDiv({
  toolCallState,
  historyIndex,
}: {
  toolCallState: ToolCallState;
  historyIndex: number;
}) {
  const args = toolCallState.parsedArgs;
  const processedArgs = toolCallState.processedArgs;
  const toolCall = toolCallState.toolCall;

  switch (toolCall.function?.name) {
    case BuiltInToolNames.CreateNewFile:
      return (
        <CreateFile
          relativeFilepath={text(args?.filepath)}
          fileContents={text(args?.contents)}
          historyIndex={historyIndex}
          patchable={
            toolCallState.status !== "generating" &&
            toolCallState.status !== "errored" &&
            toolCallState.status !== "canceled" &&
            String(args?.overwrite) !== "true" &&
            String(args?.append) !== "true"
          }
        />
      );
    case BuiltInToolNames.EditExistingFile:
      return (
        <EditFile
          relativeFilePath={text(processedArgs?.filepath, args?.filepath)}
          changes={text(processedArgs?.changes, args?.changes)}
          toolCallId={toolCall.id}
          historyIndex={historyIndex}
        />
      );
    case BuiltInToolNames.SingleFindAndReplace:
      const edits: EditOperation[] = [
        {
          old_string: text(processedArgs?.old_string, args?.old_string),
          new_string: text(processedArgs?.new_string, args?.new_string),
          replace_all: processedArgs?.replace_all ?? args?.replace_all,
        },
      ];
      return (
        <FindAndReplaceDisplay
          editingFileContents={processedArgs?.editingFileContents}
          fileUri={processedArgs?.fileUri ?? ""}
          newFileContents={processedArgs?.newFileContents}
          relativeFilePath={text(processedArgs?.filepath, args?.filepath)}
          edits={edits}
          toolCallId={toolCall.id}
          historyIndex={historyIndex}
        />
      );
    case BuiltInToolNames.MultiEdit:
      return (
        <FindAndReplaceDisplay
          editingFileContents={processedArgs?.editingFileContents}
          relativeFilePath={text(processedArgs?.filepath, args?.filepath)}
          fileUri={processedArgs?.fileUri ?? ""}
          newFileContents={processedArgs?.newFileContents}
          edits={editList(processedArgs?.edits, args?.edits)}
          toolCallId={toolCall.id}
          historyIndex={historyIndex}
        />
      );
    case BuiltInToolNames.RunTerminalCommand:
      return (
        <RunTerminalCommand
          command={text(args?.command)}
          toolCallState={toolCallState}
          toolCallId={toolCall.id}
        />
      );
    default:
      return null;
  }
}

// The card's state is throttled while it streams (ToolCallDiv): between two
// updates the same state comes back, and the contents are not drawn again
export default memo(FunctionSpecificToolCallDiv);
