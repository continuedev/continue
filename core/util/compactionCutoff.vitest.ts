// File name: compactionCutoff.vitest.ts
// © 2026 Schwarzemona All rights reserved.
import type { ChatHistoryItem, ContextItem, ToolCallState } from "../index.js";
import { describe, expect, it } from "vitest";
import {
  AUTO_COMPACT_THRESHOLD,
  availableTokensForCompaction,
  selectCompactionCutoffIndex,
  selectManualCompactionCutoffIndex,
} from "./compactionCutoff.js";

function uniqueWords(itemIndex: number, count: number): string {
  return Array.from(
    { length: count },
    (_, j) => `salt${itemIndex}token${j}xyz`,
  ).join(" ");
}

function makeItem(
  index: number,
  wordCount: number,
  extra: Partial<ChatHistoryItem> = {},
): ChatHistoryItem {
  // cutoff は role を問わないが、user/assistant 交互の素直な履歴レイアウトで検証する
  return {
    message: {
      id: `item-${index}`,
      role: index % 2 === 0 ? "user" : "assistant",
      content: uniqueWords(index, wordCount),
    } as any,
    contextItems: [],
    ...extra,
  };
}

function makeBigToolCallState(index: number, wordCount: number): ToolCallState {
  const output: ContextItem = {
    name: "Tool Result",
    description: "mock",
    content: uniqueWords(index, wordCount),
    icon: "code",
  };
  return {
    toolCallId: `tc-${index}`,
    toolCall: {
      id: `tc-${index}`,
      type: "function",
      function: { name: "run_terminal_command", arguments: "{}" },
    },
    status: "done",
    parsedArgs: {},
    output: [output],
  };
}

function makeLongHistory(count: number, wordsPerItem: number) {
  return Array.from({ length: count }, (_, i) => makeItem(i, wordsPerItem));
}

