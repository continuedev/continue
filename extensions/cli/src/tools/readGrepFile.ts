// File name: readGrepFile.ts
// © 2026 Schwarzemona All rights reserved.
/**
 * core の `read_grep_file` を CLI から使う薄いラッパ。
 * 一致行を `行番号: 本文` で返す（GrepFile は行番号のみを返す）。
 */
import { readGrepFileTool as coreReadGrepFile } from "core/tools/definitions/readGrepFile.js";
import { readGrepFileImpl } from "core/tools/implementations/readGrepFile.js";

import { createCoreBackedTool } from "../coreBridge/coreTool.js";
import type { CliIde } from "../coreBridge/cliIde.js";
import type { Tool } from "./types.js";

export function buildReadGrepFileTool(ide?: CliIde): Tool {
  return createCoreBackedTool({
    coreTool: coreReadGrepFile,
    impl: readGrepFileImpl,
    name: "ReadGrepFile",
    description:
      "1ファイル内で正規表現に一致した行を「行番号: 本文」で返します。ripgrep が無くても使えます。",
    preview: (args) =>
      `一致行取得予定: ${String(args.filepath)} / ${String(args.pattern)}`,
    ide,
  });
}

export const readGrepFileCliTool = buildReadGrepFileTool();
