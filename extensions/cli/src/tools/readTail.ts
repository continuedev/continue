// File name: readTail.ts
// © 2026 Schwarzemona All rights reserved.
/**
 * core の `read_file_tail` を CLI から使う薄いラッパ。ログ末尾の確認などに使う。
 */
import { readFileTailTool as coreReadFileTail } from "core/tools/definitions/readFileTail.js";
import { readFileTailImpl } from "core/tools/implementations/readFileTail.js";

import { createCoreBackedTool } from "../coreBridge/coreTool.js";
import type { CliIde } from "../coreBridge/cliIde.js";
import type { Tool } from "./types.js";

export function buildReadTailTool(ide?: CliIde): Tool {
  return createCoreBackedTool({
    coreTool: coreReadFileTail,
    impl: readFileTailImpl,
    name: "ReadTail",
    description:
      "既存ファイルの末尾の数行を読み取ります。ログなど末尾が重要なファイルに向きます。",
    preview: (args) =>
      `読み込み予定: ${String(args.filepath)} (末尾${String(args.lines)}行)`,
    ide,
  });
}

export const readTailCliTool = buildReadTailTool();
