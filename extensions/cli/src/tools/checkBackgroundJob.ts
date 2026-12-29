// Modified in the "Continue非公式日本語版" fork (© Schwarzemona) - see FORK_CHANGES.md
// File name: checkBackgroundJob.ts
// © 2026 Schwarzemona All rights reserved.
/**
 * CLI の `CheckBackgroundJob` は core の `get_terminal_output` 定義・実装を使う。
 *
 * core 側は `run_terminal_command` が保持した `toolCallId` 単位で出力を取り出す。
 * CLI 公開名は既存プロンプトとの互換性のため `CheckBackgroundJob` のまま。
 */
import { getTerminalOutputTool } from "core/tools/definitions/getTerminalOutput.js";
import { getTerminalOutputImpl } from "core/tools/implementations/getTerminalOutput.js";

import { createCoreBackedTool } from "../coreBridge/coreTool.js";

import { Tool } from "./types.js";

export const checkBackgroundJobTool: Tool = createCoreBackedTool({
  coreTool: getTerminalOutputTool,
  impl: getTerminalOutputImpl,
  name: "CheckBackgroundJob",
  description:
    "バックグラウンド化されたターミナル実行の状態・終了状況・出力を取り出します。toolCallId を省略すると実行中/保持中のIDを一覧します。",
  preview: (args) =>
    typeof args.toolCallId === "string" && args.toolCallId
      ? `ターミナル出力取得予定: ${args.toolCallId}`
      : "実行中/保持中のターミナル実行を一覧表示します",
});
