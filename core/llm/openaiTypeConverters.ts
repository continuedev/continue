import { FimCreateParamsStreaming } from "@continuedev/openai-adapters/dist/apis/base";
import {
  ChatCompletion,
  ChatCompletionAssistantMessageParam,
  ChatCompletionChunk,
  ChatCompletionCreateParams,
  ChatCompletionMessage,
  ChatCompletionMessageParam,
  CompletionCreateParams,
} from "openai/resources/index";
import type {
  EasyInputMessage,
  Response as OpenAIResponse,
  ResponseFunctionCallArgumentsDeltaEvent,
  ResponseFunctionToolCall,
  ResponseInput,
  ResponseInputItem,
  ResponseInputMessageContentList,
  ResponseOutputItem,
  ResponseOutputItemAddedEvent,
  ResponseOutputItemDoneEvent,
  ResponseOutputMessage,
  ResponseOutputText,
  ResponseReasoningItem,
  ResponseReasoningSummaryTextDeltaEvent,
  ResponseReasoningSummaryTextDoneEvent,
  ResponseReasoningTextDeltaEvent,
  ResponseReasoningTextDoneEvent,
  ResponseStreamEvent,
  ResponseTextDeltaEvent,
} from "openai/resources/responses/responses.mjs";

import {
  AssistantChatMessage,
  ChatMessage,
  CompletionOptions,
  MessageContent,
  MessagePart,
  TextMessagePart,
  ThinkingChatMessage,
  ToolCallDelta,
  Usage,
} from "..";
import { stripImages } from "../util/messageContent";
import { replayableArguments } from "./toolArguments.js";

function appendReasoningFieldsIfSupported(
  msg: ChatCompletionAssistantMessageParam & {
    reasoning?: string;
    reasoning_content?: string;
    reasoning_details?: any[];
  },
  options: CompletionOptions,
  prevMessage?: ChatMessage,
  providerFlags?: {
    includeReasoningField?: boolean;
    includeReasoningDetailsField?: boolean;
    includeReasoningContentField?: boolean;
  },
) {
  const includeReasoning = !!providerFlags?.includeReasoningField;
  const includeReasoningDetails = !!providerFlags?.includeReasoningDetailsField;
  const includeReasoningContent = !!providerFlags?.includeReasoningContentField;
  if (!includeReasoning && !includeReasoningDetails && !includeReasoningContent)
    return;

  const hasThinkingContent = prevMessage && prevMessage.role === "thinking";

  // DeepSeek Reasoner requires reasoning_content on every assistant message,
  // even when no thinking message precedes it (e.g. resumed sessions).
  // Default to empty string to avoid 400 "Missing reasoning_content field".
  if (includeReasoningContent) {
    msg.reasoning_content = hasThinkingContent
      ? stripImages(prevMessage.content)
      : "";
  }

  if (!hasThinkingContent) return;

  const reasoningDetailsValue =
    prevMessage.reasoning_details ||
    (prevMessage.signature
      ? [{ signature: prevMessage.signature }]
      : undefined);

  // Claude-specific safeguard: prevent errors when switching to Claude after another model.
  // Claude requires a signed reasoning_details block; if missing, we must omit both fields.
  // This check is done before adding any fields to avoid deletes.
  if (
    includeReasoningDetails &&
    options.model.includes("claude") &&
    !(
      Array.isArray(reasoningDetailsValue) &&
      reasoningDetailsValue.some((d) => d && d.signature)
    )
  ) {
    console.warn(
      "Omitting reasoning fields for Claude: no signature present in reasoning_details",
    );
    return;
  }

  if (includeReasoningDetails && reasoningDetailsValue) {
    msg.reasoning_details = reasoningDetailsValue || [];
  }
  if (includeReasoning) {
    msg.reasoning = stripImages(prevMessage.content);
  }
}

/**
 * An assistant's array content as text parts, or `" "` when there are none:
 * an image-only assistant turn would otherwise go out as `content: []`.
 */
function assistantTextParts(
  content: MessagePart[],
): TextMessagePart[] | string {
  const parts = content
    .filter((part) => part.type === "text")
    .map((part) => part as TextMessagePart);
  return parts.length > 0 ? parts : " ";
}

