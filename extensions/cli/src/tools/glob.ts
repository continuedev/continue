// File name: glob.ts
// © 2026 Schwarzemona All rights reserved.
/**
 * core の `file_glob_search` を CLI から使う薄いラッパ。
 * 実行には ripgrep が必要（`CliIde.getFileResults` が rg を使う）ため、
 * 登録は `Search` と同じ capability ゲートに置く。
 */
import { globSearchTool as coreGlobSearch } from "core/tools/definitions/globSearch.js";
import { fileGlobSearchImpl } from "core/tools/implementations/globSearch.js";

import { createCoreBackedTool } from "../coreBridge/coreTool.js";
import type { CliIde } from "../coreBridge/cliIde.js";
import type { Tool } from "./types.js";

export function buildGlobTool(ide?: CliIde): Tool {
  return createCoreBackedTool({
    coreTool: coreGlobSearch,
    impl: fileGlobSearchImpl,
    name: "Glob",
    preview: (args) => {
      const dirpath = typeof args.dirpath === "string" ? args.dirpath : "";
      const scope = dirpath ? ` in ${dirpath}` : "";
      return `ファイル検索予定: ${String(args.pattern)}${scope}`;
    },
    ide,
  });
}

export const globCliTool = buildGlobTool();
