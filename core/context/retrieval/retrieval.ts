// Modified in the "Continue非公式日本語版" fork (© Schwarzemona) - see FORK_CHANGES.md
import type { BranchAndDir, ContextItem, ContextProviderExtras } from "../../";
import { INSTRUCTIONS_BASE_ITEM } from "../providers/utils";

import type { RetrievalPipelineOptions } from "./pipelines/BaseRetrievalPipeline";
import NoRerankerRetrievalPipeline from "./pipelines/NoRerankerRetrievalPipeline";
import RerankerRetrievalPipeline from "./pipelines/RerankerRetrievalPipeline";
import { chunksToContextItems } from "./util";

const DEFAULT_N_FINAL = 25;

/**
 * `codebase` / `folder` コンテキストプロバイダの options から参照する検索調整パラメータ。
 * 設定由来の options は `Record<string, unknown>` であり欠損もあり得るため、
 * すべての項目を optional として受け取る。
 */
interface RetrievalProviderOptions {
  nFinal?: number;
  nRetrieve?: number;
  useReranking?: boolean;
}

export async function retrieveContextItemsFromEmbeddings(
  extras: ContextProviderExtras,
  options: RetrievalProviderOptions | undefined,
  filterDirectory: string | undefined,
): Promise<ContextItem[]> {
  // Currently you can use codebase without an embeddings provider and it will just skip the embeddings inputs
  // if (!extras.embeddingsProvider) {
  //   void extras.ide.showToast(
  //     "warning",
  //     "Set up an embeddings model to use this feature. Visit the docs to learn more: " +
  //       "https://docs.continue.dev/customize/model-roles/embeddings",
  //   );
  //   return [];
  // }
  const includeEmbeddings = !!extras.config.selectedModelByRole.embed;

  // Get tags to retrieve for
  const workspaceDirs = await extras.ide.getWorkspaceDirs();

  if (workspaceDirs.length === 0) {
    throw new Error("ワークスペースディレクトリが見つかりませんでした");
  }

  // Fill half of the context length, up to a max of 100 snippets
  const contextLength = extras.llm.contextLength;
  const tokensPerSnippet = 512;
  const nFinal =
    options?.nFinal ??
    Math.min(DEFAULT_N_FINAL, contextLength / tokensPerSnippet / 2);
  const useReranking = options?.useReranking ?? !!extras.reranker;
  const nRetrieve = useReranking ? options?.nRetrieve || 2 * nFinal : nFinal;

  const branches = (await Promise.race([
    Promise.all(workspaceDirs.map((dir) => extras.ide.getBranch(dir))),
    new Promise((resolve) => {
      setTimeout(() => {
        resolve(["NONE"]);
      }, 500);
    }),
  ])) as string[];

  const tags: BranchAndDir[] = workspaceDirs.map((directory, i) => ({
    directory,
    branch: branches[i],
  }));

  const pipelineType = useReranking
    ? RerankerRetrievalPipeline
    : NoRerankerRetrievalPipeline;

  const pipelineOptions: RetrievalPipelineOptions = {
    nFinal,
    nRetrieve,
    tags,
    filterDirectory,
    ide: extras.ide,
    input: extras.fullInput,
    llm: extras.llm,
    config: extras.config,
  };

  const pipeline = new pipelineType(pipelineOptions);
  const results = await pipeline.run({
    tags,
    filterDirectory,
    query: extras.fullInput,
    includeEmbeddings,
  });

  if (results.length === 0) {
    if (extras.config.disableIndexing) {
      void extras.ide.showToast("warning", "索引作成が無効です");
      return [];
    }
    if (extras.isInAgentMode) {
      return [
        {
          ...INSTRUCTIONS_BASE_ITEM,
          content: "結果が見つかりませんでした",
        },
      ];
    }
    return [];
  }

  // pipeline.run の戻り値は関連度順（LanceDB の _distance 昇順、reranker はスコア降順）
  // であり、ここで名前の整列順へ並べ替えると関連度が失われるため sort しない。
  return [
    {
      ...INSTRUCTIONS_BASE_ITEM,
      content: "以下の質問に関連があるファイルは上記です。",
    },
    ...chunksToContextItems(results, workspaceDirs),
  ];
}
