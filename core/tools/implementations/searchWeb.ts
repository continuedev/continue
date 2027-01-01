import { ToolImpl } from ".";
import { fetchSearchResults } from "../../context/providers/webSearchBackend";
import { ContinueError, ContinueErrorReason } from "../../util/errors";
import { TRUNCATION_ITEM_NAME, toolNotice } from "../../util/fetchedText";
import { searchQuerySecretRefusal } from "../../util/fetchUrlSafety";
import { getWebConfig } from "../../util/webConfig";
import { getStringArg } from "../parseArgs";
import { spotlightItems, webSecretsChecked } from "./fetchUrlContent";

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

  if (webResults.length === 0) {
    return [
      {
        name: "Search results",
        description: "Results from web search",
        content: emptyWebSearchResult(query),
      },
    ];
  }

  const mark = getWebConfig().spotlight;

  // Track truncated results
  const truncatedResults: string[] = [];

  // Check and truncate each result
  const processedResults = webResults.map((result, index) => {
    if (result.content.length > DEFAULT_WEB_SEARCH_CHAR_LIMIT) {
      // The warning is outside the markers, so it carries no page text
      truncatedResults.push(
        (!mark && (result.name || result.description)) ||
          `Result #${index + 1}`,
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
    processedResults.push(
      toolNotice({
        name: TRUNCATION_ITEM_NAME,
        description: "",
        content: `The content from the following search results was truncated because it exceeded the ${DEFAULT_WEB_SEARCH_CHAR_LIMIT} character limit: ${truncatedResults.join(", ")}. The rest of each page was left out.`,
      }),
    );
  }

  // Titles, URLs and snippets are the search engine's text, which anyone can
  // write into: they go between the session's markers like a fetched page
  if (!mark) return processedResults;
  const wrapped = spotlightItems(processedResults, "web search results");
  // The row the person sees: numbered, so no page text is in the name, with
  // the hit's address to tell the rows apart and to open. Neither field is
  // part of what the model reads (only `content` is).
  return wrapped.map((item, index) => {
    const hit = webResults[index];
    if (!hit) return item; // the truncation warning
    return {
      ...item,
      name: `Web search result ${index + 1}`,
      description: hit.description,
      ...(isWebAddress(hit.description) && {
        uri: { type: "url" as const, value: hit.description },
      }),
    };
  });
};

function isWebAddress(address: string): boolean {
  try {
    return ["http:", "https:"].includes(new URL(address).protocol);
  } catch {
    return false;
  }
}
