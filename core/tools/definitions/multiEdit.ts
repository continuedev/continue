import { Tool } from "../..";
import { validateMultiEdit } from "../../edit/searchAndReplace/multiEditValidation";
import { executeMultiFindAndReplace } from "../../edit/searchAndReplace/performReplace";
import { validateSearchAndReplaceFilepath } from "../../edit/searchAndReplace/validateArgs";
import { resolveInputPath } from "../../util/pathResolver";
import { BUILT_IN_GROUP_NAME, BuiltInToolNames } from "../builtIn";
import { NO_PARALLEL_TOOL_CALLING_INSTRUCTION } from "./editFile";
import {
  EXAMPLE_EDITS,
  MULTI_EDIT_EDITS_SCHEMA,
  multiEditDescription,
} from "./editToolText";

export interface EditOperation {
  old_string: string;
  new_string: string;
  replace_all?: boolean;
}

export interface MultiEditArgs {
  filepath: string;
  edits: EditOperation[];
}

export const multiEditTool: Tool = {
  type: "function",
  displayTitle: "Multi Edit",
  wouldLikeTo: "edit {{{ filepath }}}",
  isCurrently: "editing {{{ filepath }}}",
  hasAlready: "edited {{{ filepath }}}",
  group: BUILT_IN_GROUP_NAME,
  readonly: false,
  isInstant: false,
  function: {
    name: BuiltInToolNames.MultiEdit,
    description: multiEditDescription(
      {
        pathKey: "filepath",
        read: BuiltInToolNames.ReadFile,
        create: BuiltInToolNames.CreateNewFile,
        createOverwrite: "overwrite: true",
      },
      NO_PARALLEL_TOOL_CALLING_INSTRUCTION,
    ),
    parameters: {
      type: "object",
      required: ["filepath", "edits"],
      properties: {
        filepath: {
          type: "string",
          description:
            "The path to the file to modify, relative to the root of the workspace",
        },
        edits: MULTI_EDIT_EDITS_SCHEMA,
      },
    },
  },
  systemMessageDescription: {
    prefix: `To change an existing file, use the ${BuiltInToolNames.MultiEdit} tool with a filepath (relative to the root of the workspace) and an edits array of objects, each with old_string (exact text from the file) and new_string; one edit or many.

  For example, you could respond with:`,
    exampleArgs: [
      ["filepath", "src/app.ts"],
      ["edits", EXAMPLE_EDITS],
    ],
  },
  defaultToolPolicy: "allowedWithPermission",
  preprocessArgs: async (args, extras) => {
    // Near shapes (edits as a string, one object, keys spelled the way
    // another tool spells them) are read as what they mean, and the call
    // goes on with the edits in this tool's own shape
    const { edits } = validateMultiEdit(args);
    const fileUri = await validateSearchAndReplaceFilepath(
      args.filepath,
      extras.ide,
      { allowOutside: extras.allowOutsideWorkspace },
    );
    // Where the file really is (links and short names followed), so the path
    // checks judge the file that is written and not the name the model used
    const resolvedPath = await resolveInputPath(
      extras.ide,
      args.filepath as string,
    );

    const editingFileContents = await extras.ide.readFile(fileUri);
    const newFileContents = executeMultiFindAndReplace(
      editingFileContents,
      edits,
    );

    return {
      ...args,
      edits,
      fileUri,
      editingFileContents,
      newFileContents,
      ...(resolvedPath ? { resolvedPath } : {}),
    };
  },
};
