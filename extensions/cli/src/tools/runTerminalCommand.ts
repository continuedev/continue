// Modified in the "Continue非公式日本語版" fork (© Schwarzemona) - see FORK_CHANGES.md
// File name: runTerminalCommand.ts
// © 2026 Schwarzemona All rights reserved.
/**
 * CLI の `Terminal` は core の `run_terminal_command` 定義・実装を使う。
 *
 * - CLI 公開名は `Terminal`。core の内部定義名は `run_terminal_command` のまま。
 * - core 側の `processTerminalStates` が前面/背面実行を保持するため、
 *   `CheckBackgroundJob` は core の `get_terminal_output` 側で参照する。
 * - partial output は CLI のチャット履歴へ書き戻し、実行中カードを最新化する。
 */
import { runTerminalCommandTool as coreRunTerminalCommand } from "core/tools/definitions/runTerminalCommand.js";
import { runTerminalCommandImpl } from "core/tools/implementations/runTerminalCommand.js";

import { createCoreBackedTool } from "../coreBridge/coreTool.js";
import { t } from "../i18n.js";

import { Tool } from "./types.js";

function formatPartialOutput(
  contextItems: { status?: string; content: string }[],
): string {
  return contextItems
    .map((item) =>
      item.status ? `${item.status}\n${item.content}` : item.content,
    )
    .join("\n\n");
}

function previewCommand(command: unknown): string {
  const text = typeof command === "string" ? command : "";
  const truncated = text.length > 60 ? `${text.slice(0, 60)}...` : text;
  return t(`Will run: ${truncated}`, `実行予定: ${truncated}`);
}

export const runTerminalCommandTool: Tool = createCoreBackedTool({
  coreTool: coreRunTerminalCommand,
  impl: runTerminalCommandImpl,
  name: "Terminal",
  preview: (args) => previewCommand(args.command),
  onPartialOutput: ({ toolCallId, contextItems }) => {
    if (!toolCallId) return;
    // services/index は ToolPermissionService を介して allBuiltIns を参照するため、
    // 静的 import は循環参照になる。実行時遅延 import で鎖を断つ。
    void (async () => {
      try {
        const { services } = await import("../services/index.js");
        services.chatHistory.addToolResult(
          toolCallId,
          formatPartialOutput(contextItems),
          "calling",
        );
      } catch {
        // Ignore errors during streaming updates.
      }
    })();
  },
});
