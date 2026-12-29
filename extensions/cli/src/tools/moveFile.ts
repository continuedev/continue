// File name: moveFile.ts
// © 2026 Schwarzemona All rights reserved.
/**
 * core の `move_file` を CLI から使う薄いラッパ。
 */
import { moveFileTool as coreMoveFile } from "core/tools/definitions/moveFile.js";
import { moveFileImpl } from "core/tools/implementations/moveFile.js";

import { createCoreBackedTool } from "../coreBridge/coreTool.js";
import type { CliIde } from "../coreBridge/cliIde.js";
import type { Tool } from "./types.js";

export function buildMoveFileTool(ide?: CliIde): Tool {
  return createCoreBackedTool({
    coreTool: coreMoveFile,
    impl: moveFileImpl,
    name: "MoveFile",
    description:
      "ファイルまたはディレクトリを移動・名前変更します。移動先の既存ファイルは上書きされません。",
    preview: (args) => `移動予定: ${String(args.from)} → ${String(args.to)}`,
    ide,
  });
}

export const moveFileCliTool = buildMoveFileTool();