export function toChatMessage(
  message: ChatMessage,
  options: CompletionOptions,
  prevMessage?: ChatMessage,
  providerFlags?: {
    includeReasoningField?: boolean;
    includeReasoningDetailsField?: boolean;
    includeReasoningContentField?: boolean;
  },
): ChatCompletionMessageParam | null {
  if (message.role === "tool") {
    return {
      role: "tool",
      content: message.content,
      tool_call_id: message.toolCallId,
    };
  }
  if (message.role === "system") {
    return {
      role: "system",
      content: message.content,
    };
  }
  if (message.role === "thinking") {
    // Return null - thinking messages are merged into following assistant messages
    return null;
  }

  if (message.role === "assistant") {
    // Base assistant message
    const msg: ChatCompletionAssistantMessageParam & {
      reasoning?: string;
      reasoning_content?: string;
      reasoning_details?: {
        [key: string]: any;
        signature?: string | undefined;
      }[];
    } = {
      role: "assistant",
      content:
        typeof message.content === "string"
          ? message.content || " " // LM Studio (and other providers) don't accept empty content
          : assistantTextParts(message.content),
    };

    // Add tool calls if present. A call with no id or name can't be answered
    // and would go out with the field missing; normalizeTurns gives every
    // call it keeps both, so this drops only what it never saw.
    const toolCalls = (message.toolCalls ?? []).filter(
      (toolCall) => toolCall.id && toolCall.function?.name,
    );
    if (toolCalls.length > 0) {
      msg.tool_calls = toolCalls.map((toolCall) => ({
        id: toolCall.id!,
        type: toolCall.type!,
        function: {
          name: toolCall.function!.name!,
          arguments: replayableArguments(toolCall.function?.arguments, {
            name: toolCall.function?.name,
            id: toolCall.id,
          }),
        },
      }));
    }

    // Preserving reasoning blocks
    appendReasoningFieldsIfSupported(
      msg as any,
      options,
      prevMessage,
      providerFlags,
    );

    return msg as ChatCompletionMessageParam;
  } else {
    if (typeof message.content === "string") {
      return {
        role: "user",
        content: message.content || " ", // LM Studio (and other providers) don't accept empty content
      };
    }

    // If no multi-media is in the message, just send as text
    // for compatibility with OpenAI-"compatible" servers
    // that don't support multi-media format
    return {
      role: "user",
      content: message.content.some((item) => item.type !== "text")
        ? message.content.map((part) => {
            if (part.type === "imageUrl") {
              return {
                type: "image_url" as const,
                image_url: {
                  url: part.imageUrl.url,
                  detail: "auto" as const,
                },
              };
            }
            return part;
          })
        : message.content
            .map((item) => (item as TextMessagePart).text)
            .join("") || " ",
    };
  }
}

export function toChatBody(
  messages: ChatMessage[],
  options: CompletionOptions,
  providerFlags?: {
    includeReasoningField?: boolean;
    includeReasoningDetailsField?: boolean;
    includeReasoningContentField?: boolean;
  },
): ChatCompletionCreateParams {
  const params: ChatCompletionCreateParams = {
    messages: messages
      .map((m, index) =>
        toChatMessage(m, options, messages[index - 1], providerFlags),
      )
      .filter((m) => m !== null) as ChatCompletionMessageParam[],
    model: options.model,
    max_tokens: options.maxTokens,
    temperature: options.temperature,
    top_p: options.topP,
    frequency_penalty: options.frequencyPenalty,
    presence_penalty: options.presencePenalty,
    stream: options.stream ?? true,
    stop: options.stop,
    prediction: options.prediction,
    tool_choice: options.toolChoice,
  };

  // Not in OpenAI's own API, but every local server (llama.cpp, Strata,
  // vLLM, Ollama's OpenAI endpoint) takes them, and Qwen's recommended
  // sampling sets both. Sent only when the config sets them.
  if (options.topK !== undefined) (params as any).top_k = options.topK;
  if (options.minP !== undefined) (params as any).min_p = options.minP;

  if (options.tools?.length) {
    params.tools = options.tools
      .filter((tool) => !tool.type || tool.type === "function")
      .map((tool) => ({
        type: tool.type,
        function: {
          name: tool.function.name,
          description: tool.function.description,
          parameters: tool.function.parameters,
          strict: tool.function.strict,
        },
      }));
  }

  return params;
}

export function toCompleteBody(
  prompt: string,
  options: CompletionOptions,
): CompletionCreateParams {
  return {
    prompt,
    model: options.model,
    max_tokens: options.maxTokens,
    temperature: options.temperature,
    top_p: options.topP,
    frequency_penalty: options.frequencyPenalty,
    presence_penalty: options.presencePenalty,
    stream: options.stream ?? true,
    stop: options.stop,
  };
}

export function toFimBody(
  prefix: string,
  suffix: string,
  options: CompletionOptions,
): FimCreateParamsStreaming {
  return {
    model: options.model,
    prompt: prefix,
    suffix,
    max_tokens: options.maxTokens,
    temperature: options.temperature,
    top_p: options.topP,
    frequency_penalty: options.frequencyPenalty,
    presence_penalty: options.presencePenalty,
    stop: options.stop,
    stream: true,
  } as any;
}

