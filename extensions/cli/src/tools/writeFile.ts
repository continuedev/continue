// Modified in the "Continue非公式日本語版" fork (© Schwarzemona) - see FORK_CHANGES.md
// File name: writeFile.ts
// © 2026 Schwarzemona All rights reserved.
/**
 * CLI の `Write` は core の `create_new_file` 実装を使う。
 *
 * 既存ファイルの上書きは core 定義の想定外。変更は `Edit` / `MultiEdit` を使う。
 * 親ディレクトリ作成は `CliIde.writeFile()` 側で引き受ける。
 */
import { fileURLToPath } from "node:url";

import { throwIfFileIsSecurityConcern } from "core/indexing/ignore.js";
import { createNewFileTool as coreCreateNewFileTool } from "core/tools/definitions/createNewFile.js";
import { createNewFileImpl } from "core/tools/implementations/createNewFile.js";
import { ContinueError, ContinueErrorReason } from "core/util/errors.js";
import { createTwoFilesPatch } from "diff";

import { getCliIde } from "../coreBridge/cliIde.js";
import {
  createCoreToolExtras,
  formatCoreContextItems,
  getCoreToolMaxOutputChars,
} from "../coreBridge/toolExtras.js";
import { resolveWritableLocalPath } from "../coreBridge/paths.js";
import { t } from "../i18n.js";
import { truncateOutputFromEnd } from "../util/truncateOutput.js";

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
  description: coreCreateNewFileTool.function.description,
  parameters: {
    type: "object",
    required: ["filepath", "contents"],
    properties: {
      filepath: {
        type: "string",
        description: "作成するファイルへのパス",
      },
      contents: {
        type: "string",
        description: "ファイルに書き込むコンテンツ",
      },
    },
  },
  readonly: false,
  isBuiltIn: true,
  preprocess: async (args) => {
    const filepath = args?.filepath;
    // 旧名 `content` は argAliases で `contents` へ正規化されるが、直接呼び出し向けに吸収を残す
    const content = args?.contents ?? args?.content ?? "";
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

    const target = await resolveWritableLocalPath(getCliIde(), filepath);
    throwIfFileIsSecurityConcern(target.displayPath);

    const lines: string[] = content.split("\n");
    const previewLines = lines.slice(0, 3);

    const preview: ToolCallPreview[] = [
      {
        type: "text",
        content: t("Will create:", "作成予定:"),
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
        contents: content,
      },
      preview,
    };
  },
  run: async (args: {
    filepath: string;
    contents: string;
  }): Promise<string> => {
    try {
      const items = await createNewFileImpl(
        { filepath: args.filepath, contents: args.contents },
        createCoreToolExtras({
          tool: coreCreateNewFileTool,
          ide: getCliIde(),
        }),
      );

      const first = items[0];
      const createdPath =
        first?.uri?.type === "file" ? fileURLToPath(first.uri.value) : "";
      const pathLine = createdPath
        ? t(
            `Created file: ${createdPath}`,
            `ファイルを作成しました: ${createdPath}`,
          )
        : "";

      const combined = [pathLine, formatCoreContextItems(items)]
        .filter(Boolean)
        .join("\n");

      return truncateOutputFromEnd(
        combined,
        getCoreToolMaxOutputChars(),
        "tool output",
      ).output;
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
