// Modified in the "Continue非公式日本語版" fork (© Schwarzemona) - see FORK_CHANGES.md
import { BaseContextProvider } from "..";
import type {
  ContextItem,
  ContextProviderDescription,
  ContextProviderExtras,
  ContextSubmenuItem,
  LoadSubmenuItemsArgs,
} from "../..";
import { clipboardCache } from "../../util/clipboardCache";

const MAX_CLIPBOARD_ITEMS = 10;

class ClipboardContextProvider extends BaseContextProvider {
  static description: ContextProviderDescription = {
    title: "clipboard",
    displayTitle: "クリップボード",
    description: "最近のコピー",
    type: "submenu",
  };

  get deprecationMessage() {
    return "クリップボードのコンテキストプロバイダーは使用されていないため非推奨です。将来のバージョンで削除されます。";
  }

  getContextItems(
    query: string,
    _extras: ContextProviderExtras,
  ): Promise<ContextItem[]> {
    // Assume the query is a cache id
    const id = query.trim();
    const content = clipboardCache.get(id);

    if (content) {
      clipboardCache.select(id);
      return Promise.resolve([
        {
          name: "クリップボード項目",
          description: content.slice(0, 20),
          content,
        },
      ]);
    }
    return Promise.resolve([]);
  }

  loadSubmenuItems(_args: LoadSubmenuItemsArgs): Promise<ContextSubmenuItem[]> {
    const recentClipboardItems = clipboardCache.getNItems(MAX_CLIPBOARD_ITEMS);
    console.log(recentClipboardItems);
    return Promise.resolve(
      recentClipboardItems.map((item, index) => {
        return {
          id: item.id,
          title: item.content.slice(0, 20),
          description: `#${index + 1}`,
        };
      }),
    );
  }
}

export default ClipboardContextProvider;
