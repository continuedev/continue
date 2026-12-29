// Modified in the "Continue非公式日本語版" fork (© Schwarzemona) - see FORK_CHANGES.md
import * as fs from "fs";

import { validateMultiEdit } from "core/edit/searchAndReplace/multiEditValidation.js";
import { executeMultiFindAndReplace } from "core/edit/searchAndReplace/performReplace.js";
import { multiEditTool as coreMultiEditTool } from "core/tools/definitions/multiEdit.js";
import { ContinueError, ContinueErrorReason } from "core/util/errors.js";

import { validateAndResolveFilePath } from "./edit.js";
import { Tool } from "./types.js";
import { generateDiff } from "./writeFile.js";

export interface EditOperation {
  old_string: string;
  new_string: string;
  replace_all?: boolean;
}

export interface MultiEditArgs {
  file_path: string;
  edits: EditOperation[];
}

export const multiEditTool: Tool = {
  name: "MultiEdit",
  displayName: "MultiEdit",
  readonly: false,
  isBuiltIn: true,
  description: coreMultiEditTool.function.description,
  parameters: {
    type: "object",
    required: ["file_path", "edits"],
    properties: {
      file_path: {
        type: "string",
        description:
          "変更するファイルへの絶対または相対パス。絶対パスを優先してください",
      },
      edits: {
        type: "array",
        description: "ファイルに対して順次実行する編集操作の配列",
        items: {
          type: "object",
          required: ["old_string", "new_string"],
          properties: {
            old_string: {
              type: "string",
              description:
                "置換対象のテキスト（空白やインデントを含む完全一致）",
            },
            new_string: {
              type: "string",
              description:
                "置き換え後のテキスト。old_string と異なるものである必要があります。",
            },
            replace_all: {
              type: "boolean",
              description:
                "ファイル内の old_string のすべての出現箇所を置き換えます（既定は false）",
            },
          },
        },
      },
    },
  },
  preprocess: async (args) => {
    const { resolvedPath } = validateAndResolveFilePath(args);

    const { edits } = validateMultiEdit(args);

    const currentContent = fs.readFileSync(resolvedPath, "utf-8");
    const newContent = executeMultiFindAndReplace(currentContent, edits);

    // Generate diff for preview
    const diff = generateDiff(currentContent, newContent, resolvedPath);

    return {
      args: {
        file_path: resolvedPath,
        newContent,
        originalContent: currentContent,
        editCount: edits.length,
      },
      preview: [
        {
          type: "text",
          content: `${resolvedPath} に対して ${edits.length} 件の編集を行う予定です:`,
        },
        {
          type: "diff",
          content: diff,
        },
      ],
    };
  },
  run: async (args: {
    file_path: string;
    newContent: string;
    originalContent: string;
    editCount: number;
  }) => {
    try {
      fs.writeFileSync(args.file_path, args.newContent, "utf-8");

      // Generate diff for result display
      const diff = generateDiff(
        args.originalContent,
        args.newContent,
        args.file_path,
      );

      return `${args.file_path} を ${args.editCount} 件の編集で正常に編集しました\nDiff:\n${diff}`;
    } catch (error) {
      if (error instanceof ContinueError) {
        throw error;
      }
      throw new ContinueError(
        ContinueErrorReason.FileWriteError,
        `Error: failed to edit ${args.file_path}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  },
};
