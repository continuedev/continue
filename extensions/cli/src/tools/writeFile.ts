// Modified in the "Continue非公式日本語版" fork (© Schwarzemona) - see FORK_CHANGES.md
import * as fs from "fs";
import * as path from "path";

import { throwIfFileIsSecurityConcern } from "core/indexing/ignore.js";
import { ContinueError, ContinueErrorReason } from "core/util/errors.js";
import { createTwoFilesPatch } from "diff";

import { getCliIde } from "../coreBridge/cliIde.js";
import { resolveWritableLocalPath } from "../coreBridge/paths.js";
import { t } from "../i18n.js";

import { Tool, ToolCallPreview } from "./types.js";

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
  description: "指定したパスのファイルにコンテンツを書き込みます",
  parameters: {
    type: "object",
    required: ["filepath", "content"],
    properties: {
      filepath: {
        type: "string",
        description: "書き込むファイルへのパス",
      },
      content: {
        type: "string",
        description: "ファイルに書き込むコンテンツ",
      },
    },
  },
  readonly: false,
  isBuiltIn: true,
  preprocess: async (args) => {
    const filepath = args?.filepath;
    const content = args?.content ?? "";
    if (typeof filepath !== "string") {
      throw new Error(
        t("Filepath must be a string", "filepath は文字列である必要があります"),
      );
    }
    if (typeof content !== "string") {
      throw new Error(
        t(
          "New file content must be a string",
          "書き込む内容は文字列である必要があります",
        ),
      );
    }
    // core の create_new_file / edit_file と同じ規則で解決し、解決後のパスでセキュリティ判定する
    const target = await resolveWritableLocalPath(getCliIde(), filepath);
    throwIfFileIsSecurityConcern(target.displayPath);

    try {
      if (fs.existsSync(target.localPath)) {
        const oldContent = fs.readFileSync(target.localPath, "utf-8");

        const diff = createTwoFilesPatch(
          target.localPath,
          target.localPath,
          oldContent,
          content,
          undefined,
          undefined,
          { context: 2 },
        );

        return {
          args: {
            filepath: target.localPath,
            content,
          },
          preview: [
            {
              type: "text",
              content: t("Preview of changes:", "変更のプレビュー:"),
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
      {
        type: "text",
        content: t("New file content:", "新しいファイル内容:"),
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
        filepath: target.localPath,
        content,
      },
      preview,
    };
  },
  run: async (args: { filepath: string; content: string }): Promise<string> => {
    try {
      // preprocess を経由しない呼び出し（テスト等）でも core と同じ検査を通す
      const target = await resolveWritableLocalPath(getCliIde(), args.filepath);
      throwIfFileIsSecurityConcern(target.displayPath);

      const dirPath = path.dirname(target.localPath);
      if (!fs.existsSync(dirPath)) {
        fs.mkdirSync(dirPath, { recursive: true });
      }

      // Read existing file content if it exists
      let oldContent = "";
      if (fs.existsSync(target.localPath)) {
        oldContent = fs.readFileSync(target.localPath, "utf-8");
      }

      // Write new content
      fs.writeFileSync(target.localPath, args.content, "utf-8");

      if (oldContent) {
        // Generate diff for result display
        const diff = generateDiff(oldContent, args.content, target.localPath);

        return t(
          `Successfully wrote to file: ${target.localPath}\nDiff:\n${diff}`,
          `ファイルに書き込みました: ${target.localPath}\nDiff:\n${diff}`,
        );
      } else {
        return t(
          `Successfully created file: ${target.localPath}`,
          `ファイルを正常に作成しました: ${target.localPath}`,
        );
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
