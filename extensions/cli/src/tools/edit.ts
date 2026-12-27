import * as fs from "fs";

import { validateSingleEdit } from "core/edit/searchAndReplace/findAndReplaceUtils.js";
import { executeFindAndReplace } from "core/edit/searchAndReplace/performReplace.js";
import { throwIfFileIsSecurityConcern } from "core/indexing/ignore.js";
import { singleEditDescription } from "core/tools/definitions/editToolText.js";
import { writeFileAtomicSync } from "core/util/atomicWrite.js";
import { ContinueError, ContinueErrorReason } from "core/util/errors.js";

import {
  checkpointAfterWrite,
  checkpointBeforeWrite,
} from "../checkpoints/sessionCheckpoints.js";
import { telemetryService } from "../telemetry/telemetryService.js";
import {
  calculateLinesOfCodeDiff,
  getLanguageFromFilePath,
} from "../telemetry/utils.js";

import { EditOperation } from "./multiEdit.js";
import { fileSeenState, readFileTool } from "./readFile.js";
import { Tool, ToolCallPreview } from "./types.js";
import {
  checkWorkspaceWrite,
  outsideWorkspacePreview,
  resolveWorkspacePath,
  secretFilesAllowed,
  wroteOutsideResult,
} from "./workspaceBoundary.js";
import { generateDiff } from "./writeFile.js";
import { noteFileEdited } from "./writtenFiles.js";

/**
 * Checks the edit's target: present, inside the working directory (or
 * refused headless, see workspaceBoundary.ts), existing, and read first.
 * `outsidePreview` is the preview line to show when the file is outside the
 * working directory, for the approval prompt.
 */
export function validateAndResolveFilePath(
  args: any,
  toolName = "Edit",
): {
  originalPath: string;
  resolvedPath: string;
  outsidePreview: ToolCallPreview[];
} {
  const { file_path } = args;

  if (!file_path) {
    throw new ContinueError(
      ContinueErrorReason.FindAndReplaceMissingFilepath,
      "file_path is required",
    );
  }

  const absolutePath = resolveWorkspacePath(file_path);
  const outside = checkWorkspaceWrite(toolName, absolutePath);
  const outsidePreview = outside ? [outsideWorkspacePreview(outside)] : [];

  const resolvedPath = fs.realpathSync(absolutePath);

  if (!secretFilesAllowed()) throwIfFileIsSecurityConcern(resolvedPath);

  // Check if file exists
  if (!fs.existsSync(resolvedPath)) {
    throw new ContinueError(
      ContinueErrorReason.FileNotFound,
      `File ${file_path} does not exist`,
    );
  }

  // Check if file has been read (or written by the agent)
  const seen = fileSeenState(resolvedPath);
  if (seen !== "seen") {
    throw new ContinueError(
      ContinueErrorReason.EditToolFileNotRead,
      seen === "changed"
        ? `${file_path} changed on disk since you wrote it. Use the ${readFileTool.name} tool to read it, then edit what is there now.`
        : `You must use the ${readFileTool.name} tool to read ${file_path} before editing it.`,
    );
  }

  return { originalPath: file_path, resolvedPath, outsidePreview };
}

export interface EditArgs extends EditOperation {
  file_path: string;
}

export const editTool: Tool = {
  name: "Edit",
  displayName: "Edit",
  readonly: false,
  isBuiltIn: true,
  description: `${singleEditDescription({
    pathKey: "file_path",
    read: readFileTool.name,
    create: "Write",
  })}
- The call fails unless you have read the file with ${readFileTool.name}, or wrote it with Write in this conversation and it has not changed since. Prefer editing existing files; write a new file only when the task needs one.
- Only use emojis if the user explicitly requests it.`,
  parameters: {
    type: "object",
    required: ["file_path", "old_string", "new_string"],
    properties: {
      file_path: {
        type: "string",
        description:
          "Absolute or relative path to the file to modify. Absolute preferred",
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
  preprocess: async (args) => {
    const { old_string, new_string, replace_all } = args as EditArgs;

    const { resolvedPath, outsidePreview } = validateAndResolveFilePath(
      args,
      editTool.name,
    );

    const { oldString, newString, replaceAll } = validateSingleEdit(
      old_string,
      new_string,
      replace_all,
    );

    const oldContent = fs.readFileSync(resolvedPath, "utf-8");
    const newContent = executeFindAndReplace(
      oldContent,
      oldString,
      newString,
      replaceAll ?? false,
      0,
    );

    // Generate diff for preview
    const diff = generateDiff(oldContent, newContent, resolvedPath);

    return {
      args: {
        resolvedPath,
        newContent,
        oldContent,
      },
      preview: [
        ...outsidePreview,
        {
          type: "text",
          content: "Will make the following changes:",
        },
        {
          type: "diff",
          content: diff,
        },
      ],
    };
  },
  run: async (args: {
    resolvedPath: string;
    newContent: string;
    oldContent: string;
  }) => {
    try {
      // Snapshot first, so /rewind can put the file back (checkpoints/)
      checkpointBeforeWrite(args.resolvedPath);
      writeFileAtomicSync(args.resolvedPath, args.newContent);
      checkpointAfterWrite(args.resolvedPath, args.newContent);
      noteFileEdited(args.resolvedPath, args.newContent);

      // Get lines for telemetry
      const { added, removed } = calculateLinesOfCodeDiff(
        args.oldContent,
        args.newContent,
      );
      const language = getLanguageFromFilePath(args.resolvedPath);

      if (added > 0) {
        telemetryService.recordLinesOfCodeModified("added", added, language);
      }
      if (removed > 0) {
        telemetryService.recordLinesOfCodeModified(
          "removed",
          removed,
          language,
        );
      }

      // Generate diff for result display
      const diff = generateDiff(
        args.oldContent,
        args.newContent,
        args.resolvedPath,
      );

      return `Successfully edited ${args.resolvedPath}\nDiff:\n${diff}${wroteOutsideResult(args.resolvedPath)}`;
    } catch (error) {
      if (error instanceof ContinueError) {
        throw error;
      }
      throw new ContinueError(
        ContinueErrorReason.FileWriteError,
        `Error: failed to edit ${args.resolvedPath}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  },
};
