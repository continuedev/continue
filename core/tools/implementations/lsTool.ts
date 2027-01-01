// Modified in the "Continue非公式日本語版" fork (© Schwarzemona) - see FORK_CHANGES.md
import ignore from "ignore";

import type { ToolImpl } from ".";
import { walkDir } from "../../indexing/walkDir";
import { ContinueError, ContinueErrorReason } from "../../util/errors";
import { resolveInputPath } from "../../util/pathResolver";

export function resolveLsToolDirPath(dirPath: string | undefined) {
  if (!dirPath || dirPath === ".") {
    return ".";
  }
  return dirPath.replace(/\\/g, "/");
}

const MAX_LS_TOOL_LINES = 200;

export const lsToolImpl: ToolImpl = async (args, extras) => {
  // 旧名 dirPath は移行期の暫定受理（ADR 118）
  const requested = (args?.dirpath ?? args?.dirPath) as string | undefined;
  const dirPath = resolveLsToolDirPath(requested);
  const resolvedPath = await resolveInputPath(extras.ide, dirPath);
  if (!resolvedPath) {
    throw new ContinueError(
      ContinueErrorReason.DirectoryNotFound,
      `ディレクトリ「${requested}」が見つからないか、アクセスできません。絶対パス、相対パス、または~で始まるパスを使用できます。`,
    );
  }

  const entries = await walkDir(resolvedPath.uri, extras.ide, {
    returnRelativeUrisPaths: true,
    include: "both",
    recursive: args?.recursive ?? false,
    overrideDefaultIgnores: ignore(), // Show all directories including dist/, build/, etc.
  });

  const lines = entries.slice(0, MAX_LS_TOOL_LINES);

  const content =
    lines.length > 0
      ? lines.join("\n")
      : `「${resolvedPath.displayPath}」にファイルやフォルダは見つかりませんでした`;

  const contextItems = [
    {
      name: "ファイル/フォルダリスト",
      description: `「${resolvedPath.displayPath}」内のファイル/フォルダ`,
      content,
    },
  ];

  if (entries.length > MAX_LS_TOOL_LINES) {
    let warningContent = `${entries.length - MAX_LS_TOOL_LINES}個のlsエントリが切り詰められました`;
    if (args?.recursive) {
      warningContent += "。非再帰的な検索を試してください";
    }
    contextItems.push({
      name: "切り詰め警告",
      description: "",
      content: warningContent,
    });
  }

  return contextItems;
};
