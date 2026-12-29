// File name: grepFile.ts
// © 2026 Schwarzemona All rights reserved.
/**
 * core の `grep_file` を CLI から使う薄いラッパ。
 * ファイル本文ではなく「一致した行番号」を返すツール（read_grep_file と対）。
 */
import { grepFileTool as coreGrepFile } from "core/tools/definitions/grepFile.js";
import { grepFileImpl } from "core/tools/implementations/grepFile.js";

import { createCoreBackedTool } from "../coreBridge/coreTool.js";
import type { CliIde } from "../coreBridge/cliIde.js";
import type { Tool } from "./types.js";

export function buildGrepFileTool(ide?: CliIde): Tool {
  return createCoreBackedTool({
    coreTool: coreGrepFile,
    impl: grepFileImpl,
    name: "GrepFile",
    description:
      "1ファイル内で正規表現に一致した行番号を返します。行番号は1始まり、最大200件です。",
    preview: (args) =>
      `行番号検索予定: ${String(args.filepath)} / ${String(args.pattern)}`,
    ide,
  });
}

export const grepFileCliTool = buildGrepFileTool();
