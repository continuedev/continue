import { ToolImpl } from ".";
import { fetchSearchResults } from "../../context/providers/webSearchBackend";
import { getStringArg } from "../parseArgs";
import { spotlightEnabled, spotlightItems } from "./fetchUrlContent";

const DEFAULT_WEB_SEARCH_CHAR_LIMIT = 8000;

function emptyWebSearchResult(query: string): string {
  return [
    `search_web finished. Query: ${JSON.stringify(query)}`,
    "No results.",
    "This is not an error: the search ran.",
    "A later search with a slightly different query is not needed to confirm this.",
  ].join("\n");
}

export const searchWebImpl: ToolImpl = async (args, extras) => {
  const query = getStringArg(args, "query");

  // The provider in force (web.search); the count is web.search.maxResults, default 5
  const webResults = await fetchSearchResults(query, undefined, extras.fetch, {
    callId: extras.toolCallId,
  });

  if (webResults.length === 0) {
    return [
      {
        name: "Search results",
        description: "Results from web search",
        content: emptyWebSearchResult(query),
      },
    ];
  }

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
      content: `The content from the following search results was truncated because it exceeded the ${DEFAULT_WEB_SEARCH_CHAR_LIMIT} character limit: ${truncatedResults.join(", ")}. The rest of each page was left out.`,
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
