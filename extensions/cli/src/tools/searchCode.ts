// Modified in the "Continue非公式日本語版" fork (© Schwarzemona) - see FORK_CHANGES.md
// File name: searchCode.ts
// © 2026 Schwarzemona All rights reserved.
/**
 * CLI の `Search` は core の `grep_search` 定義・実装を使う。
 * 実行には `CliIde.getSearchResults()` が使う ripgrep が必要なため、
 * Glob と同じ capability ゲートを維持する。
 */
import { grepSearchTool as coreGrepSearchTool } from "core/tools/definitions/grepSearch.js";
import { grepSearchImpl } from "core/tools/implementations/grepSearch.js";

import { createCoreBackedTool } from "../coreBridge/coreTool.js";
import { runRipgrep } from "../coreBridge/ripgrep.js";

import { Tool } from "./types.js";

export function checkIfRipgrepIsInstalled(): Promise<boolean> {
  return runRipgrep(process.cwd(), ["--version"], {})
    .then((output) => output.trim().startsWith("ripgrep"))
    .catch(() => false);
}

export const searchCodeTool: Tool = createCoreBackedTool({
  coreTool: coreGrepSearchTool,
  impl: grepSearchImpl,
  name: "Search",
  description:
    "プロジェクト内のファイル内容に対して正規表現で検索し、一致したファイルパスを返します。出力が切り詰められることがあるため、対象を絞ったパターンを使用します。一致行の本文が必要場合は ReadGrepFile を使ってください。",
  preview: (args) => {
    const query = typeof args.query === "string" ? args.query : "";
    const truncated = query.length > 50 ? `${query.slice(0, 50)}...` : query;
    return `検索予定: "${truncated}"`;
  },
});
