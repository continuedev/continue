import { Tool } from "../..";
import { validateSingleEdit } from "../../edit/searchAndReplace/findAndReplaceUtils";
import { executeFindAndReplace } from "../../edit/searchAndReplace/performReplace";
import { validateSearchAndReplaceFilepath } from "../../edit/searchAndReplace/validateArgs";
import { resolveInputPath } from "../../util/pathResolver";
import { BUILT_IN_GROUP_NAME, BuiltInToolNames } from "../builtIn";
import { NO_PARALLEL_TOOL_CALLING_INSTRUCTION } from "./editFile";
import { singleEditDescription } from "./editToolText";

export interface SingleFindAndReplaceArgs {
  filepath: string;
  old_string: string;
  new_string: string;
  replace_all?: boolean;
}

export const singleFindAndReplaceTool: Tool = {
  type: "function",
  displayTitle: "Find and Replace",
  wouldLikeTo: "edit {{{ filepath }}}",
  isCurrently: "editing {{{ filepath }}}",
  hasAlready: "edited {{{ filepath }}}",
  group: BUILT_IN_GROUP_NAME,
  readonly: false,
  isInstant: false,
  function: {
    name: BuiltInToolNames.SingleFindAndReplace,
    description: `${singleEditDescription(
      {
        pathKey: "filepath",
        read: BuiltInToolNames.ReadFile,
        create: BuiltInToolNames.CreateNewFile,
      },
      NO_PARALLEL_TOOL_CALLING_INSTRUCTION,
    )}
- Only use emojis if the user explicitly requests it.`,
    parameters: {
      type: "object",
      required: ["filepath", "old_string", "new_string"],
      properties: {
        filepath: {
          type: "string",
          description:
            "The path to the file to modify, relative to the root of the workspace",
        },
        old_string: {
          type: "string",
          description:
            "Exact text from the file to replace, whitespace included; it must occur once unless replace_all is true",
        },
        new_string: {
          type: "string",
          description:
            "The text to put in its place; must differ from old_string",
        },
        replace_all: {
          type: "boolean",
          description:
            "Optional, default false. true replaces every occurrence of old_string",
        },
      },
    },
  },
  systemMessageDescription: {
    prefix: `To replace one exact piece of text in an existing file, use the ${BuiltInToolNames.SingleFindAndReplace} tool with a filepath (relative to the root of the workspace), old_string (exact text from the file) and new_string.

  For example, you could respond with:`,
    exampleArgs: [
      ["filepath", "src/app.ts"],
      ["old_string", "const port = 3000;"],
      ["new_string", "const port = Number(process.env.PORT ?? 3000);"],
    ],
  },
  defaultToolPolicy: "allowedWithPermission",
  preprocessArgs: async (args, extras) => {
    const { oldString, newString, replaceAll } = validateSingleEdit(
      args.old_string,
      args.new_string,
      args.replace_all,
    );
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
    const newFileContents = executeFindAndReplace(
      editingFileContents,
      oldString,
      newString,
      replaceAll ?? false,
      0,
    );

    return {
      ...args,
      fileUri,
      editingFileContents,
      newFileContents,
      ...(resolvedPath ? { resolvedPath } : {}),
    };
  },
};