export function fromChatResponse(response: ChatCompletion): ChatMessage[] {
  const messages: ChatMessage[] = [];
  const message = response.choices[0].message as ChatCompletionMessage & {
    reasoning?: string;
    reasoning_content?: string;
    reasoning_details?: {
      signature?: string;
      [key: string]: any;
    }[];
  };

  // Check for reasoning content first (similar to fromChatCompletionChunk)
  if (message.reasoning_content || message.reasoning) {
    const thinkingMessage: ChatMessage = {
      role: "thinking",
      content: (message as any).reasoning_content || (message as any).reasoning,
    };

    // Preserve reasoning_details if present
    if (message.reasoning_details) {
      thinkingMessage.reasoning_details = message.reasoning_details;
      // Extract signature from reasoning_details if available
      if (message.reasoning_details[0]?.signature) {
        thinkingMessage.signature = message.reasoning_details[0].signature;
      }
    }

    messages.push(thinkingMessage);
  }

  // Then add the assistant message
  const toolCall = message.tool_calls?.[0];
  if (toolCall) {
    messages.push({
      role: "assistant",
      content: "",
      toolCalls: message.tool_calls
        ?.filter((tc) => !tc.type || tc.type === "function")
        .map((tc) => ({
          id: tc.id,
          type: "function" as const,
          function: {
            name: (tc as any).function?.name,
            arguments: (tc as any).function?.arguments,
          },
        })),
    });
  } else {
    messages.push({
      role: "assistant",
      content: message.content ?? "",
    });
  }

  const usage = usageFromCompletionUsage((response as any).usage);
  const last = messages.at(-1);
  if (usage && last?.role === "assistant") last.usage = usage;

  return messages;
}

/**
 * The token counts of an OpenAI-format response, as core's Usage. Each
 * adapter keeps its provider's meaning of prompt_tokens (OpenAI's includes
 * the cached part, the Anthropic adapter's does not); cacheStats and the cost
 * code read it per provider.
 */
export function usageFromCompletionUsage(raw: unknown): Usage | undefined {
  const u = raw as
    | {
        prompt_tokens?: number;
        completion_tokens?: number;
        prompt_tokens_details?: {
          cached_tokens?: number;
          cache_read_tokens?: number;
          cache_write_tokens?: number;
        } | null;
      }
    | null
    | undefined;
  if (!u || typeof u.prompt_tokens !== "number") return undefined;
  const d = u.prompt_tokens_details ?? undefined;
  // The Anthropic adapter sends cached_tokens: 0 next to its cache_read_tokens.
  const cached = d?.cached_tokens || d?.cache_read_tokens;
  const written = d?.cache_write_tokens;
  // openai-adapters' Bedrock adapter says which model ID it sent
  const sentModelId = (raw as { x_continue_sent_model_id?: unknown })
    .x_continue_sent_model_id;
  return {
    promptTokens: u.prompt_tokens,
    completionTokens: u.completion_tokens ?? 0,
    ...(typeof sentModelId === "string" ? { response: { sentModelId } } : {}),
    ...(cached || written
      ? {
          promptTokensDetails: {
            ...(cached ? { cachedTokens: cached } : {}),
            ...(written ? { cacheWriteTokens: written } : {}),
          },
        }
      : {}),
  };
}

/**
 * Every message in one OpenAI-format stream chunk. A chunk can carry
 * reasoning, text and tool calls together (some llama.cpp, vLLM and proxy
 * streams do, especially at the reasoning-to-answer boundary). Reasoning is
 * its own message, first; text and tool calls share one assistant message.
 */
/**
 * The field the adapters' recovery stage sets on the empty chunk that says a
 * reply is held (RECOVERY_HOLD_FIELD in packages/openai-adapters, which core
 * does not import for this; a test pins the two equal).
 */
export const RECOVERY_HOLD_FIELD = "x_continue_recovery_hold";

export function messagesFromChatCompletionChunk(
  chunk: ChatCompletionChunk,
): ChatMessage[] {
  const hold = (chunk as unknown as Record<string, unknown>)?.[
    RECOVERY_HOLD_FIELD
  ];
  if (hold === "start" || hold === "end") {
    return [{ role: "assistant", content: "", recoveryHold: hold }];
  }
  const messages = chatMessagesFromChunk(chunk);
  // The last chunk of a stream (stream_options.include_usage) carries the
  // token counts, usually with no choices. Without this they were dropped.
  const usage = usageFromCompletionUsage((chunk as any)?.usage);
  if (!usage) return messages;
  const assistant = [...messages].reverse().find((m) => m.role === "assistant");
  if (assistant) {
    assistant.usage = usage;
    return messages;
  }
  if (messages.length > 0) return messages; // thinking; usage comes again at the end
  return [{ role: "assistant", content: "", usage }];
}

