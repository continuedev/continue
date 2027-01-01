import { ToolImpl } from ".";
import { RangeInFile } from "../..";
import { retrieveContextItemsFromEmbeddings } from "../../context/retrieval/retrieval";
import { NO_REWRITE } from "../emptySearch";
import { getStringArg } from "../parseArgs";

export const codebaseToolImpl: ToolImpl = async (args, extras) => {
  const query = getStringArg(args, "query");

  try {
    const contextExtras = {
      config: extras.config,
      fullInput: query,
      embeddingsProvider: extras.config.selectedModelByRole.embed,
      reranker: extras.config.selectedModelByRole.rerank,
      llm: extras.llm,
      ide: extras.ide,
      selectedCode: [] as RangeInFile[],
      fetch: extras.fetch,
      isInAgentMode: true, // always true in tool call
    };

    // Use the existing retrieval function to get context items
    const results = await retrieveContextItemsFromEmbeddings(
      contextExtras,
      undefined,
      undefined,
    );

    // If no results found, return helpful message
    if (results.length === 0) {
      return [
        {
          name: "No Results",
          description: "Codebase search",
          content: `No relevant code found for query: "${query}". This is not an error: the search ran. The codebase may not be indexed, nothing may match, or embeddings may not be configured. ${NO_REWRITE}`,
        },
      ];
    }

    return results;
  } catch (error) {
    return [
      {
        name: "Error",
        description: "Codebase search error",
        content: `Failed to search codebase: ${error instanceof Error ? error.message : String(error)}`,
      },
    ];
  }
};
