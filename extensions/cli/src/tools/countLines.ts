// File name: countLines.ts
// © 2026 Schwarzemona All rights reserved.
/**
 * core の `count_lines` を CLI から使う薄いラッパ。
 */
import { countLinesTool as coreCountLines } from "core/tools/definitions/countLines.js";
import { countLinesImpl } from "core/tools/implementations/countLines.js";

import { createCoreBackedTool } from "../coreBridge/coreTool.js";
import type { CliIde } from "../coreBridge/cliIde.js";
import type { Tool } from "./types.js";

export function buildCountLinesTool(ide?: CliIde): Tool {
  return createCoreBackedTool({
    coreTool: coreCountLines,
    impl: countLinesImpl,
    name: "CountLines",
    description:
      "ファイルの総行数を返します。ファイル末尾の行番号を知りたいときに使います。",
    preview: (args) => `行数取得予定: ${String(args.filepath)}`,
    ide,
  });
}

export const countLinesCliTool = buildCountLinesTool();