describe("selectCompactionCutoffIndex", () => {
  it("履歴が末尾予算を超える場合、末尾を残す cutoff を返す", () => {
    const history = makeLongHistory(60, 100);
    const cutoff = selectCompactionCutoffIndex({
      history,
      contextLength: 8000,
    });
    expect(cutoff).toBeGreaterThan(0);
    expect(cutoff).toBeLessThan(history.length - 1);
    // 保護末尾は最低でも最後の 1 項目
    expect(history.length - (cutoff + 1)).toBeGreaterThanOrEqual(1);
  });

  it("履歴全体が末尾予算に収まる場合、圧縮対象なしで -1 を返す", () => {
    const history = makeLongHistory(3, 5);
    const cutoff = selectCompactionCutoffIndex({
      history,
      contextLength: 128000,
    });
    expect(cutoff).toBe(-1);
  });

  it("旧 summary から新項目が少数の場合、再圧縮をスキップして -1 を返す", () => {
    const history = makeLongHistory(60, 100);
    history[history.length - 2].conversationSummary = "直前の要約";
    const cutoff = selectCompactionCutoffIndex({
      history,
      contextLength: 8000,
    });
    expect(cutoff).toBe(-1);
  });

  it("旧 summary が十分過去にある場合、再圧縮の cutoff を返す", () => {
    const history = makeLongHistory(60, 100);
    history[0].conversationSummary = "古い要約";
    const cutoff = selectCompactionCutoffIndex({
      history,
      contextLength: 8000,
    });
    expect(cutoff).toBeGreaterThan(0);
  });

  it("末尾付近に巨大な tool 出力がある場合、cutoff を後ろへ取り出力ごと要約へ含める", () => {
    const withOutput = makeLongHistory(60, 100);
    withOutput[58] = makeItem(58, 10, {
      message: {
        id: "assistant-big",
        role: "assistant",
        content: "",
        toolCalls: [
          {
            id: "tc-big",
            type: "function",
            function: { name: "run_terminal_command", arguments: "{}" },
          },
        ],
      } as any,
      toolCallStates: [makeBigToolCallState(999, 3000)],
    });

    // toolCallStates の出力を計数していれば 58 が予算境界になる(計数漏れなら 55 へ下がる)
    const cutoff = selectCompactionCutoffIndex({
      history: withOutput,
      contextLength: 8000,
    });
    expect(cutoff).toBe(58);
    // 保護末尾は巨大出力を含まない
    expect(withOutput[cutoff + 1]?.message.role).toBe("assistant");

    // 同一規模でも末尾の tool 出力がなければ圧縮される
    const withoutOutput = makeLongHistory(60, 100);
    const withoutOutputCutoff = selectCompactionCutoffIndex({
      history: withoutOutput,
      contextLength: 8000,
    });
    expect(withoutOutputCutoff).toBeGreaterThan(0);
    // cutoff は assistant で、直後が tool result でないこと(分断防止)
    expect(withoutOutput[withoutOutputCutoff].message.role).toBe("assistant");
    expect(withoutOutput[withoutOutputCutoff + 1]?.message.role).not.toBe(
      "tool",
    );
  });

  it("token 境界が assistant+tool 連鎖に落ちる場合、連鎖を保持して assistant 境界へ寄せる", () => {
    const history = makeLongHistory(12, 100);
    // index 10 = 大きい tool 呼び出し assistant、index 11 = その tool result。
    // 末尾予算(1000)より大きく、保護末尾単体(2000)は利得判定(2400)以内。
    history[10] = {
      ...makeItem(10, 500),
      message: {
        id: "item-10",
        role: "assistant",
        content: uniqueWords(10, 500),
        toolCalls: [
          {
            id: "tc-10",
            type: "function",
            function: { name: "run_terminal_command", arguments: "{}" },
          },
        ],
      } as any,
    };
    history[11] = {
      ...makeItem(11, 1),
      message: {
        id: "item-11",
        role: "tool",
        content: "tool output",
        toolCallId: "tc-10",
      } as any,
    };

    const cutoff = selectCompactionCutoffIndex({
      history,
      contextLength: 6000,
    });

    // cutoff は 10(assistant+tool 連鎖の親)ではなく、その手前の assistant 境界
    expect(cutoff).toBe(9);
    expect(history[cutoff].message.role).toBe("assistant");
    // 保護末尾は assistant 連鎖を分断せず tool result を保持する
    expect(history[cutoff + 1]?.message.role).toBe("assistant");
  });

  it("沈黙作業で assistant+tool 連鎖が末尾まで続く場合、連鎖の切れ目(tool 末尾)を cutoff とする", () => {
    const history = makeLongHistory(12, 30);
    // 6..9 = assistant+tool の連鎖、10 = 直近 assistant、11 = 送信されたばかりの user
    for (const i of [6, 8]) {
      history[i] = makeItem(i, 30, {
        message: {
          id: `item-${i}`,
          role: "assistant",
          content: uniqueWords(i, 30),
          toolCalls: [
            {
              id: `tc-${i}`,
              type: "function",
              function: { name: "run_terminal_command", arguments: "{}" },
            },
          ],
        } as any,
        toolCallStates: [makeBigToolCallState(i, 240)],
      });
    }
    for (const i of [7, 9]) {
      history[i] = {
        ...makeItem(i, 1),
        message: {
          id: `item-${i}`,
          role: "tool",
          content: "tool output",
          toolCallId: `tc-${i - 1}`,
        } as any,
      };
    }
    // 連鎖の終端は tool を伴わない assistant、その直後に送信された user が続く
    history[10] = {
      ...makeItem(10, 30),
      message: {
        id: "item-10",
        role: "assistant",
        content: uniqueWords(10, 30),
      } as any,
    };
    history[11] = {
      ...makeItem(11, 30),
      message: {
        id: "item-11",
        role: "user",
        content: uniqueWords(11, 30),
      } as any,
    };

    const cutoff = selectCompactionCutoffIndex({
      history,
      contextLength: 6000,
    });

    // 予算目処(9)の直前(8)は連鎖の親なので、後ろへ進んで tool 連鎖の切れ目(9)を取る。
    // role 制限は無いので tool 末尾がそのまま cutoff になり、連鎖(10 以降)は分断されない。
    expect(cutoff).toBe(9);
    expect(history[cutoff].message.role).toBe("tool");
    // 保護末尾は assistant 連鎖を分断しない(直後は tool を伴わない assistant)
    expect(history[cutoff + 1]?.message.role).toBe("assistant");
  });

  it("項目数が 2 未満なら -1 を返す", () => {
    expect(
      selectCompactionCutoffIndex({
        history: [makeItem(0, 10)],
        contextLength: 8000,
      }),
    ).toBe(-1);
  });
});

describe("AUTO_COMPACT_THRESHOLD", () => {
  it("手動 UI の表示閾値(0.6)より高い", () => {
    expect(AUTO_COMPACT_THRESHOLD).toBeGreaterThan(0.6);
    expect(AUTO_COMPACT_THRESHOLD).toBeLessThan(1);
  });
});

describe("availableTokensForCompaction", () => {
  it("安全バッファと出力予約を差し引いた利用可能トークンを返す", () => {
    // 128000 * 0.02 = 2560 > 1000 なので安全バッファは上限 1000
    expect(availableTokensForCompaction(128_000)).toBe(128_000 - 1000 - 1000);
  });

  it("小さな contextLength では安全バッファが比率側で決まる", () => {
    // 2000 * 0.02 = 40
    expect(availableTokensForCompaction(2000)).toBe(2000 - 40 - 1000);
  });
});

describe("selectManualCompactionCutoffIndex", () => {
  it("末尾 1 項目を残す最後の選択可能境界を返す", () => {
    const history = makeLongHistory(4, 10);
    expect(selectManualCompactionCutoffIndex(history)).toBe(2);
  });

  it("直後が tool result の境界は避け、さらに前へ戻る", () => {
    const history = makeLongHistory(4, 10);
    history[3] = {
      ...history[3],
      message: {
        id: "tool-3",
        role: "tool",
        content: "tool output",
        toolCallId: "tc-2",
      } as any,
    };
    const cutoff = selectManualCompactionCutoffIndex(history);
    expect(cutoff).toBe(1);
    expect(history[cutoff + 1]?.message.role).not.toBe("tool");
  });

  it("選択可能な境界がなければ -1 を返す", () => {
    expect(selectManualCompactionCutoffIndex([makeItem(0, 10)])).toBe(-1);
  });
});
