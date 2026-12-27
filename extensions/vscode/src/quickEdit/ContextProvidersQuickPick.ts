// Modified in the "Continue非公式日本語版" fork (© Schwarzemona) - see FORK_CHANGES.md
import { fetchwithRequestOptions } from "@continuedev/fetch";
import type { ContinueConfig, IDE } from "core";
import type { QuickPickItem } from "vscode";
import { window } from "vscode";

export function getContextProviderItems({
  contextProviders,
}: ContinueConfig): Promise<QuickPickItem[]> {
  if (!contextProviders) {
    return Promise.resolve([]);
  }

  const quickPickItems = contextProviders
    .filter((provider) => provider.description.type === "normal")
    .map((provider) => {
      return {
        label: provider.description.displayTitle,
        detail: provider.description.description,
      };
    });

  return Promise.resolve(quickPickItems);
}

export async function getContextProvidersString(
  selectedProviders: QuickPickItem[] | undefined,
  config: ContinueConfig,
  ide: IDE,
): Promise<string> {
  const contextItems = (
    await Promise.all(
      selectedProviders?.map((selectedProvider) => {
        // 外側の `provider`（find の結果）を shadow しないため、candidate と呼ぶ。
        const provider = config.contextProviders?.find(
          (candidate) =>
            candidate.description.displayTitle === selectedProvider.label,
        );

        if (!provider || !config.selectedModelByRole.chat) {
          // Promise.all の要素を Promise へ揃える（getContextItems を呼ばない
          // 分岐が素の配列を返すと non-thenable になる）
          return Promise.resolve([]);
        }

        return provider.getContextItems("", {
          config,
          ide,
          embeddingsProvider: config.selectedModelByRole.embed,
          reranker: config.selectedModelByRole.rerank,
          llm: config.selectedModelByRole.chat,
          fullInput: "",
          selectedCode: [],
          fetch: (url, init) =>
            fetchwithRequestOptions(url, init, config.requestOptions),
          isInAgentMode: false,
        });
      }) ?? [],
    )
  ).flat();

  return contextItems.map((item) => item.content).join("\n\n") + "\n\n---\n\n";
}

export async function getContextProviderQuickPickVal(
  config: ContinueConfig,
  ide: IDE,
) {
  const contextProviderItems = await getContextProviderItems(config);

  const quickPick = window.createQuickPick();

  quickPick.items = contextProviderItems;
  quickPick.title = "Context providers";
  quickPick.placeholder =
    "プロンプトに追加するコンテキストプロバイダーを選択してください";
  quickPick.canSelectMany = true;

  quickPick.show();

  const val = await new Promise<string>((resolve) => {
    quickPick.onDidAccept(() => {
      const selectedItems = Array.from(quickPick.selectedItems);
      getContextProvidersString(selectedItems, config, ide)
        .then(resolve)
        .catch((e) => {
          console.warn(`Fail to get context providers: ${e}`);
          resolve("");
        });
    });
  });

  quickPick.dispose();

  return val;
}
