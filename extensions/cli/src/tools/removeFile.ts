// File name: removeFile.ts
// © 2026 Schwarzemona All rights reserved.
/**
 * core の `remove_file` を CLI から使う薄いラッパ。
 * ディレクトリ削除は core 実装側で拒否される（1ファイルずつ削除する設計）。
 */
import { removeFileTool as coreRemoveFile } from "core/tools/definitions/removeFile.js";
import { removeFileImpl } from "core/tools/implementations/removeFile.js";

import { createCoreBackedTool } from "../coreBridge/coreTool.js";
import type { CliIde } from "../coreBridge/cliIde.js";
import type { Tool } from "./types.js";

export function buildRemoveFileTool(ide?: CliIde): Tool {
  return createCoreBackedTool({
    coreTool: coreRemoveFile,
    impl: removeFileImpl,
    name: "RemoveFile",
    description:
      "ファイルを削除します。ディレクトリは削除できず、必要なら配下のファイルを1つずつ削除します。",
    preview: (args) => `削除予定: ${String(args.filepath)}`,
    ide,
  });
}

export const removeFileCliTool = buildRemoveFileTool();
