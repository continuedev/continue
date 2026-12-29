// Modified in the "Continue非公式日本語版" fork (© Schwarzemona) - see FORK_CHANGES.md
/**
 * Message conversion utilities for transitioning to unified ChatHistoryItem type.
 *
 * This module provides conversion functions between the OpenAI ChatCompletionMessageParam
 * format and the unified ChatHistoryItem format from the core package.
 */

import type { ChatCompletionMessageParam } from "openai/resources.mjs";
import type {
  AssistantChatMessage,
  ChatHistoryItem,
  ChatMessage,
  ContextItemWithId,
  MessageContent,
  ToolCall,
  ToolCallState,
} from "../index.js";
import { stripImages } from "./messageContent.js";

/**
 * Convert ChatCompletionMessageParam to ChatMessage
 */
export function convertToUnifiedMessage(
  message: ChatCompletionMessageParam,
): ChatMessage {
  switch (message.role) {
    case "system":
      return {
        role: "system",
        content: typeof message.content === "string" ? message.content : "",
      };

    case "user":
      return {
        role: "user",
        content: convertMessageContent(message.content),
      };

    case "assistant": {
      const assistantMessage: AssistantChatMessage = {
        role: "assistant",
        content: convertMessageContent(message.content || ""),
      };

      // Convert tool calls if present
      if ("tool_calls" in message && message.tool_calls) {
        assistantMessage.toolCalls = message.tool_calls.map((tc) => {
          const func =
            "function" in tc
              ? (tc as { function?: { name?: string; arguments?: string } })
                  .function
              : undefined;
          return {
            id: tc.id,
            type: "function" as const,
            function: {
              name: func?.name || "",
              arguments: func?.arguments || "",
            },
            ...((tc as any).extra_content && {
              extra_content: (tc as any).extra_content,
            }),
          };
        });
      }

      return assistantMessage;
    }

    case "tool":
      return {
        role: "tool",
        content: typeof message.content === "string" ? message.content : "",
        toolCallId: message.tool_call_id,
      };

    default:
      throw new Error(
        `サポートされていないメッセージロールです: ${message.role}`,
      );
  }
}

/**
 * Convert ChatMessage to ChatCompletionMessageParam
 *
 * thinking メッセージは対応しない(null を返す)。
 * reasoning は convertFromUnifiedHistory で後続の assistant メッセージへ
 * `reasoning_content` としてマージされる(core の openaiTypeConverters と同じ慣習)。
 */
export function convertFromUnifiedMessage(
  message: ChatMessage,
): ChatCompletionMessageParam | null {
  switch (message.role) {
    case "system":
      return {
        role: "system",
        content: message.content,
      };

    case "user":
      return {
        role: "user",
        content: convertFromMessageContent(message.content),
      };

    case "assistant": {
      const assistantMessage: ChatCompletionMessageParam = {
        role: "assistant",
        content: convertFromMessageContent(message.content),
      };

      // Convert tool calls if present
      if (message.toolCalls && message.toolCalls.length > 0) {
        (assistantMessage as any).tool_calls = message.toolCalls.map((tc) => ({
          id: tc.id,
          type: "function",
          function: {
            name: tc.function?.name || "",
            arguments: tc.function?.arguments || "",
          },
          ...((tc as any).extra_content && {
            extra_content: (tc as any).extra_content,
          }),
        }));
      }

      return assistantMessage;
    }

    case "tool":
      return {
        role: "tool",
        content: message.content,
        tool_call_id: message.toolCallId,
      };

    case "thinking":
      // OpenAI形式に直接対応するロールはない。thinkingメッセージは単独では送信せず、
      // 後続のassistantメッセージの `reasoning_content` としてマージする。
      return null;

    default:
      throw new Error(
        `サポートされていないメッセージロールです: ${(message as any).role}`,
      );
  }
}

/**
 * Convert OpenAI message content to unified MessageContent format
 */
