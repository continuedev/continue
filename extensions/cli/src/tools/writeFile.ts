import * as fs from "fs";
import * as path from "path";

import { CREATE_FILE_EXAMPLE_CONTENTS } from "core/tools/definitions/editToolText.js";
import { writeFileAtomicSync } from "core/util/atomicWrite.js";
import { ContinueError, ContinueErrorReason } from "core/util/errors.js";
import { createTwoFilesPatch } from "diff";

import {
  checkpointAfterWrite,
  checkpointBeforeWrite,
} from "../checkpoints/sessionCheckpoints.js";
import { telemetryService } from "../telemetry/telemetryService.js";
import {
  calculateLinesOfCodeDiff,
  getLanguageFromFilePath,
} from "../telemetry/utils.js";

import { markFileAsWritten } from "./readFile.js";
import { Tool, ToolCallPreview } from "./types.js";
import {
  checkWorkspaceWrite,
  outsideWorkspacePreview,
  resolveWorkspacePath,
  wroteOutsideResult,
} from "./workspaceBoundary.js";

export function generateDiff(
  oldContent: string,
  newContent: string,
  filePath: string,
): string {
  return createTwoFilesPatch(
    filePath,
    filePath,
    oldContent,
    newContent,
    undefined,
    undefined,
    { context: 3 },
  );
}

export const writeFileTool: Tool = {
  name: "Write",
  displayName: "Write",
  description: `Write a new file, or replace all of a file, at the specified path. To change part of an existing file, use your edit tool (MultiEdit or Edit) instead. Use this tool for every file write; a shell command that writes a file (echo >, cat <<EOF, node -e) counts as a file edit and is refused.

Example call:
${JSON.stringify({ filepath: "docs/todo.md", content: CREATE_FILE_EXAMPLE_CONTENTS })}`,
  parameters: {
    type: "object",
    required: ["filepath", "content"],
    properties: {
      filepath: {
        type: "string",
        description:
          "The path to the file to write, inside the working directory unless the person has turned the outside-paths safety check off; a relative path is resolved against it",
      },
      content: {
        type: "string",
        description: "The content to write to the file",
      },
    },
  },
  readonly: false,
  isBuiltIn: true,
  preprocess: async (args) => {
    const filepath = args?.filepath;
    const content = args?.content ?? "";
    if (typeof filepath !== "string") {
      throw new Error("Filepath must be a string");
    }
    if (typeof content !== "string") {
      throw new Error("New file content must be a string");
    }
    // The target against the working directory: a write outside it is
    // refused headless and flagged in the preview otherwise.
    const resolvedPath = resolveWorkspacePath(filepath);
    const outside = checkWorkspaceWrite(writeFileTool.name, resolvedPath);
    const outsideLines: ToolCallPreview[] = outside
      ? [outsideWorkspacePreview(outside)]
      : [];
    try {
      if (fs.existsSync(resolvedPath)) {
        const oldContent = fs.readFileSync(resolvedPath, "utf-8");

        const diff = createTwoFilesPatch(
          resolvedPath,
          resolvedPath,
          oldContent,
          content,
          undefined,
          undefined,
          { context: 2 },
        );

        return {
          args: { filepath: resolvedPath, content },
          preview: [
            ...outsideLines,
            {
              type: "text",
              content: "Preview of changes:",
            },
            {
              type: "diff",
              content: diff,
            },
          ],
        };
      }
    } catch {
      // do nothing
    }
    const lines: string[] = content.split("\n");
    const previewLines = lines.slice(0, 3);

    const preview: ToolCallPreview[] = [
      ...outsideLines,
      {
        type: "text",
        content: "New file content:",
      },
      ...previewLines.map((line) => ({
        type: "text" as const,
        content: line || " ",
        paddingLeft: 2,
      })),
    ];
    if (lines.length > 3) {
      preview.push({
        type: "text",
        content: `... (${lines.length - 3} more lines)`,
      });
    }

    return {
      args: {
        filepath: resolvedPath,
        content,
      },
      preview,
    };
  },
  run: async (args: { filepath: string; content: string }): Promise<string> => {
    try {
      const dirPath = path.dirname(args.filepath);
      if (!fs.existsSync(dirPath)) {
        fs.mkdirSync(dirPath, { recursive: true });
      }

      // Read existing file content if it exists
      let oldContent = "";
      if (fs.existsSync(args.filepath)) {
        oldContent = fs.readFileSync(args.filepath, "utf-8");
      }

      // Write new content
      // Snapshot first, so /rewind can put the file back (checkpoints/)
      checkpointBeforeWrite(args.filepath);
      writeFileAtomicSync(args.filepath, args.content);
      checkpointAfterWrite(args.filepath, args.content);
      markFileAsWritten(args.filepath, args.content);

      // Track lines of code changes if file existed before
      if (oldContent) {
        const { added, removed } = calculateLinesOfCodeDiff(
          oldContent,
          args.content,
        );
        const language = getLanguageFromFilePath(args.filepath);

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
        const diff = generateDiff(oldContent, args.content, args.filepath);

        return `Successfully wrote to file: ${args.filepath}\nDiff:\n${diff}${wroteOutsideResult(args.filepath)}`;
      } else {
        // New file creation - count all lines as added
        const lineCount = args.content.split("\n").length;
        const language = getLanguageFromFilePath(args.filepath);

        telemetryService.recordLinesOfCodeModified(
          "added",
          lineCount,
          language,
        );

        return `Successfully created file: ${args.filepath}${wroteOutsideResult(args.filepath)}`;
      }
    } catch (error) {
      if (error instanceof ContinueError) {
        throw error;
      }
      throw new ContinueError(
        ContinueErrorReason.FileWriteError,
        `Error writing to file: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  },
};
