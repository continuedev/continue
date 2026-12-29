// Modified in the "Continue非公式日本語版" fork (© Schwarzemona) - see FORK_CHANGES.md
/**
 * ディレクトリ一覧。実装は core の `ls`（`lsToolImpl` + `walkDir`）をそのまま使う。
 * 1段のみだった CLI 独自版と違い、`recursive` 指定と200件上限（超過は警告付き）が効く。
 */
import { lsTool as coreLsTool } from "core/tools/definitions/ls.js";
import { lsToolImpl } from "core/tools/implementations/lsTool.js";
import { ContinueError, ContinueErrorReason } from "core/util/errors.js";

import { getCliIde } from "../coreBridge/cliIde.js";
import { resolveExistingLocalPath } from "../coreBridge/paths.js";
import { runCoreToolImpl } from "../coreBridge/toolExtras.js";

import { formatToolArgument } from "./formatters.js";
import { Tool } from "./types.js";

export const listFilesTool: Tool = {
  name: "List",
  displayName: "List",
  description:
    "ディレクトリ内のファイル・フォルダを一覧表示します。recursive:true で再帰列挙します(200件で切り詰め)",
  parameters: {
    type: "object",
    required: ["dirpath"],
    properties: {
      dirpath: {
        type: "string",
        description:
          "一覧表示するディレクトリへのパス。ワークスペース相対・絶対・~・file://URI が指定できます。",
      },
      recursive: {
        type: "boolean",
        description:
          "サブディレクトリも再帰的に列挙する場合は true。既定は false。",
      },
    },
  },
  readonly: true,
  isBuiltIn: true,
  preprocess: async (args) => {
    const target = await resolveExistingLocalPath(getCliIde(), args.dirpath);
    if (!target) {
      throw new ContinueError(
        ContinueErrorReason.DirectoryNotFound,
        `ディレクトリを解決できませんでした: ${args.dirpath}`,
      );
    }
    return {
      args,
      preview: [
        {
          type: "text",
          content: `一覧表示予定: ${formatToolArgument(target.localPath)}`,
        },
      ],
    };
  },
  run: async (args: {
    dirpath: string;
    recursive?: boolean;
  }): Promise<string> =>
    runCoreToolImpl(
      lsToolImpl,
      { dirPath: args.dirpath, recursive: args.recursive ?? false },
      { tool: coreLsTool, ide: getCliIde() },
    ),
};
