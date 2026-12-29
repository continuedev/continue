// File name: askQuestionImpl.ts
// © 2026 Schwarzemona All rights reserved.
import type { ClientToolImpl } from "./callClientTool";

/**
 * ask_question は即座には応答しない。
 * ツール呼び出しは "calling" のまま待機し、チャット上の選択肢ボタン/
 * 自由記述入力からの操作 respondToQuestionThunk が出力確定と再開を行う
 * (edit ツールの apply 待機パターンと同じ)。
 */
export const askQuestionImpl: ClientToolImpl = (_args, _toolCallId) => {
  return Promise.resolve({
    respondImmediately: false,
    output: undefined,
  });
};