function convertMessageContent(
  content: string | null | unknown[],
): MessageContent {
  if (content === null) {
    return "";
  }

  if (typeof content === "string") {
    return content;
  }

  if (Array.isArray(content)) {
    return content.map((raw) => {
      const part = raw as Record<string, unknown>;
      if (part.type === "text") {
        return {
          type: "text" as const,
          text: part.text as string,
        };
      } else if (part.type === "image_url") {
        return {
          type: "imageUrl" as const,
          imageUrl: { url: (part.image_url as { url: string }).url },
        };
      }
      throw new Error(
        `サポートされていないコンテンツパートタイプです: ${(part as any).type}`,
      );
    });
  }

  throw new Error(
    `サポートされていないコンテンツタイプです: ${typeof content}`,
  );
}

/**
 * Convert unified MessageContent to OpenAI format
 */
function convertFromMessageContent(content: MessageContent): string | any[] {
  if (typeof content === "string") {
    return content;
  }

  if (Array.isArray(content)) {
    return content.map((part) => {
      if (part.type === "text") {
        return {
          type: "text",
          text: part.text,
        };
      } else if (part.type === "imageUrl") {
        return {
          type: "image_url",
          image_url: { url: part.imageUrl.url },
        };
      }
      throw new Error(
        `サポートされていないコンテンツパートタイプです: ${(part as any).type}`,
      );
    });
  }

  throw new Error(
    `サポートされていないコンテンツタイプです: ${typeof content}`,
  );
}

/**
 * Create a ChatHistoryItem from a ChatMessage
 */
export function createHistoryItem(
  message: ChatMessage,
  contextItems: ContextItemWithId[] = [],
  toolCallStates?: ToolCallState[],
): ChatHistoryItem {
  return {
    message,
    contextItems,
    ...(toolCallStates && { toolCallStates }),
  };
}

/**
 * Handle tool result message by updating the corresponding tool call state
 */
function handleToolResult(
  unifiedMessage: ChatMessage & { role: "tool" },
  pendingToolCalls: Map<string, ToolCall>,
  historyItems: ChatHistoryItem[],
): void {
  const toolCall = pendingToolCalls.get(unifiedMessage.toolCallId);
  if (!toolCall) return;

  // Add tool result as context to the previous assistant message
  let lastAssistantIndex = -1;
  for (let i = historyItems.length - 1; i >= 0; i--) {
    if (historyItems[i].message.role === "assistant") {
      lastAssistantIndex = i;
      break;
    }
  }
  if (lastAssistantIndex < 0) return;
  if (!historyItems[lastAssistantIndex].toolCallStates) return;

  const toolState = historyItems[lastAssistantIndex].toolCallStates?.find(
    (ts: ToolCallState) => ts.toolCallId === unifiedMessage.toolCallId,
  );

  if (toolState) {
    toolState.output = [
      {
        content: unifiedMessage.content,
        name: `Tool Result: ${toolCall.function.name}`,
        description: "Tool execution result",
      },
    ];
  }
}

/**
 * Convert array of ChatCompletionMessageParam to ChatHistoryItem array
 */
export function convertToUnifiedHistory(
  messages: ChatCompletionMessageParam[],
): ChatHistoryItem[] {
  const historyItems: ChatHistoryItem[] = [];
  const pendingToolCalls = new Map<string, ToolCall>();

  for (const message of messages) {
    const unifiedMessage = convertToUnifiedMessage(message);

    if (unifiedMessage.role === "assistant" && unifiedMessage.toolCalls) {
      // Store tool calls for matching with results
      const toolCallStates: ToolCallState[] = unifiedMessage.toolCalls.map(
        (tc) => {
          const toolCall: ToolCall = {
            id: tc.id || "",
            type: "function",
            function: {
              name: tc.function?.name || "",
              arguments: tc.function?.arguments || "",
            },
            ...((tc as any).extra_content && {
              extra_content: (tc as any).extra_content,
            }),
          };
          pendingToolCalls.set(toolCall.id, toolCall);

          return {
            toolCallId: toolCall.id,
            toolCall,
            status: "done", // Historical calls are complete
            parsedArgs: tryParseJson(toolCall.function.arguments),
          };
        },
      );

      historyItems.push(createHistoryItem(unifiedMessage, [], toolCallStates));
    } else if (unifiedMessage.role === "tool") {
      // Tool result - handle separately to reduce nesting
      handleToolResult(unifiedMessage, pendingToolCalls, historyItems);
      // Don't add tool messages as separate history items
    } else {
      historyItems.push(createHistoryItem(unifiedMessage));
    }
  }

  return historyItems;
}

