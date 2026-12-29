// File name: createDir.ts
// © 2026 Schwarzemona All rights reserved.
/**
 * core の `create_dir` を CLI から使う薄いラッパ。
 */
import { createDirTool as coreCreateDir } from "core/tools/definitions/createDir.js";
import { createDirImpl } from "core/tools/implementations/createDir.js";

import { createCoreBackedTool } from "../coreBridge/coreTool.js";
import type { CliIde } from "../coreBridge/cliIde.js";
import type { Tool } from "./types.js";

export function buildCreateDirTool(ide?: CliIde): Tool {
  return createCoreBackedTool({
    coreTool: coreCreateDir,
    impl: createDirImpl,
    name: "CreateDir",
    description:
      "新しいディレクトリを作成します。既に存在するパスには作成できません。",
    preview: (args) => `作成予定: ${String(args.dirpath)}`,
    ide,
  });
}

export const createDirCliTool = buildCreateDirTool();
