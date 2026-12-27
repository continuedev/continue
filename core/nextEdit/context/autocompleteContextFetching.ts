// Modified in the "Continue非公式日本語版" fork (© Schwarzemona) - see FORK_CHANGES.md
import type { Position } from "../..";
import { ContextRetrievalService } from "../../autocomplete/context/ContextRetrievalService";
import { getAllSnippetsWithoutRace } from "../../autocomplete/snippets/getAllSnippets";
import type { AutocompleteCodeSnippet } from "../../autocomplete/snippets/types";
import { renderPrompt } from "../../autocomplete/templating";
import type { GetLspDefinitionsFunction } from "../../autocomplete/types";
import { HelperVars } from "../../autocomplete/util/HelperVars";
import type {
  AutocompleteInput,
  RecentlyEditedRange,
} from "../../autocomplete/util/types";
import type { ConfigHandler } from "../../config/ConfigHandler";
import type { IDE, ILLM } from "../../index";
import { isSecurityConcern } from "../../indexing/ignore";
import { DEFAULT_AUTOCOMPLETE_OPTS } from "../../util/parameters";

/**
 * Gets the formatted autocomplete context string that would be used for autocomplete at the given position.
 * This function mimics the context generation pipeline from the autocomplete system without triggering
 * an actual completion.
 *
 * @param filepath - The file path where context is being requested
 * @param pos - The position in the file where context is being requested
 * @param ide - The IDE interface for file system operations
 * @param configHandler - The config handler to load user configuration
 * @param getDefinitionsFromLsp - Function to get LSP definitions (can be a no-op function if not needed)
 * @param autocompleteModel - Optional autocomplete model to use (if not provided, uses configured autocomplete model)
 * @param recentlyEditedRanges - Recently edited ranges (defaults to empty array)
 * @param recentlyVisitedRanges - Recently visited ranges (if not provided, will fetch current live data like real autocomplete)
 * @param maxPromptTokens - Optional override for maximum number of tokens (if not provided, uses config)
 * @param manuallyPassFileContents - Optional file contents to use instead of reading from disk (should match current editor state)
 * @returns Promise that resolves to the formatted context string
 */
export const getAutocompleteContext = async (
  filepath: string,
  pos: Position,
  ide: IDE,
  configHandler: ConfigHandler,
  getDefinitionsFromLsp: GetLspDefinitionsFunction = () => Promise.resolve([]),
  recentlyEditedRanges: RecentlyEditedRange[],
  recentlyVisitedRanges: AutocompleteCodeSnippet[],
  maxPromptTokens: number,
  manuallyPassFileContents: string,
  autocompleteModel?: ILLM | string,
  // 索引・LSP・編集履歴など autocomplete 入力子を集約した引数列表で 10 個。
  // object 化は呼び出し側全箇所の変更を要するため、閾値超過を明示して許容する。
  // eslint-disable-next-line max-params
): Promise<string> => {
  if (!recentlyEditedRanges) recentlyEditedRanges = [];
  if (!recentlyVisitedRanges) recentlyVisitedRanges = [];

  const input: AutocompleteInput = {
    isUntitledFile: false,
    completionId: `context-fetch-${Date.now()}`,
    filepath,
    pos,
    recentlyVisitedRanges,
    recentlyEditedRanges,
    manuallyPassFileContents,
  };

  const { config } = await configHandler.loadConfig();
  if (!config) {
    throw new Error("設定が利用できません");
  }

  if (isSecurityConcern(input.filepath)) {
    throw new Error(
      "このファイルはセキュリティ上の懸念があるため、オートコンプリートを無効にします",
    );
  }

  // Use provided autocomplete model or fall back to configured autocomplete model
  let finalModel: ILLM;
  let modelNameForTemplating: string;

  if (autocompleteModel) {
    if (typeof autocompleteModel === "string") {
      // Try to find the model in config first
      const foundModel = config.modelsByRole.autocomplete.find(
        (m) => m.title === autocompleteModel,
      );
      if (foundModel) {
        finalModel = foundModel;
        modelNameForTemplating = foundModel.model;
      } else {
        // Model not found in config, but we can still use it for template selection
        const configuredModel = config.selectedModelByRole.autocomplete;
        if (!configuredModel) {
          throw new Error(
            "オートコンプリートモデルが設定されておらず、指定されたモデルも設定に見つかりませんでした",
          );
        }
        finalModel = configuredModel;
        modelNameForTemplating = autocompleteModel; // Use the provided string for template selection
      }
    } else {
      finalModel = autocompleteModel;
      modelNameForTemplating = autocompleteModel.model;
    }
  } else {
    const configuredModel = config.selectedModelByRole.autocomplete;
    if (!configuredModel) {
      throw new Error(
        "オートコンプリートモデルが設定されておらず、モデルも指定されていません",
      );
    }
    finalModel = configuredModel;
    modelNameForTemplating = configuredModel.model;
  }

  const options = {
    ...DEFAULT_AUTOCOMPLETE_OPTS,
    ...config.tabAutocompleteOptions,
    ...finalModel.autocompleteOptions,
    ...(maxPromptTokens && { maxPromptTokens }),
  };

  if (finalModel.promptTemplates?.autocomplete) {
    options.template = finalModel.promptTemplates.autocomplete as string;
  }

  const helper = await HelperVars.create(
    input,
    options,
    modelNameForTemplating,
    ide,
  );

  const contextRetrievalService = new ContextRetrievalService(ide);

  await contextRetrievalService.initializeForFile(filepath);

  const [snippetPayload, workspaceDirs] = await Promise.all([
    getAllSnippetsWithoutRace({
      helper,
      ide: ide,
      getDefinitionsFromLsp: getDefinitionsFromLsp,
      contextRetrievalService: contextRetrievalService,
    }),
    ide.getWorkspaceDirs(),
  ]);

  const { prefix } = renderPrompt({
    snippetPayload,
    workspaceDirs,
    helper,
  });

  return prefix;
};