export function fromChatCompletionChunk(
  chunk: ChatCompletionChunk,
): ChatMessage | ChatMessage[] | undefined {
  const messages = messagesFromChatCompletionChunk(chunk);
  if (messages.length === 0) return undefined;
  return messages.length === 1 ? messages[0] : messages;
}

function chatMessagesFromChunk(chunk: ChatCompletionChunk): ChatMessage[] {
  const delta = chunk.choices?.[0]?.delta as
    | (ChatCompletionChunk.Choice.Delta & {
        reasoning?: string;
        reasoning_content?: string;
        reasoning_details?: {
          signature?: string;
        }[];
      })
    | undefined;
  if (!delta) return [];

  const messages: ChatMessage[] = [];

  if (
    delta.reasoning_content ||
    delta.reasoning ||
    delta.reasoning_details?.length
  ) {
    const thinking: ThinkingChatMessage = {
      role: "thinking",
      content: delta.reasoning_content || delta.reasoning || "",
    };
    if (delta.reasoning_details?.[0]?.signature) {
      thinking.signature = delta.reasoning_details[0].signature;
    }
    if (delta.reasoning_details) {
      thinking.reasoning_details = delta.reasoning_details as any[];
    }
    messages.push(thinking);
  }

  const toolCalls = delta.tool_calls
    ?.filter((tool_call) => !tool_call.type || tool_call.type === "function")
    .map((tool_call) => ({
      ...(tool_call.id ? { id: tool_call.id } : {}),
      // Kept so argument fragments of interleaved parallel calls, which
      // carry no id after the first chunk, can be merged by index.
      ...(typeof tool_call.index === "number"
        ? { index: tool_call.index }
        : {}),
      type: "function" as const,
      function: {
        name: (tool_call as any).function?.name,
        arguments: (tool_call as any).function?.arguments,
      },
    }));

  if (delta.content || (toolCalls && toolCalls.length > 0)) {
    messages.push({
      role: "assistant",
      content: delta.content || "",
      ...(toolCalls && toolCalls.length > 0 ? { toolCalls } : {}),
    });
  }

  return messages;
}

function handleTextDeltaEvent(
  e: ResponseTextDeltaEvent,
): ChatMessage | undefined {
  return e.delta ? { role: "assistant", content: e.delta } : undefined;
}

/**
 * `response.function_call_arguments.delta` carries `item_id`, `output_index`
 * and `delta`; it has no `item`, so no name and no call_id. The call it
 * belongs to is the one `response.output_item.added` announced at the same
 * `output_index`, so the delta goes out with that index and nothing else, and
 * a consumer merges it by index. Parallel calls have different indexes.
 */
function handleFunctionCallArgsDelta(
  e: ResponseFunctionCallArgumentsDeltaEvent,
): ChatMessage | undefined {
  if (typeof e.delta !== "string" || e.delta.length === 0) return undefined;
  const toolCalls: ToolCallDelta[] = [
    {
      type: "function",
      ...(typeof e.output_index === "number" ? { index: e.output_index } : {}),
      function: { arguments: e.delta },
    },
  ];
  return { role: "assistant", content: "", toolCalls };
}

function handleOutputItemAdded(
  e: ResponseOutputItemAddedEvent,
): ChatMessage | undefined {
  const { item } = e;
  if (item.type === "reasoning") {
    const details: Array<{ [k: string]: unknown }> = [];
    if (item.id) details.push({ type: "reasoning_id", id: item.id });
    if (item.encrypted_content) {
      details.push({
        type: "encrypted_content",
        encrypted_content: item.encrypted_content,
      });
    }
    if (Array.isArray(item.summary)) {
      for (const part of item.summary) {
        if (part?.type === "summary_text" && typeof part.text === "string") {
          details.push({ type: "summary_text", text: part.text });
        }
      }
    }
    return {
      role: "thinking",
      content: "",
      reasoning_details: details,
      metadata: {
        reasoningId: item.id,
        encrypted_content: item.encrypted_content ?? undefined,
      },
    } satisfies ThinkingChatMessage;
  }
  if (item.type === "message") {
    return {
      role: "assistant",
      content: "",
      metadata: { responsesOutputItemId: item.id },
    };
  }
  if (item.type === "function_call") {
    const toolCalls: ToolCallDelta[] = item.name
      ? [
          {
            id: item.call_id || item.id,
            type: "function",
            // The argument deltas that follow carry this index, not the id
            ...(typeof e.output_index === "number"
              ? { index: e.output_index }
              : {}),
            function: { name: item.name, arguments: item.arguments || "" },
          },
        ]
      : [];
    return {
      role: "assistant",
      content: "",
      toolCalls,
      metadata: { responsesOutputItemId: item.id },
    } satisfies AssistantChatMessage;
  }
  return undefined;
}

