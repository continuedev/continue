// Modified in the "Continue非公式日本語版" fork (© Schwarzemona) - see FORK_CHANGES.md
import type { Tool } from "../..";

import type { ToolPolicy } from "@continuedev/terminal-security";
import type { ResolvedPath } from "../../util/pathResolver";
import { resolveInputPath } from "../../util/pathResolver";
import { BUILT_IN_GROUP_NAME, BuiltInToolNames } from "../builtIn";
import { evaluateFileAccessPolicy } from "../policies/fileAccess";

export const lsTool: Tool = {
  type: "function",
  displayTitle: "ls",
  wouldLikeTo: "{{{ dirpath }}}内を確認します",
  isCurrently: "{{{ dirpath }}}内を確認中",
  hasAlready: "{{{ dirpath }}}の内容確認に成功",
  hasFailed: "{{{ dirpath }}}の内容確認に失敗",
  hasCanceled: "ディレクトリ内容の確認を中止しました",
  readonly: true,
  isInstant: true,
  group: BUILT_IN_GROUP_NAME,
  function: {
    name: BuiltInToolNames.LSTool,
    description:
      "指定されたディレクトリ内のファイルとフォルダの一覧を返します。",
    parameters: {
      type: "object",
      properties: {
        dirpath: {
          type: "string",
          description:
            "ディレクトリのパス。プロジェクトルートからの相対パス、絶対パス、チルダパス(~/...)、またはfile://URIが指定できます。スラッシュ(/)を使用したパスを指定します。",
        },
        recursive: {
          type: "boolean",
          description:
            "true の場合、ファイルとフォルダを再帰的に一覧表示します。予期しない大量の結果を防ぐため、使用は控えめにします。",
        },
      },
    },
  },
  defaultToolPolicy: "allowedWithoutPermission",
  systemMessageDescription: {
    prefix: `指定されたディレクトリ内のファイルとフォルダを一覧表示するには、"dirpath" と "recursive" を指定して ${BuiltInToolNames.LSTool} ツールを呼び出してください。例:`,
    exampleArgs: [
      ["dirpath", "path/to/dir"],
      ["recursive", "false"],
    ],
  },
  toolCallIcon: "FolderIcon",
  preprocessArgs: async (args, { ide }) => {
    // 旧名 dirPath は移行期の暫定受理（ADR 118）
    const dirPath = (args.dirpath ?? args.dirPath) as string;

    // Default to current directory if no path provided
    const pathToResolve = dirPath || ".";
    const resolvedPath = await resolveInputPath(ide, pathToResolve);

    return {
      resolvedPath,
    };
  },
  evaluateToolCallPolicy: (
    basePolicy: ToolPolicy,
    _: Record<string, unknown>,
    processedArgs?: Record<string, unknown>,
  ): ToolPolicy => {
    const resolvedPath = processedArgs?.resolvedPath as
      ResolvedPath | null | undefined;
    if (!resolvedPath) return basePolicy;

    return evaluateFileAccessPolicy(basePolicy, resolvedPath.isWithinWorkspace);
  },
};
