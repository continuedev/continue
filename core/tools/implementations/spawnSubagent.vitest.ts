// File name: spawnSubagent.vitest.ts
// © 2026 Schwarzemona All rights reserved.
import { describe, expect, it } from "vitest";
import type { ChatMessage, ILLM, PromptLog, ToolExtras } from "../..";
import { BuiltInToolNames } from "../builtIn";
import { spawnSubagentImpl } from "./spawnSubagent";

const promptLog: PromptLog = {
  modelTitle: "worker",
  completion: "",
  prompt: "",
  modelProvider: "test",
};

interface RoundOptions {
  capturedToolNames: string[][];
  capturedMessages: ChatMessage[][];
}

/**
 * 往復ごとにスクリプト済みのチャンク列を返す偽装サブエージェントモデル。
 * options.tools と messages を記録し、サブエージェントへ渡されたものを検証できる。
 */
function makeFakeModel(rounds: ChatMessage[][], recorder: RoundOptions): ILLM {
  let callIndex = 0;
  return {
    title: "worker",
    model: "worker-model",
    baseChatSystemMessage: "あなたは専門作業者です",
    streamChat: (
      messages: ChatMessage[],
      _signal: AbortSignal,
      options?: { tools?: { function: { name: string } }[] },
    ): AsyncGenerator<ChatMessage, PromptLog> => {
      const index = callIndex++;
      recorder.capturedMessages.push([...messages]);
      recorder.capturedToolNames.push(
        (options?.tools ?? []).map((tool) => tool.function.name),
      );
      const chunks = rounds[index] ?? [];
      return (async function* () {
        for (const chunk of chunks) {
          yield chunk;
        }
        return promptLog;
      })();
    },
  } as unknown as ILLM;
}

function makeExtras(model: ILLM): ToolExtras {
  return {
    config: {
      modelsByRole: { subagent: [model] },
    },
  } as unknown as ToolExtras;
}

describe("spawnSubagentImpl", () => {
  it("runs a tool round-trip and returns the final answer", async () => {
    const recorder: RoundOptions = {
      capturedToolNames: [],
      capturedMessages: [],
    };
    const model = makeFakeModel(
      [
        // 往復1: ツール呼び出し(write_checklist)を delta 分割で返す
        [
          {
            role: "assistant",
            content: "",
            toolCalls: [
              {
                id: "tc1",
                type: "function",
                function: {
                  name: BuiltInToolNames.WriteChecklist,
                  arguments: '{"checklist":',
                },
              },
            ],
          },
          {
            role: "assistant",
            content: "",
            toolCalls: [{ function: { arguments: '"- [ ] タスク"}' } }],
          },
        ],
        // 往復2: 最終回答
        [{ role: "assistant", content: "タスクを整理しました" }],
      ],
      recorder,
    );

    const result = await spawnSubagentImpl(
      { prompt: "タスクを整理して", subagent_name: "worker" },
      makeExtras(model),
    );

    expect(result[0].content).toBe("タスクを整理しました");
    expect(result[0].description).toBe("worker (worker)");

    // 往復2の messages に ツール結果が還流していること
    const secondRound = recorder.capturedMessages[1];
    expect(secondRound[0]).toEqual({
      role: "system",
      content: "あなたは専門作業者です",
    });
    expect(secondRound[1]).toEqual({
      role: "user",
      content: "タスクを整理して",
    });
    const toolResult = secondRound.find((m) => m.role === "tool");
    expect(toolResult).toBeDefined();
    expect((toolResult as { content: string }).content).toBe("- [ ] タスク");
  });

  it("excludes client tools, ask_question, and spawn_subagent itself", async () => {
    const recorder: RoundOptions = {
      capturedToolNames: [],
      capturedMessages: [],
    };
    const model = makeFakeModel(
      [[{ role: "assistant", content: "おわり" }]],
      recorder,
    );

    await spawnSubagentImpl(
      { prompt: "やって", subagent_name: "worker" },
      makeExtras(model),
    );

    const toolNames = recorder.capturedToolNames[0];
    expect(toolNames).toContain(BuiltInToolNames.ReadFile);
    expect(toolNames).toContain(BuiltInToolNames.WriteChecklist);
    for (const excluded of [
      BuiltInToolNames.AskQuestion,
      BuiltInToolNames.SpawnSubagent,
      BuiltInToolNames.EditExistingFile,
      BuiltInToolNames.MultiEdit,
      BuiltInToolNames.SingleFindAndReplace,
    ]) {
      expect(toolNames).not.toContain(excluded);
    }
  });

  it("errors with the available subagent list for an unknown name", async () => {
    const model = makeFakeModel([], {
      capturedToolNames: [],
      capturedMessages: [],
    });
    await expect(
      spawnSubagentImpl(
        { prompt: "やって", subagent_name: "nope" },
        makeExtras(model),
      ),
    ).rejects.toThrow(/利用可能なサブエージェント: worker/);
  });

  it("reports a tool failure to the model instead of throwing", async () => {
    const recorder: RoundOptions = {
      capturedToolNames: [],
      capturedMessages: [],
    };
    const model = makeFakeModel(
      [
        [
          {
            role: "assistant",
            content: "",
            toolCalls: [
              {
                id: "tc1",
                type: "function",
                function: {
                  name: "not_a_tool",
                  arguments: "{}",
                },
              },
            ],
          },
        ],
        [{ role: "assistant", content: "ツールが失敗した" }],
      ],
      recorder,
    );

    const result = await spawnSubagentImpl(
      { prompt: "やって", subagent_name: "worker" },
      makeExtras(model),
    );

    expect(result[0].content).toBe("ツールが失敗した");
    const toolResult = recorder.capturedMessages[1].find(
      (m) => m.role === "tool",
    );
    expect((toolResult as { content: string }).content).toContain(
      "ツール呼び出しに失敗しました",
    );
  });
});
