// Modified in the "Continue非公式日本語版" fork (© Schwarzemona) - see FORK_CHANGES.md
import { BaseContextProvider } from "../";
import type {
  ContextItem,
  ContextProviderDescription,
  ContextProviderExtras,
  ContextSubmenuItem,
  LoadSubmenuItemsArgs,
} from "../../";
import { MCPManagerSingleton } from "../mcp/MCPManagerSingleton";

interface MCPContextProviderOptions {
  mcpId: string;
  serverName: string;
  submenuItems: ContextSubmenuItem[];
}

class MCPContextProvider extends BaseContextProvider {
  static description: ContextProviderDescription = {
    title: "mcp",
    displayTitle: "MCP",
    description: "MCP リソース",
    type: "submenu",
    renderInlineAs: "",
  };
  override get description(): ContextProviderDescription {
    return {
      title: `${MCPContextProvider.description.title}-${this.options.mcpId}`,
      displayTitle: this.options.serverName
        ? `${this.options.serverName as string} のリソース`
        : "MCP",
      renderInlineAs: "",
      description: "MCP リソース",
      type: "submenu",
    };
  }

  static encodeMCPResourceId(mcpId: string, uri: string): string {
    return JSON.stringify({ mcpId, uri });
  }

  static decodeMCPResourceId(mcpResourceId: string): {
    mcpId: string;
    uri: string;
  } {
    return JSON.parse(mcpResourceId);
  }

  constructor(options: any) {
    super(options as Record<string, unknown>);
  }

  /**
   * Continue experimentally supports resource templates (https://modelcontextprotocol.io/docs/concepts/resources#resource-templates)
   * by allowing specifically just the "query" variable in the template, which we will update with the full input of the user in the input box
   */
  private insertInputToUriTemplate(uri: string, query: string): string {
    const TEMPLATE_VAR = "query";
    if (uri.includes(`{${TEMPLATE_VAR}}`)) {
      // Sending an empty string will result in an error, so we instead send "null"
      const queryOrNull = query.trim() === "" ? "null" : query;
      return uri.replace(`{${TEMPLATE_VAR}}`, encodeURIComponent(queryOrNull));
    }
    return uri;
  }

  async getContextItems(
    query: string,
    extras: ContextProviderExtras,
  ): Promise<ContextItem[]> {
    const { mcpId, uri } = MCPContextProvider.decodeMCPResourceId(query);

    const connection = MCPManagerSingleton.getInstance().getConnection(mcpId);
    if (!connection) {
      throw new Error(`MCP 接続 "${mcpId}" が見つかりません`);
    }

    const resourceuri = this.insertInputToUriTemplate(uri, extras.fullInput);
    const { contents } = await connection.getResource(resourceuri);

    // map は同期で全要素を生成するため Promise.all は不要で、結果だけを Promise で包む。
    // 本体の throw は async 関数 getContextItems の rejection になる（従来と同じ）。
    return Promise.resolve(
      contents.map((resource) => {
        if (!("text" in resource) || typeof resource.text !== "string") {
          throw new Error(
            "Continue は現在 MCP からのテキストリソースのみをサポートしています",
          );
        }
        return {
          name: resource.uri,
          description: resource.uri,
          content: resource.text,
          uri: {
            type: "url",
            value: resource.uri,
          },
        };
      }),
    );
  }

  loadSubmenuItems(_args: LoadSubmenuItemsArgs): Promise<ContextSubmenuItem[]> {
    return Promise.resolve(
      (this.options as unknown as MCPContextProviderOptions).submenuItems.map(
        (item) => ({
          ...item,
          id: JSON.stringify({
            mcpId: (this.options as unknown as MCPContextProviderOptions).mcpId,
            uri: item.id,
          }),
        }),
      ),
    );
  }
}

export default MCPContextProvider;
