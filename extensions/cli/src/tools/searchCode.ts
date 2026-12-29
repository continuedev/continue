// Modified in the "Continue非公式日本語版" fork (© Schwarzemona) - see FORK_CHANGES.md
/**
 * CLI の `Search`。実行は `src/coreBridge/ripgrep.ts`（spawn で引数実行）を使い、
 * シェル文字列補間によるインジェクション余地を無くしている。
 * `.gitignore` の除外は ripgrep の native 挙動に委ねる（手で `-g "!pattern"` へ変換しない）。
 * 出力は行一致（core の `grep_search` はファイル一覧を返すため、意味は CLI 側のまま維持する）。
 */
import { SEARCH_SCOPE_NOTE } from "core/tools/implementations/searchScope.js";
import { ContinueError, ContinueErrorReason } from "core/util/errors.js";
import { prepareQueryForRipgrep } from "core/util/regexValidator.js";

import { getCliIde } from "../coreBridge/cliIde.js";
import { resolveExistingLocalPath } from "../coreBridge/paths.js";
import { NO_MATCH_MESSAGE, runRipgrep } from "../coreBridge/ripgrep.js";
import { parseEnvNumber } from "../util/truncateOutput.js";

import { Tool } from "./types.js";

// Output truncation defaults
export const DEFAULT_SEARCH_MAX_RESULTS = 100;
export const DEFAULT_SEARCH_MAX_RESULT_CHARS = 1000; // 1行当たりの上限

export function checkIfRipgrepIsInstalled(): Promise<boolean> {
  return runRipgrep(process.cwd(), ["--version"], {})
    .then((output) => output.trim().startsWith("ripgrep"))
    .catch(() => false);
}

function getSearchMaxResults(): number {
  return parseEnvNumber(
    process.env.CONTINUE_CLI_SEARCH_CODE_MAX_RESULTS,
    DEFAULT_SEARCH_MAX_RESULTS,
  );
}

function getSearchMaxResultChars(): number {
  return parseEnvNumber(
    process.env.CONTINUE_CLI_SEARCH_CODE_MAX_RESULT_CHARS,
    DEFAULT_SEARCH_MAX_RESULT_CHARS,
  );
}

export interface SearchOutputFormat {
  pattern: string;
  filePattern?: string;
  stdout: string;
  maxResults: number;
  maxLineChars: number;
  queryWarning?: string;
}

/** ripgrep の行一致出力を、件数と1行長の上限で整える（長い行は捨てずに省略する） */
export function formatSearchOutput(params: SearchOutputFormat): string {
  const { pattern, filePattern, stdout, maxResults, maxLineChars } = params;

  const scope = filePattern ? ` (ファイルパターン: ${filePattern})` : "";
  const lines = stdout.split(/\r?\n/).filter((line) => line.trim().length > 0);

  if (lines.length === 0) {
    return `パターン "${pattern}"${scope} に一致する項目は見つかりませんでした\n${SEARCH_SCOPE_NOTE}`;
  }

  let truncatedLines = 0;
  const shown = lines.slice(0, maxResults).map((line) => {
    if (line.length <= maxLineChars) {
      return line;
    }
    truncatedLines += 1;
    return `${line.slice(0, maxLineChars)}…(この行は全${line.length}文字)`;
  });

  const notes: string[] = [];
  if (lines.length > maxResults) {
    notes.push(`${lines.length}件のうち先頭${maxResults}件を表示しました`);
  }
  if (truncatedLines > 0) {
    notes.push(`${truncatedLines}行は${maxLineChars}文字で省略しました`);
  }
  if (params.queryWarning) {
    notes.push(`クエリをripgrep向けに調整しました。${params.queryWarning}`);
  }

  const suffix = notes.length > 0 ? `\n\n${notes.join(" / ")}` : "";
  return `パターン "${pattern}"${scope} の検索結果:\n\n${shown.join("\n")}${suffix}`;
}

export const searchCodeTool: Tool = {
  name: "Search",
  displayName: "Search",
  description:
    "コードベースを ripgrep (rg) で指定パターンにより検索し、一致行を「パス:行番号:本文」で返します。結果は100件、1行は1000文字で切り詰められます。",
  parameters: {
    type: "object",
    required: ["pattern"],
    properties: {
      pattern: {
        type: "string",
        description: "検索するパターン（正規表現。ripgrep の構法）",
      },
      path: {
        type: "string",
        description:
          "検索対象のパス（既定はワークスペースルート）。相対パス・絶対パス・チルダパスが指定できます。",
      },
      file_pattern: {
        type: "string",
        description:
          "結果を絞り込むための任意のファイルパターン（例: '*.ts'）。ripgrep の --glob に渡されます。",
      },
    },
  },
  readonly: true,
  isBuiltIn: true,
  preprocess: async (args) => {
    const truncatedPattern =
      args.pattern.length > 50
        ? args.pattern.substring(0, 50) + "..."
        : args.pattern;
    return {
      args,
      preview: [
        {
          type: "text",
          content: `検索予定: "${truncatedPattern}"`,
        },
      ],
    };
  },
  run: async (args: {
    pattern: string;
    path?: string;
    file_pattern?: string;
  }): Promise<string> => {
    const ide = getCliIde();
    let searchDir = ide.getWorkspaceLocalPath();
    if (args.path) {
      const resolved = await resolveExistingLocalPath(ide, args.path);
      if (!resolved) {
        throw new ContinueError(
          ContinueErrorReason.DirectoryNotFound,
          `パスを解決できませんでした: ${args.path}`,
        );
      }
      searchDir = resolved.localPath;
    }

    const { query, warning } = prepareQueryForRipgrep(args.pattern);
    const rgArgs = [
      "--line-number",
      "--with-filename",
      "--no-heading",
      "--color",
      "never",
      ...(args.file_pattern ? ["--glob", args.file_pattern] : []),
      "-e",
      query,
      ".",
    ];

    const maxResults = getSearchMaxResults();
    const maxLineChars = getSearchMaxResultChars();

    let stdout: string;
    try {
      stdout = await runRipgrep(searchDir, rgArgs, {
        // 1一致=1行なので、必要な件数に達した時点で kill する
        killAfterLines: maxResults,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      // ripgrep は exit 2 をregex parse error 以外の理由でも返すため、stderr で判別する
      if (message.includes("regex parse error")) {
        return `無効な正規表現パターンのため検索に失敗しました: ${args.pattern}`;
      }
      throw new ContinueError(
        ContinueErrorReason.SearchExecutionFailed,
        message,
      );
    }

    if (!stdout.trim() || stdout.trim() === NO_MATCH_MESSAGE) {
      return formatSearchOutput({
        pattern: args.pattern,
        filePattern: args.file_pattern,
        stdout: "",
        maxResults,
        maxLineChars,
        queryWarning: warning,
      });
    }

    return formatSearchOutput({
      pattern: args.pattern,
      filePattern: args.file_pattern,
      stdout,
      maxResults,
      maxLineChars,
      queryWarning: warning,
    });
  },
};
