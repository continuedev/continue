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
import { services } from "../services/index.js";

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
  description: `ターミナルコマンドを実行し、その出力を返します

コマンドは現在の作業ディレクトリ（${process.cwd()}）から自動的に実行されるため、「cd」コマンドでディレクトリを変更する必要はありません。
完了を待たずに背面実行へ回すかは waitForCompletion で指定します。背面実行の結果は CheckBackgroundJob で取り出せます。

重要: ファイルの編集には bash コマンド（sed、awk など）ではなく Edit/MultiEdit ツールを使用してください。
`,
  preview: (args) => previewCommand(args.command),
  onPartialOutput: ({ toolCallId, contextItems }) => {
    if (!toolCallId) return;
    try {
      services.chatHistory.addToolResult(
        toolCallId,
        formatPartialOutput(contextItems),
        "calling",
      );
    } catch {
      // Ignore errors during streaming updates.
    }
  },
});
