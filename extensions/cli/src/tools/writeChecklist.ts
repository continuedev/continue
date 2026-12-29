// Modified in the "Continue非公式日本語版" fork (© Schwarzemona) - see FORK_CHANGES.md
// File name: writeChecklist.ts
// © 2026 Schwarzemona All rights reserved.
/**
 * CLI の `Checklist` は core の `write_checklist` 定義・実装を使う。
 * 既存の `Task list status:` 出力は TUI/ヘッドレスでの表示互換として維持する。
 */
import { writeChecklistTool as coreWriteChecklistTool } from "core/tools/definitions/writeChecklist.js";
import {
  normalizeChecklist,
  writeChecklistImpl,
} from "core/tools/implementations/writeChecklist.js";

import { createCoreToolExtras } from "../coreBridge/toolExtras.js";

import { Tool } from "./types.js";

export const writeChecklistTool: Tool = {
  name: "Checklist",
  displayName: "Checklist",
  description: coreWriteChecklistTool.function.description,
  parameters: coreWriteChecklistTool.function.parameters,
  readonly: coreWriteChecklistTool.readonly,
  isBuiltIn: true,
  preprocess: async (args: { checklist: string }) => {
    return {
      preview: [
        {
          type: "checklist" as const,
          content: normalizeChecklist(args.checklist ?? ""),
        },
      ],
      args,
    };
  },
  run: async (args: { checklist: string }): Promise<string> => {
    const items = await writeChecklistImpl(
      { checklist: args.checklist ?? "" },
      createCoreToolExtras({
        tool: coreWriteChecklistTool,
      }),
    );

    return `Task list status:\n${items[0]?.content ?? args.checklist ?? ""}`;
  },
};
