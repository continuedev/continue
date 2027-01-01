import { Tool } from "../..";
import { EDIT_CODE_INSTRUCTIONS } from "../../llm/defaultSystemMessages";
import { resolveInputPath } from "../../util/pathResolver";
import { BUILT_IN_GROUP_NAME, BuiltInToolNames } from "../builtIn";
import { EDIT_EXISTING_EXAMPLE_CHANGES } from "./editToolText";

export interface EditToolArgs {
  filepath: string;
  changes: string;
}

export const NO_PARALLEL_TOOL_CALLING_INSTRUCTION =
  "This tool CANNOT be called in parallel with any other tools, including itself";

const CHANGES_DESCRIPTION =
  "Any modifications to the file, showing only needed changes. Do NOT wrap this in a codeblock or write anything besides the code changes. In larger files, use brief language-appropriate placeholders for large unmodified sections, e.g. '// ... existing code ...'";

export const editFileTool: Tool = {
  type: "function",
  displayTitle: "Edit File",
  wouldLikeTo: "edit {{{ filepath }}}",
  isCurrently: "editing {{{ filepath }}}",
  hasAlready: "edited {{{ filepath }}}",
  group: BUILT_IN_GROUP_NAME,
  readonly: false,
  isInstant: false,
  function: {
    name: BuiltInToolNames.EditExistingFile,
    description: `Edit an existing file by writing the changed code, with "// ... existing code ..." placeholders for the parts that stay the same; a model then merges it into the file. For one exact change, ${BuiltInToolNames.SingleFindAndReplace} is more reliable: it needs no model, and says what did not match. If you don't know the contents of the file, read it first.

Example call:
${JSON.stringify({ filepath: "src/math.ts", changes: EDIT_EXISTING_EXAMPLE_CHANGES })}
${EDIT_CODE_INSTRUCTIONS}\n${NO_PARALLEL_TOOL_CALLING_INSTRUCTION}`,
    parameters: {
      type: "object",
      required: ["filepath", "changes"],
      properties: {
        filepath: {
          type: "string",
          description:
            "The path of the file to edit, relative to the root of the workspace.",
        },
        changes: {
          type: "string",
          description: CHANGES_DESCRIPTION,
        },
      },
    },
  },
  defaultToolPolicy: "allowedWithPermission",
  // Where the file really is (links and short names followed), so the path
  // checks judge the file that is written and not the name the model used
  preprocessArgs: async (args, { ide }) => {
    const resolvedPath =
      typeof args.filepath === "string" && args.filepath
        ? await resolveInputPath(ide, args.filepath)
        : null;
    return resolvedPath ? { ...args, resolvedPath } : args;
  },
  systemMessageDescription: {
    prefix: `To edit an EXISTING file, use the ${BuiltInToolNames.EditExistingFile} tool with
- filepath: the relative filepath to the file.
- changes: ${CHANGES_DESCRIPTION}
Only use this tool if you already know the contents of the file. Otherwise, use the ${BuiltInToolNames.ReadFile} or ${BuiltInToolNames.ReadCurrentlyOpenFile} tool to read it first.
For example:`,
    exampleArgs: [
      ["filepath", "src/math.ts"],
      ["changes", EDIT_EXISTING_EXAMPLE_CHANGES],
    ],
  },
};
