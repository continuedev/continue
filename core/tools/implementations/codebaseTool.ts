// Modified in the "Continue非公式日本語版" fork (© Schwarzemona) - see FORK_CHANGES.md
import type { ToolImpl } from ".";
import type { RangeInFile } from "../..";
import { retrieveContextItemsFromEmbeddings } from "../../context/retrieval/retrieval";
import { deduplicateArray } from "../../util/index";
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

    // 検索結果のファイルは uri 付き ContextItem のまま返すと、GUI 側のクリックで
    // 1 件目のファイルが直接開かれてしまう。grep 系と同じく uri なしの単一 Item へ
    // 集約し、クリックで開かれる仮想ファイルの中身を assistant へ渡る tool result
    // (全 output[].content の \n 結合) と一致させる。
    // 並びは retrieval の関連度順を保持し、同一ファイルは初出（最も関連度の高いチャンク）だけ残す。
    const fileItems = deduplicateArray(
      results.filter((result) => result.uri?.type === "file"),
      (a, b) => a.uri?.value === b.uri?.value,
    );
    const filePaths = fileItems.map((result) => result.content);

    // If no results found, return helpful message
    if (filePaths.length === 0) {
      return [
        {
          name: "結果なし",
          description: "コードベース検索",
          content: `クエリ「${query}」に関連ファイルが見つかりませんでした`,
        },
      ];
    }

    return [
      {
        name: "検索結果",
        description: "コードベース検索の結果",
        content: filePaths.join("\n"),
      },
    ];
  } catch (error) {
    return [
      {
        name: "エラー",
        description: "コードベース検索エラー",
        content: `コードベースの検索に失敗しました: ${error instanceof Error ? error.message : String(error)}`,
      },
    ];
  }
};
