// Modified in the "Continue非公式日本語版" fork (© Schwarzemona) - see FORK_CHANGES.md
import type { Tool } from "../..";
import { BUILT_IN_GROUP_NAME, BuiltInToolNames } from "../builtIn";

export const grepSearchTool: Tool = {
  type: "function",
  displayTitle: "Grep Search",
  wouldLikeTo: '"{{{ query }}}"を検索します',
  isCurrently: '"{{{ query }}}"を検索中',
  hasAlready: '"{{{ query }}}"の検索に成功',
  hasFailed: '"{{{ query }}}"の検索に失敗',
  hasCanceled: "検索を中止しました",
  readonly: true,
  isInstant: true,
  group: BUILT_IN_GROUP_NAME,
  function: {
    name: BuiltInToolNames.GrepSearch,
    description:
      "プロジェクト内のファイル内容に対して正規表現で検索し、ファイル名を返します。出力が切り詰められることがあるため、対象を絞ったパターンを使用します。",
    parameters: {
      type: "object",
      required: ["query"],
      properties: {
        query: {
          type: "string",
          description: "検索する正規表現パターン。",
        },
        dirpath: {
          type: "string",
          description:
            "検索対象を絞るディレクトリのパス。プロジェクトルートからの相対パス、絶対パス、チルダパス(~/...)、またはfile://URIが指定できます。省略した場合はワークスペース全体が対象です。",
        },
      },
    },
  },
  defaultToolPolicy: "allowedWithoutPermission",
  systemMessageDescription: {
    prefix: `プロジェクト内で grep 検索を実行するには、一致するクエリパターンを指定して ${BuiltInToolNames.GrepSearch} ツールを呼び出してください。検索対象を特定のディレクトリに絞る場合は dirpath を指定します。例:`,
    exampleArgs: [["query", ".*main_services.*"]],
  },
  toolCallIcon: "MagnifyingGlassIcon",
};
