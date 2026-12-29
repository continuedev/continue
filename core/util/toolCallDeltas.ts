// File name: toolCallDeltas.ts
// © 2026 Schwarzemona All rights reserved.
import type { ToolCall, ToolCallDelta } from "../index";

/**
 * ストリームで届く tool call delta 配列を、確定済みの ToolCall 配列へ
 * そのままマージする(OpenAI 形式のストリーミングの慣習に従う)。
 * - id 付き delta は id で既存の tool call に対応づける(無ければ新規追加)
 * - id なし delta は最新の tool call へ連結する
 * - name / arguments はチャンク分割されて届くため連結する
 *   (name は-progressively 再送されるケースでは上書き、arguments は
 *    既に JSON として parse できるなら確定済みとみなし連結しない)
 */
export function accumulateToolCallDeltas(
  deltas: ToolCallDelta[],
  accumulated: ToolCall[],
): void {
  for (const delta of deltas) {
    const target = delta.id
      ? accumulated.find((tc) => tc.id === delta.id)
      : accumulated[accumulated.length - 1];

    if (!target) {
      // id を伴わないチャンクが最初に届いた場合は対応先が無いので無視する
      if (!delta.id) {
        continue;
      }
      accumulated.push({
        id: delta.id,
        type: "function",
        function: {
          name: delta.function?.name ?? "",
          arguments: delta.function?.arguments ?? "",
        },
      });
      continue;
    }

    const nameDelta = delta.function?.name ?? "";
    if (nameDelta) {
      const currentName = target.function.name;
      target.function.name = nameDelta.startsWith(currentName)
        ? nameDelta
        : currentName + nameDelta;
    }

    const argsDelta = delta.function?.arguments ?? "";
    if (argsDelta) {
      let isComplete = false;
      try {
        JSON.parse(target.function.arguments);
        isComplete = true;
      } catch (_e) {
        // まだ不完全な JSON なので次のチャンクを連結する
      }
      if (!isComplete) {
        target.function.arguments += argsDelta;
      }
    }
  }
}
