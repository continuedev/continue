// File name: getTerminalOutput.ts
// © 2026 Schwarzemona All rights reserved.
import type { ToolImpl } from ".";
import type { ContextItem } from "../..";
import { ContinueError, ContinueErrorReason } from "../../util/errors";
import {
  getAllBackgroundedProcessIds,
  getAllRunningProcessIds,
  getBackgroundProcess,
  isProcessRunning,
  type BackgroundProcessInfo,
} from "../../util/processTerminalStates";
import { getOptionalStringArg } from "../parseArgs";

/** 経過秒。runTerminalCommand の duration 表示と同じ丸め方にする */
function formatElapsed(ms: number): string {
  return `${Math.round(ms / 1000)}秒`;
}

function describeStatus(info: BackgroundProcessInfo): string {
  if (info.completion) {
    return info.completion.succeeded
      ? `完了 (${info.completion.status})`
      : `停止 (${info.completion.status}: ${info.completion.reason})`;
  }
  return info.endedAt !== undefined ? "終了 (完了状態不明)" : "実行中";
}

/** 保持中の background 実行1件の結果を組み立てる */
export function backgroundOutputItem(info: BackgroundProcessInfo): ContextItem {
  const lines: string[] = [`状態: ${describeStatus(info)}`];
  lines.push(`開始: ${new Date(info.startedAt).toISOString()}`);
  if (info.endedAt !== undefined) {
    lines.push(`終了: ${new Date(info.endedAt).toISOString()}`);
    lines.push(`経過: ${formatElapsed(info.endedAt - info.startedAt)}`);
  }
  if (info.droppedFrontBytes > 0) {
    lines.push(`先頭 ${info.droppedFrontBytes} バイトは上限により省略しました`);
  }
  lines.push("", "--- 出力 ---", info.output || "(出力なし)");

  return {
    name: "ターミナル出力",
    description: info.toolCallId,
    content: lines.join("\n"),
  };
}

/** 一覧表示。toolCallId 未指定時と、見つからなかった時の手掛かりを兼ねる */
function listProcessesItem(): ContextItem {
  const backgrounded = getAllBackgroundedProcessIds();
  const running = getAllRunningProcessIds();
  const lines: string[] = [];

  if (backgrounded.length === 0 && running.length === 0) {
    lines.push("記録中のターミナル実行はありません");
  } else {
    if (running.length > 0) {
      lines.push(`前面実行中: ${running.join(", ")}`);
    }
    if (backgrounded.length > 0) {
      lines.push(`バックグラウンド: ${backgrounded.join(", ")}`);
    }
    lines.push("", "toolCallId を指定して再実行してください");
  }

  return {
    name: "ターミナル実行一覧",
    description: "get_terminal_output",
    content: lines.join("\n"),
  };
}

/** 参照する実行状態はメモリ内のみで完結する */
function buildTerminalOutputItems(
  args: Record<string, unknown>,
): ContextItem[] {
  const toolCallId = getOptionalStringArg(args, "toolCallId");

  if (!toolCallId) {
    return [listProcessesItem()];
  }

  const backgrounded = getBackgroundProcess(toolCallId);
  if (backgrounded) {
    return [backgroundOutputItem(backgrounded)];
  }

  if (isProcessRunning(toolCallId)) {
    return [
      {
        name: "ターミナル出力",
        description: toolCallId,
        content:
          "この実行は前面(foreground)です。出力は実行中のカードへ配信されており、完了まで待機します。",
      },
    ];
  }

  const available = [
    ...getAllBackgroundedProcessIds(),
    ...getAllRunningProcessIds(),
  ];
  throw new ContinueError(
    ContinueErrorReason.Unspecified,
    `ターミナル実行「${toolCallId}」の記録が見つかりません。実行中のID: ${available.length > 0 ? available.join(", ") : "なし"}`,
  );
}

/** core 側の実行状態はメモリ内のみで完結するため、実際の非同期処理は不要（ToolImpl 型に合わせる）。
 * then 経由にすることで、検出エラーは reject として callTool の catch に届く。 */
export const getTerminalOutputImpl: ToolImpl = (args) =>
  Promise.resolve().then(() => buildTerminalOutputItems(args));
