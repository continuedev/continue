// File name: spawnSubagent.ts
// © 2026 Schwarzemona All rights reserved.
import type { ToolImpl } from ".";
import type { ChatMessage, ToolCall } from "../..";
import {
  renderChatMessage,
  renderContextItems,
} from "../../util/messageContent";
import { accumulateToolCallDeltas } from "../../util/toolCallDeltas";
import {
  BuiltInToolNames,
  CLIENT_TOOLS_IMPLS,
  INTERACTIVE_CLIENT_TOOLS,
} from "../builtIn";
import { callBuiltInTool } from "../callTool";
import type { SpawnSubagentArgs } from "../definitions/spawnSubagent";
import { getBaseToolDefinitions } from "../index";

/** ツール往復の上限(暴走防止) */
const MAX_TOOL_ROUNDS = 20;

/** サブエージェントから除外するツール名(クライアント実行系・対話系・再帰防止) */
const EXCLUDED_SUBAGENT_TOOLS: BuiltInToolNames[] = [
  ...CLIENT_TOOLS_IMPLS,
  ...INTERACTIVE_CLIENT_TOOLS,
  BuiltInToolNames.SpawnSubagent,
];

/**
 * 専門化されたサブエージェント(role: subagent のモデル)を起動し、
 * core 内で自己完結のエージェントループ(ツール往復)を実行して、
 * 完了時の最終回答を一括で返す。
 */
export const spawnSubagentImpl: ToolImpl = async (
  args: SpawnSubagentArgs,
  extras,
) => {
  const prompt = args?.prompt;
  const subagentName = args?.subagent_name;
  if (!prompt || !subagentName) {
    throw new Error(
      "`prompt` と `subagent_name` 引数はサブエージェント起動に必要です",
    );
  }

  const subagentModels = extras.config.modelsByRole?.subagent ?? [];
  const model = subagentModels.find(
    (candidate) =>
      candidate.title === subagentName || candidate.model === subagentName,
  );
  if (!model) {
    const available =
      subagentModels
        .map((candidate) => candidate.title ?? candidate.model)
        .join(", ") || "なし";
    throw new Error(
      `不明なサブエージェント "${subagentName}" です。利用可能なサブエージェント: ${available}`,
    );
  }

  const subagentTools = getBaseToolDefinitions().filter(
    // `function.name` はツール定義由来だが比較は enum 同士に絞る
    (tool) =>
      !EXCLUDED_SUBAGENT_TOOLS.includes(tool.function.name as BuiltInToolNames),
  );

  const messages: ChatMessage[] = [];
  if (model.baseChatSystemMessage) {
    messages.push({ role: "system", content: model.baseChatSystemMessage });
  }
  messages.push({ role: "user", content: prompt });

  const abortController = new AbortController();
  let finalContent = "";

  for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
    let content = "";
    const toolCalls: ToolCall[] = [];

    const generator = model.streamChat(messages, abortController.signal, {
      tools: subagentTools,
    });
    for (;;) {
      const next = await generator.next();
      if (next.done) {
        break;
      }
      const chunk = next.value;
      if (chunk.role === "assistant") {
        content += renderChatMessage(chunk);
        if (chunk.toolCalls?.length) {
          accumulateToolCallDeltas(chunk.toolCalls, toolCalls);
        }
      }
    }

    finalContent = content;

    if (toolCalls.length === 0) {
      break;
    }

    messages.push({ role: "assistant", content, toolCalls });
    for (const toolCall of toolCalls) {
      let toolContent: string;
      try {
        const parsedArgs: Record<string, unknown> = JSON.parse(
          toolCall.function.arguments || "{}",
        );
        const contextItems = await callBuiltInTool(
          toolCall.function.name,
          parsedArgs,
          extras,
        );
        toolContent = renderContextItems(contextItems);
      } catch (e) {
        toolContent = `ツール呼び出しに失敗しました: ${e instanceof Error ? e.message : String(e)}`;
      }
      messages.push({
        role: "tool",
        content: toolContent,
        toolCallId: toolCall.id,
      });
    }
  }

  return [
    {
      name: "サブエージェント結果",
      description: `${model.title ?? model.model} (${subagentName})`,
      content: finalContent || "(出力がありません)",
    },
  ];
};