// encrypted_content is only available at output_item.done, not at .added
function handleOutputItemDone(
  e: ResponseOutputItemDoneEvent,
): ChatMessage | undefined {
  const { item } = e;
  if (item.type === "reasoning" && item.encrypted_content) {
    return {
      role: "thinking",
      content: "",
      reasoning_details: [
        ...(item.id ? [{ type: "reasoning_id", id: item.id }] : []),
        {
          type: "encrypted_content",
          encrypted_content: item.encrypted_content,
        },
      ],
      metadata: {
        reasoningId: item.id,
        encrypted_content: item.encrypted_content,
      },
    } satisfies ThinkingChatMessage;
  }
  return undefined;
}

function handleReasoningSummaryDelta(
  e: ResponseReasoningSummaryTextDeltaEvent,
): ChatMessage | undefined {
  const details: Array<{ [k: string]: unknown }> = [
    { type: "summary_text", text: e.delta },
  ];
  if ((e as any).item_id)
    details.push({ type: "reasoning_id", id: (e as any).item_id });
  const thinking: ThinkingChatMessage = {
    role: "thinking",
    content: e.delta,
    reasoning_details: details,
  };
  return thinking;
}

function handleReasoningSummaryDone(
  e: ResponseReasoningSummaryTextDoneEvent,
): ChatMessage | undefined {
  const details: Array<{ [k: string]: unknown }> = [];
  if (e.text) details.push({ type: "summary_text", text: e.text });
  if ((e as any).item_id)
    details.push({ type: "reasoning_id", id: (e as any).item_id });
  // The deltas already carried this text, so it is not content again (the
  // chat appends content and showed the summary twice). The details are kept
  // as they were: they are what is sent back.
  const thinking: ThinkingChatMessage = {
    role: "thinking",
    content: "",
    reasoning_details: details,
  };
  return thinking;
}

function handleReasoningTextDelta(
  e: ResponseReasoningTextDeltaEvent,
): ChatMessage | undefined {
  const details: Array<{ [k: string]: unknown }> = [
    { type: "reasoning_text", text: e.delta },
  ];
  if ((e as any).item_id)
    details.push({ type: "reasoning_id", id: (e as any).item_id });
  const thinking: ThinkingChatMessage = {
    role: "thinking",
    content: e.delta,
    reasoning_details: details,
  };
  return thinking;
}

function handleReasoningTextDone(
  e: ResponseReasoningTextDoneEvent,
): ChatMessage | undefined {
  const details: Array<{ [k: string]: unknown }> = [];
  if (e.text) details.push({ type: "reasoning_text", text: e.text });
  if ((e as any).item_id)
    details.push({ type: "reasoning_id", id: (e as any).item_id });
  // As for the summary: the deltas already carried the text
  const thinking: ThinkingChatMessage = {
    role: "thinking",
    content: "",
    reasoning_details: details,
  };
  return thinking;
}

function handleResponsesStreamEvent(
  e: ResponseStreamEvent,
): ChatMessage | undefined {
  const t = (e as any).type as string;
  if (t === "response.output_text.delta") {
    return handleTextDeltaEvent(e as ResponseTextDeltaEvent);
  }
  if (t === "response.output_text.done") {
    return undefined; // avoid duplicate final text
  }
  if (t === "response.function_call_arguments.delta") {
    return handleFunctionCallArgsDelta(
      e as ResponseFunctionCallArgumentsDeltaEvent,
    );
  }
  if (t === "response.function_call_arguments.done") {
    return undefined;
  }
  if (t === "response.output_item.added") {
    return handleOutputItemAdded(e as ResponseOutputItemAddedEvent);
  }
  if (t === "response.output_item.done") {
    return handleOutputItemDone(e as ResponseOutputItemDoneEvent);
  }
  if (t === "response.reasoning_summary_text.delta") {
    return handleReasoningSummaryDelta(
      e as ResponseReasoningSummaryTextDeltaEvent,
    );
  }
  if (t === "response.reasoning_summary_text.done") {
    return handleReasoningSummaryDone(
      e as ResponseReasoningSummaryTextDoneEvent,
    );
  }
  if (t === "response.reasoning_text.delta") {
    return handleReasoningTextDelta(e as ResponseReasoningTextDeltaEvent);
  }
  if (t === "response.reasoning_text.done") {
    return handleReasoningTextDone(e as ResponseReasoningTextDoneEvent);
  }
  return undefined;
}

