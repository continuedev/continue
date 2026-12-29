// File name: readRange.ts
// © 2026 Schwarzemona All rights reserved.
/**
 * core の `read_file_range` を CLI から使う薄いラッパ。
 * 実装は `core/tools/implementations/readFileRange.ts`（行範囲読み・セキュリティチェック）。
 */
import { readFileRangeTool as coreReadFileRange } from "core/tools/definitions/readFileRange.js";
import { readFileRangeImpl } from "core/tools/implementations/readFileRange.js";

import { createCoreBackedTool } from "../coreBridge/coreTool.js";
import type { CliIde } from "../coreBridge/cliIde.js";
import type { Tool } from "./types.js";

export function buildReadRangeTool(ide?: CliIde): Tool {
  return createCoreBackedTool({
    coreTool: coreReadFileRange,
    impl: readFileRangeImpl,
    name: "ReadRange",
    description:
      "既存ファイルの指定行範囲を読み取ります(行番号は1始まり)。長いファイルの部分読み込みに適します。",
    preview: (args) =>
      `読み込み予定: ${String(args.filepath)} (${String(args.startLine)}-${String(args.endLine)}行目)`,
    ide,
  });
}

export const readRangeTool = buildReadRangeTool();
