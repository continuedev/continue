// Modified in the "Continue非公式日本語版" fork (© Schwarzemona) - see FORK_CHANGES.md
import type { ToolImpl } from ".";
import type { ContextItem } from "../..";
import { ContinueError, ContinueErrorReason } from "../../util/errors";
import {
  GREP_SEARCH_TIMEOUT_MS,
  formatGrepSearchResults,
  hasGrepSearchTimeoutMarker,
  stripGrepSearchTimeoutMarker,
} from "../../util/grepSearch";
import { resolveInputPath } from "../../util/pathResolver";
import { prepareQueryForRipgrep } from "../../util/regexValidator";
import { getStringArg } from "../parseArgs";

const DEFAULT_GREP_SEARCH_RESULTS_LIMIT = 100;
const DEFAULT_GREP_SEARCH_CHAR_LIMIT = 7500; // ~1500 tokens, will keep truncation simply for now

function splitGrepResultsByFile(content: string): ContextItem[] {
  const matches = [...content.matchAll(/^\.([/\\])([^\r\n]+)$/gm)];

  const contextItems: ContextItem[] = [];

  for (const match of matches) {
    const separator = match[1];
    const relativePath = match[2];
    const filepath =
      separator === "\\" ? relativePath.replace(/\\/g, "/") : relativePath;

    contextItems.push({
      name: `検索結果`,
      description: `Grep検索結果: ${filepath}`,
      content: filepath,
      uri: { type: "file", value: filepath },
    });
  }

  return contextItems;
}

export const grepSearchImpl: ToolImpl = async (args, extras) => {
  const rawQuery = getStringArg(args, "query");

  let dirUri: string | undefined;
  const dirPath = args?.dirPath as string | undefined;
  if (dirPath) {
    const resolved = await resolveInputPath(extras.ide, dirPath);
    // resolveInputPath skips the existence check for absolute/tilde/file:// paths,
    // and ripgrep then fails with an opaque spawn ENOENT on a missing cwd
    if (!resolved || !(await extras.ide.fileExists(resolved.uri))) {
      throw new ContinueError(
        ContinueErrorReason.DirectoryNotFound,
        `ディレクトリ「${dirPath}」を解決できませんでした`,
      );
    }
    dirUri = resolved.uri;
  }

  const { query, warning } = prepareQueryForRipgrep(rawQuery);

  let results: string;
  try {
    results = await extras.ide.getSearchResults(
      query,
      DEFAULT_GREP_SEARCH_RESULTS_LIMIT,
      dirUri,
    );
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : String(error);

    // ripgrep exits with 2 on any error, not only invalid patterns,
    // so the regex diagnosis is made from its stderr rather than the exit code
    if (errorMessage.includes("regex parse error")) {
      return [
        {
          name: "検索エラー",
          description: "検索クエリを処理できませんでした",
          content: `無効な正規表現パターンのため検索に失敗しました`,
        },
      ];
    }

    throw new ContinueError(
      ContinueErrorReason.SearchExecutionFailed,
      errorMessage,
    );
  }

  const timeoutSeconds = GREP_SEARCH_TIMEOUT_MS / 1000;
  const searchTimeoutWarning: ContextItem[] = [
    {
      name: "検索タイムアウト警告",
      description: "",
      content: `grep検索は${timeoutSeconds}秒で打ち切られました。結果は完全ではなく、一致が存在しないとは限りません。`,
    },
  ];

  const searchTimedOut = hasGrepSearchTimeoutMarker(results);
  const formattedResults = searchTimedOut
    ? stripGrepSearchTimeoutMarker(results)
    : results;

  const { formatted, numResults, truncated } = formatGrepSearchResults(
    formattedResults,
    DEFAULT_GREP_SEARCH_CHAR_LIMIT,
  );

  const queryWarning: ContextItem[] = warning
    ? [
        {
          name: "クエリ警告",
          description: "",
          content: `クエリをripgrep向けに調整しました。${warning}`,
        },
      ]
    : [];

  if (numResults === 0) {
    return [
      {
        name: "検索結果",
        description: "Grep検索の結果",
        content: searchTimedOut
          ? `検索は${timeoutSeconds}秒で打ち切られました。`
          : "検索の結果、一致する項目が見つかりませんでした",
      },
      ...(searchTimedOut ? searchTimeoutWarning : []),
      ...queryWarning,
    ];
  }

  const truncationReasons: string[] = [];
  if (numResults === DEFAULT_GREP_SEARCH_RESULTS_LIMIT) {
    truncationReasons.push(
      `結果が${DEFAULT_GREP_SEARCH_RESULTS_LIMIT}を超えました`,
    );
  }
  if (truncated) {
    truncationReasons.push(`${DEFAULT_GREP_SEARCH_CHAR_LIMIT}文字を超えました`);
  }

  let contextItems: ContextItem[];

  const splitByFile: boolean = args?.splitByFile || false;
  if (splitByFile) {
    contextItems = splitGrepResultsByFile(formatted);
  } else {
    contextItems = [
      {
        name: "検索結果",
        description: "Grep検索の結果",
        content: formatted,
      },
    ];
  }

  if (truncationReasons.length > 0) {
    contextItems.push({
      name: "切り詰め警告",
      description: "",
      content: `上記の検索結果は${truncationReasons.join("および")}のため切り詰められました`,
    });
  }
  return [
    ...contextItems,
    ...(searchTimedOut ? searchTimeoutWarning : []),
    ...queryWarning,
  ];
};