function handleResponsesFinal(
  resp: OpenAIResponse,
): ChatMessage | ChatMessage[] | undefined {
  // Prefer structured output items when present
  if (Array.isArray(resp.output) && resp.output.length > 0) {
    const result: ChatMessage[] = [];
    for (const raw of resp.output as any[]) {
      const item = raw as any;
      if (!item || typeof item !== "object") continue;
      if (item.type === "reasoning") {
        const details: Array<{ [k: string]: unknown }> = [];
        if (typeof item.id === "string") {
          details.push({ type: "reasoning_id", id: item.id });
        }
        if (Array.isArray(item.summary)) {
          for (const s of item.summary) {
            if (s?.type === "summary_text" && typeof s.text === "string") {
              details.push({ type: "summary_text", text: s.text });
            }
          }
        }
        if (Array.isArray(item.content)) {
          for (const c of item.content) {
            if (c?.type === "reasoning_text" && typeof c.text === "string") {
              details.push({ type: "reasoning_text", text: c.text });
            }
          }
        }
        if (
          typeof item.encrypted_content === "string" &&
          item.encrypted_content
        ) {
          details.push({
            type: "encrypted_content",
            encrypted_content: item.encrypted_content,
          });
        }
        const thinking: ThinkingChatMessage = {
          role: "thinking",
          content: "",
          reasoning_details: details,
          metadata: {
            reasoningId: item.id as string,
            encrypted_content: item.encrypted_content as string | undefined,
          },
        };
        result.push(thinking);
        continue;
      }
      if (item.type === "message") {
        let text = "";
        if (Array.isArray(item.content)) {
          text = (item.content as any[])
            .map((c) => (typeof c?.text === "string" ? c.text : ""))
            .join("");
        } else if (typeof item.content === "string") {
          text = item.content;
        }
        const assistant: AssistantChatMessage = {
          role: "assistant",
          content: text || "",
          metadata:
            typeof item.id === "string"
              ? { responsesOutputItemId: item.id }
              : undefined,
        };
        result.push(assistant);
        continue;
      }
      if (item.type === "function_call") {
        const name = item.name as string | undefined;
        const args =
          typeof item.arguments === "string"
            ? item.arguments
            : JSON.stringify(item.arguments ?? "");
        const call_id =
          (item.call_id as string | undefined) ||
          (item.id as string | undefined) ||
          "";
        const toolCalls: ToolCallDelta[] = name
          ? [
              {
                id: call_id,
                type: "function",
                function: { name, arguments: args || "" },
              },
            ]
          : [];
        const assistant: AssistantChatMessage = {
          role: "assistant",
          content: "",
          toolCalls,
          metadata:
            typeof item.id === "string"
              ? { responsesOutputItemId: item.id }
              : undefined,
        };
        result.push(assistant);
        continue;
      }
    }
    if (result.length > 0) return result;
  }

  // Fallback to output_text when no structured output is present
  if (typeof resp.output_text === "string" && resp.output_text.length > 0) {
    return { role: "assistant", content: resp.output_text };
  }

  return undefined;
}

export function fromResponsesChunk(
  event: ResponseStreamEvent | OpenAIResponse,
): ChatMessage | ChatMessage[] | undefined {
  if (typeof (event as any).type === "string") {
    return handleResponsesStreamEvent(event as ResponseStreamEvent);
  }
  return handleResponsesFinal(event as OpenAIResponse);
}

export function mergeReasoningDetails(
  existing: any[] | undefined,
  delta: any[] | undefined,
): any[] | undefined {
  if (!delta) return existing;
  if (!existing) return delta;

  const result = [...existing];

  for (const deltaItem of delta) {
    // Skip items without a type
    if (!deltaItem.type) {
      continue;
    }

    // Find existing item with the same type
    const existingIndex = result.findIndex(
      (item) => item.type === deltaItem.type,
    );

    if (existingIndex === -1) {
      // No existing item with this type, add new item
      result.push({ ...deltaItem });
    } else {
      // Merge with existing item of the same type
      const existingItem = result[existingIndex];

      for (const [key, value] of Object.entries(deltaItem)) {
        if (value === null || value === undefined) continue;

        if (key === "text" || key === "signature" || key === "summary") {
          // Concatenate text and signature fields
          existingItem[key] = (existingItem[key] || "") + value;
        } else if (key !== "type") {
          // Don't overwrite type
          // Overwrite other fields
          existingItem[key] = value;
        }
      }
    }
  }

  return result;
}

function getTextFromMessageContent(content: MessageContent): string {
  if (typeof content === "string") return content;
  return content
    .filter((p): p is TextMessagePart => p.type === "text")
    .map((p) => p.text)
    .join("");
}