/**
 * Convert ChatHistoryItem array to ChatCompletionMessageParam array
 */
export function convertFromUnifiedHistory(
  historyItems: ChatHistoryItem[],
): ChatCompletionMessageParam[] {
  const messages: ChatCompletionMessageParam[] = [];
  let prevMessage: ChatMessage | null = null;

  for (const item of historyItems) {
    const baseMessage = convertFromUnifiedMessage(item.message);

    // thinking項目は単独送信せず、直後のassistantへreasoning_contentとして付与する
    if (baseMessage === null) {
      prevMessage = item.message;
      continue;
    }
    if (baseMessage.role === "assistant" && prevMessage?.role === "thinking") {
      const merged = baseMessage as {
        reasoning_content?: string;
        reasoning_signature?: string;
      };
      merged.reasoning_content = stripImages(prevMessage.content);
      // Anthropic等は signature 付きの thinking ブロック再送を要求するため一緒に送る
      if (prevMessage.signature) {
        merged.reasoning_signature = prevMessage.signature;
      }
    }

    // If this is a user message with context items, expand the content
    if (
      item.message.role === "user" &&
      item.contextItems &&
      item.contextItems.length > 0
    ) {
      const contextContent = item.contextItems
        .map(
          (contextItem: ContextItemWithId) =>
            `<context name="${contextItem.name}">\n${contextItem.content}\n</context>\n\n`,
        )
        .join("");

      baseMessage.content =
        typeof baseMessage.content === "string"
          ? contextContent + baseMessage.content
          : baseMessage.content; // Keep array format if it's already an array
    }

    messages.push(baseMessage);

    // Add tool result messages if there are completed tool calls, and fallback when tool output is missing
    if (item.toolCallStates) {
      for (const toolState of item.toolCallStates) {
        if (toolState.output && toolState.output.length > 0) {
          messages.push({
            role: "tool",
            content: toolState.output.map((o) => o.content).join("\n"),
            tool_call_id: toolState.toolCallId,
          });
        } else {
          messages.push({
            role: "tool",
            content: "Tool cancelled",
            tool_call_id: toolState.toolCallId,
          });
        }
      }
    }
    prevMessage = item.message;
  }

  return messages;
}

/**
 * Convert ChatHistoryItem array to ChatCompletionMessageParam array with injected system message
 * @param historyItems - The chat history items
 * @param systemMessage - The system message to inject at the beginning
 */
export function convertFromUnifiedHistoryWithSystemMessage(
  historyItems: ChatHistoryItem[],
  systemMessage: string,
): ChatCompletionMessageParam[] {
  const messages: ChatCompletionMessageParam[] = [];

  // Inject system message at the beginning
  messages.push({
    role: "system",
    content: systemMessage,
  });

  // Convert the rest of the history
  const convertedMessages = convertFromUnifiedHistory(historyItems);
  messages.push(...convertedMessages);

  return messages;
}

/**
 * Extract tool call information from a ChatHistoryItem
 */
export function extractToolCallInfo(historyItem: ChatHistoryItem): {
  hasToolCalls: boolean;
  toolCalls?: ToolCall[];
  toolStates?: ToolCallState[];
} {
  const hasToolCalls = !!(
    historyItem.toolCallStates && historyItem.toolCallStates.length > 0
  );

  return {
    hasToolCalls,
    toolCalls: historyItem.toolCallStates?.map((ts) => ts.toolCall),
    toolStates: historyItem.toolCallStates,
  };
}

/**
 * Helper to safely parse JSON
 */
function tryParseJson(str: string): unknown {
  try {
    return JSON.parse(str);
  } catch {
    return str;
  }
}
