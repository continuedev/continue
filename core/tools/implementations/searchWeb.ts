import { ToolImpl } from ".";
import { fetchSearchResults } from "../../context/providers/webSearchBackend";
import { searchQuerySecretRefusal } from "../../util/fetchUrlSafety";
import { ContinueError, ContinueErrorReason } from "../../util/errors";
import { getStringArg } from "../parseArgs";
import {
  spotlightEnabled,
  spotlightItems,
  webSecretsChecked,
} from "./fetchUrlContent";

const DEFAULT_WEB_SEARCH_CHAR_LIMIT = 8000;

export const searchWebImpl: ToolImpl = async (args, extras) => {
  const query = getStringArg(args, "query");

  const refusal = webSecretsChecked(extras.allowSecretQueries)
    ? searchQuerySecretRefusal(
        extras.tool?.function.name ?? "search_web",
        query,
      )
    : undefined;
  if (refusal) {
    throw new ContinueError(ContinueErrorReason.Unspecified, refusal);
  }

  // The provider in force (web.search); the count is web.search.maxResults, default 5
  const webResults = await fetchSearchResults(query, undefined, extras.fetch, {
    callId: extras.toolCallId,
  });

  // Track truncated results
  const truncatedResults: string[] = [];

  // Check and truncate each result
  const processedResults = webResults.map((result, index) => {
    if (result.content.length > DEFAULT_WEB_SEARCH_CHAR_LIMIT) {
      truncatedResults.push(
        result.name || result.description || `Result #${index + 1}`,
      );
      return {
        ...result,
        content: result.content.substring(0, DEFAULT_WEB_SEARCH_CHAR_LIMIT),
      };
    }
    return result;
  });

  // Add truncation warning if needed
  if (truncatedResults.length > 0) {
    processedResults.push({
      name: "Truncation warning",
      description: "",
      content: `The content from the following search results was truncated because it exceeded the ${DEFAULT_WEB_SEARCH_CHAR_LIMIT} character limit: ${truncatedResults.join(", ")}. For more detailed information, consider refining your search query.`,
    });
  }

  // Titles, URLs and snippets are the search engine's text, which anyone can
  // write into: they go between the session's markers like a fetched page
  return spotlightEnabled(extras.config?.experimental?.spotlightUntrusted)
    ? spotlightItems(
        processedResults,
        "web search results",
        undefined,
        "Web search result",
      )
    : processedResults;
};