function toResponseInputContentList(
  parts: MessagePart[],
): ResponseInputMessageContentList {
  const list: ResponseInputMessageContentList = [];
  for (const part of parts) {
    if (part.type === "text") {
      list.push({ type: "input_text", text: part.text });
    } else if (part.type === "imageUrl") {
      list.push({
        type: "input_image",
        image_url: part.imageUrl.url,
        detail: "auto",
      });
    }
  }
  return list;
}

/** Emits function_call items for each tool call. Omits `id` when no fc_ ID is available. */
function emitFunctionCallsFromToolCalls(
  toolCalls: ToolCallDelta[],
  fcIds: string[],
  input: ResponseInput,
): void {
  for (let i = 0; i < toolCalls.length; i++) {
    const tc = toolCalls[i];
    const fcId = fcIds[i];

    const name = tc?.function?.name as string | undefined;
    const args = tc?.function?.arguments as string | undefined;
    const call_id = tc?.id as string | undefined;

    if (name && call_id) {
      const functionCallItem: ResponseFunctionToolCall = {
        type: "function_call",
        name,
        arguments: replayableArguments(args, { name, id: call_id }),
        call_id,
        id: fcId,
      };
      input.push(functionCallItem);
    }
  }
}

/**
 * Converts a thinking message's reasoning_details into a ResponseReasoningItem.
 * Extracted to reduce cyclomatic complexity in toResponsesInput.
 */
function convertThinkingMessageToReasoningItem(
  msg: ThinkingChatMessage,
): ResponseReasoningItem | undefined {
  const details = msg.reasoning_details ?? [];
  if (!details.length) return undefined;

  let id: string | undefined;
  let summaryText = "";
  let encrypted: string | undefined;
  let reasoningText = "";

  for (const raw of details as Array<Record<string, unknown>>) {
    const d = raw as {
      type?: string;
      id?: string;
      text?: string;
      encrypted_content?: string;
    };
    if (d.type === "reasoning_id" && d.id) id = d.id;
    else if (d.type === "encrypted_content" && d.encrypted_content)
      encrypted = d.encrypted_content;
    else if (d.type === "summary_text" && typeof d.text === "string")
      summaryText += d.text;
    else if (d.type === "reasoning_text" && typeof d.text === "string")
      reasoningText += d.text;
  }

  // Fallback to metadata if reasoning_details was incomplete
  if (!id && typeof msg.metadata?.reasoningId === "string") {
    id = msg.metadata.reasoningId;
  }
  if (
    !encrypted &&
    typeof msg.metadata?.encrypted_content === "string" &&
    (msg.metadata.encrypted_content as string).length > 0
  ) {
    encrypted = msg.metadata.encrypted_content as string;
  }

  if (!id) return undefined;

  const reasoningItem: ResponseReasoningItem = {
    id,
    type: "reasoning",
    summary: [],
  } as ResponseReasoningItem;

  if (summaryText) {
    reasoningItem.summary = [{ type: "summary_text", text: summaryText }];
  }
  if (reasoningText) {
    reasoningItem.content = [{ type: "reasoning_text", text: reasoningText }];
  }
  if (encrypted) {
    reasoningItem.encrypted_content = encrypted;
  }

  return reasoningItem;
}

export function isItemType<T extends ResponseInputItem & { type: string }>(
  item: ResponseInputItem,
  type: T["type"],
): item is T {
  return "type" in item && item.type === type;
}

function isValidSuccessor(item: ResponseInputItem | undefined): boolean {
  if (!item) return false;
  if (isItemType<ResponseFunctionToolCall>(item, "function_call")) return true;
  if ("type" in item && item.type === "message") return true;
  if ("role" in item && item.role === "assistant") return true;
  return false;
}

/**
 * Fixes sequencing/ID issues that cause OpenAI Responses API 400 errors:
 * - Removes reasoning without encrypted_content; strips id from subsequent items
 * - Removes reasoning not followed by function_call or message
 * - Removes orphaned function_call_output with no matching function_call
 */
