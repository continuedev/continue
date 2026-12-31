// File name: getDate.ts
// © 2026 Schwarzemona All rights reserved.
/**
 * core の `get_date` を CLI から使う薄いラッパ。
 */
import { getDateTool as coreGetDate } from "core/tools/definitions/getDate.js";
import { getDateImpl } from "core/tools/implementations/getDate.js";

import { createCoreBackedTool } from "../coreBridge/coreTool.js";
import type { CliIde } from "../coreBridge/cliIde.js";
import type { Tool } from "./types.js";

export function buildGetDateTool(ide?: CliIde): Tool {
  return createCoreBackedTool({
    coreTool: coreGetDate,
    impl: getDateImpl,
    name: "GetDate",
    preview: () => "現在の日時を取得予定",
    ide,
  });
}

export const getDateCliTool = buildGetDateTool();
