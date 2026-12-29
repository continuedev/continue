// Modified in the "Continue非公式日本語版" fork (© Schwarzemona) - see FORK_CHANGES.md
// File name: readFile.ts
// © 2026 Schwarzemona All rights reserved.
/**
 * CLI の `Read` は core の `read_file` 実装を土台にする。
 *
 * - 解決・セキュリティ検査・core の token 制限は core 側へ寄せる。
 * - CLI 固有の文字数/行数上限と Edit 用の既読フラグはここで維持する。
 */
import * as fs from "node:fs";
import { fileURLToPath } from "node:url";

import { throwIfFileIsSecurityConcern } from "core/indexing/ignore.js";
import { readFileTool as coreReadFileTool } from "core/tools/definitions/readFile.js";
import { readFileImpl } from "core/tools/implementations/readFile.js";
import {
  throwIfFileExceedsReadTokenLimit,
  type ReadTokenLimitModel,
} from "core/tools/implementations/readFileLimit.js";
import { ContinueError, ContinueErrorReason } from "core/util/errors.js";

import { getCliIde } from "../coreBridge/cliIde.js";
import { getCliChatModelInfo } from "../coreBridge/chatModel.js";
import {
  createCoreToolExtras,
  formatCoreContextItems,
  getCoreToolMaxOutputChars,
} from "../coreBridge/toolExtras.js";
import {
  resolveExistingLocalPath,
  throwPathNotFound,
} from "../coreBridge/paths.js";
import { t } from "../i18n.js";
import {
  parseEnvNumber,
  truncateOutputFromEnd,
} from "../util/truncateOutput.js";

import { formatToolArgument } from "./formatters.js";
import { Tool, ToolRunContext } from "./types.js";

// Output truncation defaults
const DEFAULT_READ_FILE_MAX_CHARS = 100000; // ~25k tokens
const DEFAULT_READ_FILE_MAX_LINES = 5000;

function getReadFileMaxChars(): number {
  return parseEnvNumber(
    process.env.CONTINUE_CLI_READ_FILE_MAX_OUTPUT_CHARS,
    DEFAULT_READ_FILE_MAX_CHARS,
  );
}

function getReadFileMaxLines(): number {
  return parseEnvNumber(
    process.env.CONTINUE_CLI_READ_FILE_MAX_OUTPUT_LINES,
    DEFAULT_READ_FILE_MAX_LINES,
  );
}

// Track files that have been read in the current session
export const readFilesSet = new Set<string>();
export function markFileAsRead(filePath: string) {
  readFilesSet.add(filePath);
}

export interface ReadLimitCheck {
  content: string;
  filepath: string;
  parallelToolCallCount?: number;
  /** 未設定なら core の token 制限は省略される（ModelService 未初期化など） */
  tokenLimitModel?: ReadTokenLimitModel | null;
}

/**
 * 読み取り可否を判定する。順序は core 基準 -> CLI 基準。
 * 1. core の `throwIfFileExceedsReadTokenLimit`（contextLength/32 トークン）
 * 2. CLI 固有の文字数・行数上限（並列呼び出し数で按分）
 */
export async function throwIfContentExceedsReadLimits(
  params: ReadLimitCheck,
): Promise<void> {
  const { content, filepath } = params;

  if (params.tokenLimitModel) {
    try {
      await throwIfFileExceedsReadTokenLimit(content, params.tokenLimitModel);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new ContinueError(
        ContinueErrorReason.FileTooLarge,
        `${message}。ReadRange / ReadTail / GrepFile で範囲を絞ってください`,
      );
    }
  }

  // Divide limits by parallel tool call count to avoid context overflow
  const parallelCount = params.parallelToolCallCount ?? 1;
  const baseMaxLines = getReadFileMaxLines();
  const baseMaxChars = getReadFileMaxChars();
  const maxLines = Math.floor(baseMaxLines / parallelCount);
  const maxChars = Math.floor(baseMaxChars / parallelCount);
  const lineCount = content.split("\n").length;
  const charCount = content.length;

  if (charCount > maxChars || lineCount > maxLines) {
    const chars = charCount.toLocaleString();
    const lines = lineCount.toLocaleString();
    const maxCharsLabel = maxChars.toLocaleString();
    const maxLinesLabel = maxLines.toLocaleString();

    // Include note about single-tool limit when parallel calls reduce the limit
    const parallelNote =
      parallelCount > 1
        ? t(
            ` (Note: limit reduced due to ${parallelCount} parallel tool calls. Single-tool limit: ${baseMaxChars.toLocaleString()} characters or ${baseMaxLines.toLocaleString()} lines.)`,
            ` (注意: ${parallelCount} 件の並列ツール呼び出しのため上限が低下しています。単独呼び出し時の上限: ${baseMaxChars.toLocaleString()} 文字または ${baseMaxLines.toLocaleString()} 行。)`,
          )
        : "";

    throw new ContinueError(
      ContinueErrorReason.FileTooLarge,
      t(
        `File is too large to read: ${filepath} (${chars} characters, ${lines} lines). Maximum allowed: ${maxCharsLabel} characters or ${maxLinesLabel} lines.${parallelNote} Consider using terminal commands like 'head', 'tail', 'sed', or 'grep' to read targeted parts of the file.`,
        `ファイルを読み取るにはサイズが大きすぎます: ${filepath} (${chars} 文字、${lines} 行)。許可される上限: ${maxCharsLabel} 文字または ${maxLinesLabel} 行。${parallelNote} terminal コマンド（'head'、'tail'、'sed'、'grep' など）を使い、ファイルの必要な部分だけを読む方法も検討してください。`,
      ),
    );
  }
}

function markFileAsReadFromUri(uri: unknown): void {
  if (
    !uri ||
    typeof uri !== "object" ||
    !("type" in uri) ||
    uri.type !== "file" ||
    !("value" in uri) ||
    typeof uri.value !== "string"
  ) {
    return;
  }

  try {
    markFileAsRead(fs.realpathSync(fileURLToPath(uri.value)));
  } catch {
    // 読み取り自体を失敗させない。Edit 側の既読検査は別経路で拾える場合がある。
  }
}

export const readFileTool: Tool = {
  name: "Read",
  displayName: "Read",
  description: coreReadFileTool.function.description,
  parameters: coreReadFileTool.function.parameters,
  readonly: true,
  isBuiltIn: true,
  preprocess: async (args) => {
    const target = await resolveExistingLocalPath(getCliIde(), args.filepath);
    if (!target) {
      throwPathNotFound(args.filepath);
    }
    throwIfFileIsSecurityConcern(target.displayPath);

    return {
      args,
      preview: [
        {
          type: "text",
          content: t(
            `Will read ${formatToolArgument(target.localPath)}`,
            `${formatToolArgument(target.localPath)} を読み込みます`,
          ),
        },
      ],
    };
  },
  run: async (
    args: { filepath: string },
    context?: ToolRunContext,
  ): Promise<string> => {
    const items = await readFileImpl(
      { filepath: args.filepath },
      createCoreToolExtras({
        tool: coreReadFileTool,
        toolCallId: context?.toolCallId,
        ide: getCliIde(),
      }),
    );

    const content = items[0]?.content ?? "";
    markFileAsReadFromUri(items[0]?.uri);

    await throwIfContentExceedsReadLimits({
      content,
      filepath: args.filepath,
      parallelToolCallCount: context?.parallelToolCallCount,
      tokenLimitModel: getCliChatModelInfo(),
    });

    const combined = formatCoreContextItems(items);
    return truncateOutputFromEnd(
      combined,
      getCoreToolMaxOutputChars(),
      "tool output",
    ).output;
  },
};