function sanitizeResponsesInput(input: ResponseInput): ResponseInput {
  const skipIndices = new Set<number>();
  const stripIdIndices = new Set<number>();

  for (let i = 0; i < input.length; i++) {
    if (!isItemType<ResponseReasoningItem>(input[i], "reasoning")) continue;
    const reasoning = input[i] as ResponseReasoningItem;

    if (!reasoning.encrypted_content) {
      // Can't pass reasoning without encrypted_content; strip id from
      // subsequent items so the API doesn't expect the missing reasoning
      skipIndices.add(i);
      for (let j = i + 1; j < input.length; j++) {
        if (
          isItemType<ResponseFunctionToolCall>(input[j], "function_call") ||
          ("type" in input[j] && input[j].type === "message")
        ) {
          stripIdIndices.add(j);
        } else {
          break;
        }
      }
      continue;
    }

    if (!isValidSuccessor(input[i + 1])) {
      skipIndices.add(i);
    }
  }

  const result: ResponseInput = [];
  for (let i = 0; i < input.length; i++) {
    if (skipIndices.has(i)) continue;
    if (stripIdIndices.has(i)) {
      const { id: _id, ...rest } = input[i] as ResponseFunctionToolCall;
      result.push(rest as ResponseInputItem);
    } else {
      result.push(input[i]);
    }
  }

  // Remove orphaned function_call_outputs
  const validCallIds = new Set<string>();
  for (const item of result) {
    if (isItemType<ResponseFunctionToolCall>(item, "function_call")) {
      validCallIds.add(item.call_id);
    }
  }
  return result.filter((item) => {
    if (
      !isItemType<ResponseInputItem.FunctionCallOutput>(
        item,
        "function_call_output",
      )
    )
      return true;
    // openai 7 types call_id as optional; an output without one has no call.
    return !!item.call_id && validCallIds.has(item.call_id);
  });
}

export function toResponsesInput(messages: ChatMessage[]): ResponseInput {
  const input: ResponseInput = [];

  const pushMessage = (
    role: "user" | "assistant" | "system" | "developer",
    content: string | ResponseInputMessageContentList,
  ) => {
    const normalizedRole: "user" | "assistant" | "system" | "developer" =
      role === "system" ? "developer" : role;
    const easyMsg: EasyInputMessage = {
      role: normalizedRole,
      content,
      type: "message",
    };
    input.push(easyMsg as ResponseInputItem);
  };

  for (let i = 0; i < messages.length; i++) {
    const msg = messages[i];
    switch (msg.role) {
      case "system": {
        const content = getTextFromMessageContent(msg.content);
        pushMessage("developer", content || "");
        break;
      }
      case "user": {
        if (typeof msg.content === "string") {
          pushMessage("user", msg.content);
        } else if (Array.isArray(msg.content)) {
          const parts = toResponseInputContentList(
            msg.content as MessagePart[],
          );
          pushMessage("user", parts.length ? parts : "");
        }
        break;
      }
      case "assistant": {
        const text = getTextFromMessageContent(msg.content);
        const toolCalls = msg.toolCalls as ToolCallDelta[] | undefined;

        // Separate fc_ IDs (for function_calls) from msg_ IDs (for messages)
        const allRespIds =
          (msg.metadata?.responsesOutputItemIds as string[] | undefined) || [];
        const respId = msg.metadata?.responsesOutputItemId as
          string | undefined;
        const fcIds = allRespIds.filter((id) => id.startsWith("fc_"));
        if (fcIds.length === 0 && respId?.startsWith("fc_")) {
          fcIds.push(respId);
        }
        const msgId =
          allRespIds.find((id) => id.startsWith("msg_")) ||
          (respId?.startsWith("msg_") ? respId : undefined);

        if (Array.isArray(toolCalls) && toolCalls.length > 0) {
          emitFunctionCallsFromToolCalls(toolCalls, fcIds, input);

          if (text && text.trim()) {
            if (msgId) {
              const outputMessageItem: ResponseOutputMessage = {
                id: msgId,
                role: "assistant",
                type: "message",
                status: "completed",
                content: [
                  {
                    type: "output_text",
                    text,
                    annotations: [],
                  } satisfies ResponseOutputText,
                ],
              };
              input.push(outputMessageItem);
            } else {
              pushMessage("assistant", text);
            }
          }
        } else if (msgId) {
          const outputMessageItem: ResponseOutputMessage = {
            id: msgId,
            role: "assistant",
            type: "message",
            status: "completed",
            content: [
              {
                type: "output_text",
                text: text || "",
                annotations: [],
              } satisfies ResponseOutputText,
            ],
          };
          input.push(outputMessageItem);
        } else {
          pushMessage("assistant", text || "");
        }
        break;
      }
      case "tool": {
        const call_id = msg.toolCallId;
        const output =
          typeof msg.content === "string"
            ? msg.content
            : JSON.stringify(msg.content);
        const functionCallOutput: ResponseInputItem = {
          type: "function_call_output",
          call_id,
          output,
        } as ResponseInputItem;
        input.push(functionCallOutput);
        break;
      }
      case "thinking": {
        const reasoningItem = convertThinkingMessageToReasoningItem(
          msg as ThinkingChatMessage,
        );
        if (reasoningItem) {
          input.push(reasoningItem as ResponseInputItem);
        }
        break;
      }
    }
  }

  return sanitizeResponsesInput(input);
}

export type LlmApiRequestType =
  | "chat"
  | "streamChat"
  | "complete"
  | "streamComplete"
  | "streamFim"
  | "embed"
  | "rerank"
  | "list";
