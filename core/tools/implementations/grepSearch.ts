import { ToolImpl } from ".";
import { ContextItem } from "../..";
import { ContinueError, ContinueErrorReason } from "../../util/errors";
import { formatGrepSearchResults } from "../../util/grepSearch";
import { prepareQueryForRipgrep } from "../../util/regexValidator";
import { searchFailureText } from "../../util/searchFailure";
import { emptyGrepResult } from "../emptySearch";
import { getStringArg } from "../parseArgs";

const DEFAULT_GREP_SEARCH_RESULTS_LIMIT = 100;
const DEFAULT_GREP_SEARCH_CHAR_LIMIT = 7500; // ~1500 tokens, will keep truncation simply for now

/**
 * VS Code reports a finished search with no hits as this sentence, not as
 * empty stdout. Several workspace folders join one copy per folder.
 */
const VSCODE_NO_MATCHES =
  "No matches found. Build, secrets, etc. dirs and files are not included.";

/**
 * True when getSearchResults returned a finished search that found nothing:
 * blank stdout, or only the VS Code no-matches sentence. Match output has
 * lines starting with `./`. Any other non-empty text is a failure the IDE
 * stuffed into the result string (JetBrains used to return
 * "Error: Unable to execute ripgrep command.").
 */
export function grepResultsAreEmptySuccess(results: string): boolean {
  const lines = results
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length === 0) {
    return true;
  }
  return lines.every((line) => line === VSCODE_NO_MATCHES);
}

function splitGrepResultsByFile(content: string): ContextItem[] {
  const matches = [...content.matchAll(/^\.\/([^\n]+)$/gm)];

  const contextItems: ContextItem[] = [];

  for (let i = 0; i < matches.length; i++) {
    const match = matches[i];
    const filepath = match[1];
    const startIndex = match.index!;
    const endIndex =
      i < matches.length - 1 ? matches[i + 1].index! : content.length;

    // Extract grepped content for this file
    const fileContent = content
      .substring(startIndex, endIndex)
      .replace(/^\.\/[^\n]+\n/, "") // remove the line with file path
      .trim();

    if (fileContent) {
      contextItems.push({
        name: `Search results in ${filepath}`,
        description: `Grep search results from ${filepath}`,
        content: fileContent,
        uri: { type: "file", value: filepath },
      });
    }
  }

  return contextItems;
}

export const grepSearchImpl: ToolImpl = async (args, extras) => {
  const rawQuery = getStringArg(args, "query");

  const { query, warning } = prepareQueryForRipgrep(rawQuery);

  let results: string;
  try {
    results = await extras.ide.getSearchResults(
      query,
      DEFAULT_GREP_SEARCH_RESULTS_LIMIT,
    );
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : String(error);

    // Exit code 2 is any ripgrep error, not only a bad pattern: the text
    // says which, with ripgrep's own reason
    if (errorMessage.includes("Process exited with code 2")) {
      return [
        {
          name: "Search error",
          description: "The search query could not be processed",
          content: searchFailureText(rawQuery, query, errorMessage),
        },
      ];
    }

    throw new ContinueError(
      ContinueErrorReason.SearchExecutionFailed,
      errorMessage,
    );
  }

  if (typeof results !== "string") {
    throw new ContinueError(
      ContinueErrorReason.SearchExecutionFailed,
      String(results),
    );
  }

  // A workspace folder with no hits reports the VS Code sentence. Drop it
  // so hits from another folder are not mixed with that note.
  results = results
    .split(/\r?\n/)
    .filter((line) => line.trim() !== VSCODE_NO_MATCHES)
    .join("\n");

  const { formatted, numResults, truncated } = formatGrepSearchResults(
    results,
    DEFAULT_GREP_SEARCH_CHAR_LIMIT,
  );

  if (numResults === 0) {
    if (!grepResultsAreEmptySuccess(results)) {
      throw new ContinueError(
        ContinueErrorReason.SearchExecutionFailed,
        results.trim(),
      );
    }
    const content = warning
      ? `${emptyGrepResult(rawQuery)}\n${warning}`
      : emptyGrepResult(rawQuery);
    return [
      {
        name: "Search results",
        description: "Results from grep search",
        content,
      },
    ];
  }

  const truncationReasons: string[] = [];
  if (numResults === DEFAULT_GREP_SEARCH_RESULTS_LIMIT) {
    truncationReasons.push(
      `the number of results exceeded ${DEFAULT_GREP_SEARCH_RESULTS_LIMIT}`,
    );
  }
  if (truncated) {
    truncationReasons.push(
      `the number of characters exceeded ${DEFAULT_GREP_SEARCH_CHAR_LIMIT}`,
    );
  }

  let contextItems: ContextItem[];

  const splitByFile: boolean = args?.splitByFile || false;
  if (splitByFile) {
    contextItems = splitGrepResultsByFile(formatted);
  } else {
    contextItems = [
      {
        name: "Search results",
        description: "Results from grep search",
        content: formatted,
      },
    ];
  }

  // Add warnings about query modifications or truncation
  const warnings: string[] = [];
  if (warning) {
    warnings.push(warning);
  }
  if (truncationReasons.length > 0) {
    warnings.push(
      `Results were truncated because ${truncationReasons.join(" and ")}`,
    );
  }

  if (truncationReasons.length > 0) {
    contextItems.push({
      name: "Truncation warning",
      description: "",
      content: `The above search results were truncated because ${truncationReasons.join(" and ")}. The rest of the matches were left out.`,
    });
  }
  return contextItems;
};
