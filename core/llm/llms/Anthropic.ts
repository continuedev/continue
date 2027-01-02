import {
  Tool as AnthropicTool,
  ContentBlockParam,
  MessageCreateParams,
  MessageParam,
  RawContentBlockDeltaEvent,
  RawContentBlockStartEvent,
  RawMessageDeltaEvent,
  RawMessageStartEvent,
  RawMessageStreamEvent,
  ToolUseBlockParam,
} from "@anthropic-ai/sdk/resources/messages.mjs";
import { streamSse } from "@continuedev/fetch";
import {
  noteSamplingOmitted,
  omitsSampling,
} from "../../util/anthropicSamplingGuard.js";
import {
  getAnthropicErrorMessage,
  getAnthropicHeaders,
  getAnthropicMediaTypeFromDataUrl,
} from "@continuedev/openai-adapters";
import {
  ChatMessage,
  CompletionOptions,
  LLMOptions,
  MessageContent,
  Tool,
  ToolCallDelta,
  Usage,
} from "../../index.js";
import { safeParseToolCallArgs } from "../../tools/parseArgs.js";
import {
  anthropicSurface,
  namedToolChoiceAllowed,
} from "../../util/forcedToolChoice.js";
import { renderChatMessage, stripImages } from "../../util/messageContent.js";
import { extractBase64FromDataUrl } from "../../util/url.js";
import { BaseLLM } from "../index.js";
import { orphanToolResultText } from "../normalizeTurns.js";
import { withResponseInfo } from "../utils/cacheStats.js";
import {
  cacheControlFor,
  markCacheBreakpoints,
  markLastToolForCache,
  PromptCacheTtl,
  resolveCacheParts,
  resolvePromptCacheTtl,
} from "./anthropicCache.js";
import {
  AnthropicThinkingParams,
  getAnthropicThinkingParams,
  maxTokensAboveThinkingBudget,
  thinkingDisplayDefaultsToOmitted,
} from "./anthropicThinking.js";

// The SDK's request types (1.x) no longer declare the sampling fields, and its
// `thinking` lacks some variants, so the request is typed with these extra fields.
export type AnthropicRequestParams = Omit<
  MessageCreateParams,
  "messages" | "thinking"
> &
  AnthropicThinkingParams & {
    temperature?: number;
    top_p?: number;
    top_k?: number;
  };

/**
 * The sampling fields Claude accepts: `temperature` and `top_p` together are
 * refused ("temperature and top_p cannot both be specified"), so only
 * `temperature` is kept when both are set; with thinking on, `temperature`
 * other than 1 and `top_p` below 0.95 are refused, so neither is sent. The
 * same rule as `bedrockSamplingParams` for Claude on Bedrock.
 */
export function anthropicSamplingParams(
  temperature: number | undefined,
  topP: number | undefined,
  reasoning: boolean,
): { temperature?: number; top_p?: number } {
  if (reasoning) return {};
  if (temperature !== undefined && topP !== undefined) return { temperature };
  return { temperature, top_p: topP };
}

/** `usage.service_tier` of a Messages response, when it is a string. */
function serviceTierOf(usage: unknown): string | undefined {
  const tier = (usage as { service_tier?: unknown } | undefined)?.service_tier;
  return typeof tier === "string" && tier ? tier : undefined;
}

class Anthropic extends BaseLLM {
  static providerName = "anthropic";
  static defaultOptions: Partial<LLMOptions> = {
    model: "claude-sonnet-4-6",
    completionOptions: {
      model: "claude-sonnet-4-6",
      maxTokens: 8192,
    },
    apiBase: "https://api.anthropic.com/v1/",
  };

  private convertToolToAnthropicTool(tool: Tool): AnthropicTool {
    return {
      name: tool.function.name,
      description: tool.function.description,
      input_schema: (tool.function.parameters as AnthropicTool.InputSchema) ?? {
        // TODO unsafe tool.function.parameters casting
        type: "object",
      },
    };
  }

  // Public for use within VertexAI
  public convertArgs(options: CompletionOptions): AnthropicRequestParams {
    const thinking = getAnthropicThinkingParams(options);
    const noSampling = omitsSampling(options.model, options.omitSampling);
    if (noSampling) {
      noteSamplingOmitted(options.model, options.omitSampling === true);
    }
    const sampling = noSampling
      ? {}
      : anthropicSamplingParams(
          options.temperature,
          options.topP,
          thinking.thinking !== undefined,
        );
    const finalOptions = {
      top_k: noSampling ? undefined : options.topK,
      top_p: sampling.top_p,
      temperature: sampling.temperature,
      max_tokens: maxTokensAboveThinkingBudget(
        options.maxTokens ?? 2048,
        thinking,
        options.maxTokensCeiling,
      ),
      model: options.model === "claude-2" ? "claude-2.1" : options.model,
      stop_sequences: options.stop?.filter((x) => x.trim() !== ""),
      stream: options.stream ?? true,
      tools: options.tools?.map(this.convertToolToAnthropicTool),
      ...thinking,
      tool_choice:
        options.toolChoice &&
        namedToolChoiceAllowed(anthropicSurface(options.model))
          ? {
              type: "tool" as const,
              name: options.toolChoice.function.name,
            }
          : undefined,
    };

    return finalOptions;
  }

  private convertMessageContentToBlocks(
    content: MessageContent,
  ): ContentBlockParam[] {
    const parts: ContentBlockParam[] = [];
    if (typeof content === "string") {
      if (content) {
        parts.push({
          type: "text",
          text: content,
        });
      }
    } else {
      for (const part of content) {
        if (part.type === "text") {
          if (part.text) {
            parts.push({
              type: "text",
              text: part.text,
            });
          }
        } else {
          const base64Data = extractBase64FromDataUrl(part.imageUrl.url);
          if (base64Data) {
            parts.push({
              type: "image",
              source: {
                type: "base64",
                media_type: getAnthropicMediaTypeFromDataUrl(part.imageUrl.url),
                data: base64Data,
              },
            });
          } else {
            console.warn(
              "Anthropic: skipping image with invalid data URL format",
              part.imageUrl.url,
            );
          }
        }
      }
    }
    return parts;
  }

  private convertToolCallsToBlocks(
    toolCall: ToolCallDelta,
  ): ToolUseBlockParam | undefined {
    const toolCallId = toolCall.id;
    const toolName = toolCall.function?.name;
    if (toolCallId && toolName) {
      return {
        type: "tool_use",
        id: toolCallId,
        name: toolName,
        input: safeParseToolCallArgs(toolCall),
      };
    }
  }

  private getContentBlocksFromChatMessage(
    message: ChatMessage,
    model?: string,
  ): ContentBlockParam[] {
    switch (message.role) {
      // One tool message = one tool_result block
      case "tool":
        return [
          {
            type: "tool_result",
            tool_use_id: message.toolCallId,
            content: renderChatMessage(message) || undefined,
          },
        ];
      case "user":
        return this.convertMessageContentToBlocks(message.content);
      case "thinking":
        if (message.redactedThinking) {
          return [
            {
              type: "redacted_thinking",
              data: message.redactedThinking,
            },
          ];
        }
        // Strip thinking that has no signature
        const signature = message.signature;
        if (!signature) {
          return [];
        }
        // A model that hides its thinking by default is asked for a summary
        // to show in the chat (getAnthropicThinkingParams). Before that its
        // blocks arrived empty and were dropped just below, so they are still
        // not sent back: the conversation sent stays the one it was.
        if (model && thinkingDisplayDefaultsToOmitted(model)) {
          return [];
        }
        if (typeof message.content === "string") {
          if (!message.content) {
            return [];
          }
          return [
            {
              type: "thinking",
              thinking: message.content,
              signature,
            },
          ];
        }
        const textParts = message.content
          .filter((p) => p.type === "text")
          .filter((p) => !!p.text);
        return textParts.map((part) => ({
          type: "thinking",
          thinking: part.text,
          signature,
        }));
      case "assistant":
        const blocks: ContentBlockParam[] = this.convertMessageContentToBlocks(
          message.content,
        );
        // If any tool calls are present, always put them last
        // Loses order vs what was originally sent, but they typically come last
        for (const toolCall of message.toolCalls ?? []) {
          const block = this.convertToolCallsToBlocks(toolCall);
          if (block) {
            blocks.push(block);
          }
        }
        return blocks;
      // system, etc.
      default:
        return [];
    }
  }

  public convertMessages(
    msgs: ChatMessage[],
    cachePrompt: boolean,
    ttl?: PromptCacheTtl,
    model?: string,
  ): MessageParam[] {
    const nonSystemMessages = msgs.filter((m) => m.role !== "system");

    const convertedMessages: MessageParam[] = [];
    let currentRole: "user" | "assistant" | undefined = undefined;
    let currentParts: ContentBlockParam[] = [];

    const flushCurrentMessage = () => {
      if (currentRole && currentParts.length > 0) {
        convertedMessages.push({
          role: currentRole,
          content: currentParts,
        });
        currentParts = [];
      }
    };

    // A tool_result must answer a tool_use that was sent. One whose call was
    // left out (no id or name) goes as text instead of a 400.
    const sentToolUseIds = new Set<string>();
    for (const message of nonSystemMessages) {
      const newRole =
        message.role === "user" || message.role === "tool"
          ? "user"
          : "assistant";
      if (currentRole !== newRole) {
        flushCurrentMessage();
        currentRole = newRole;
      }
      const blocks: ContentBlockParam[] =
        message.role === "tool" && !sentToolUseIds.has(message.toolCallId)
          ? [
              {
                type: "text",
                text: orphanToolResultText(
                  message.toolCallId,
                  renderChatMessage(message),
                ),
              },
            ]
          : this.getContentBlocksFromChatMessage(message, model);
      for (const block of blocks) {
        if (block.type === "tool_use") sentToolUseIds.add(block.id);
      }
      currentParts.push(...blocks);
    }
    flushCurrentMessage();

    if (cachePrompt) {
      markCacheBreakpoints(convertedMessages, ttl);
    }

    return convertedMessages;
  }

  protected async *_streamComplete(
    prompt: string,
    signal: AbortSignal,
    options: CompletionOptions,
  ): AsyncGenerator<string> {
    const messages = [{ role: "user" as const, content: prompt }];
    for await (const update of this._streamChat(messages, signal, options)) {
      // A thinking model's reasoning is not part of the completion.
      if (update.role !== "assistant") continue;
      yield renderChatMessage(update);
    }
  }

  /**
   * Anthropic's `usage` as core's Usage. `input_tokens` leaves out the cache;
   * reads and writes, including the 5-minute / 1-hour split, are separate.
   */
  private anthropicUsage(raw: {
    input_tokens?: number;
    output_tokens?: number;
    cache_read_input_tokens?: number | null;
    cache_creation_input_tokens?: number | null;
    cache_creation?: {
      ephemeral_5m_input_tokens?: number;
      ephemeral_1h_input_tokens?: number;
    } | null;
  }): Usage {
    const usage: Usage = {
      promptTokens: raw.input_tokens ?? 0,
      completionTokens: raw.output_tokens ?? 0,
      promptTokensDetails: {
        cachedTokens: raw.cache_read_input_tokens ?? undefined,
        cacheWriteTokens: raw.cache_creation_input_tokens ?? undefined,
      },
    };
    if (raw.cache_creation) {
      usage.promptTokensDetails!.cacheWriteTokens5m =
        raw.cache_creation.ephemeral_5m_input_tokens;
      usage.promptTokensDetails!.cacheWriteTokens1h =
        raw.cache_creation.ephemeral_1h_input_tokens;
    }
    return usage;
  }

  /**
   * A non-streamed message. `content` is a list of blocks: with thinking on,
   * the first is a thinking block, and a tool call is a `tool_use` block, so
   * reading `content[0].text` drops the reply.
   */
  private *nonStreamMessages(
    json: any,
    response: { headers?: { get?: (name: string) => string | null } },
  ): Generator<ChatMessage> {
    const blocks: any[] = Array.isArray(json?.content) ? json.content : [];
    for (const block of blocks) {
      if (block?.type === "redacted_thinking") {
        yield {
          role: "thinking",
          content: "",
          redactedThinking: block.data,
        };
      } else if (block?.type === "thinking") {
        yield {
          role: "thinking",
          content: block.thinking ?? "",
          ...(block.signature ? { signature: block.signature } : {}),
        };
      }
    }
    const text = blocks
      .filter((block) => block?.type === "text" && block.text)
      .map((block) => block.text)
      .join("");
    const toolCalls: ToolCallDelta[] = blocks
      .filter((block) => block?.type === "tool_use" && block.id && block.name)
      .map((block) => ({
        id: block.id,
        type: "function" as const,
        function: {
          name: block.name,
          arguments: JSON.stringify(block.input ?? {}),
        },
      }));
    const usage = json?.usage ? this.anthropicUsage(json.usage) : undefined;
    yield {
      role: "assistant",
      content: text,
      ...(toolCalls.length > 0 ? { toolCalls } : {}),
      ...(usage
        ? {
            usage: withResponseInfo(usage, {
              stopReason: json.stop_reason,
              requestId: response.headers?.get?.("request-id") ?? json.id,
              serviceTier: serviceTierOf(json.usage),
            }),
          }
        : {}),
    };
  }

  async *handleResponse(
    response: any,
    stream: boolean | undefined,
    signal?: AbortSignal,
  ): AsyncGenerator<ChatMessage> {
    if (response.status === 499) {
      return; // Aborted by user
    }

    if (!response.ok) {
      const text = await response.text();
      let json: any;
      try {
        json = JSON.parse(text);
      } catch {
        // A proxy or load balancer often answers with an HTML page. Parsing
        // that as JSON hid the status behind "Unexpected token <".
        throw new Error(
          `Anthropic API sent back ${response.status}: ${text.slice(0, 500)}`,
        );
      }
      if (json.type === "error") {
        throw new Error(getAnthropicErrorMessage(json));
      }
      throw new Error(
        `Anthropic API sent back ${response.status}: ${JSON.stringify(json)}`,
      );
    }

    if (stream === false) {
      yield* this.nonStreamMessages(await response.json(), response);
      return;
    }

    let lastToolUseId: string | undefined;
    let lastToolUseName: string | undefined;
    let stopReason: string | undefined;
    let messageId: string | undefined;
    // `usage.service_tier` of message_start: standard, priority or batch
    let serviceTier: string | undefined;
    let sawMessageStop = false;
    // Set while a content block has started (or streamed) and not stopped.
    let blockOpen = false;
    let usage: Usage = {
      promptTokens: 0,
      completionTokens: 0,
      promptTokensDetails: {
        cachedTokens: 0,
        cacheWriteTokens: 0,
      },
    };

    for await (const event of streamSse(response)) {
      // https://docs.anthropic.com/en/api/messages-streaming#event-types
      const rawEvent = event as RawMessageStreamEvent;
      switch (event.type) {
        case "message_start":
          // Capture initial usage information. Output tokens arrive later.
          const startEvent = rawEvent as RawMessageStartEvent;
          messageId = startEvent.message.id;
          usage = this.anthropicUsage(startEvent.message.usage);
          serviceTier = serviceTierOf(startEvent.message.usage);
          break;
        case "message_delta":
          // Update usage information during streaming
          const deltaEvent = rawEvent as RawMessageDeltaEvent;
          if (deltaEvent.delta?.stop_reason) {
            stopReason = deltaEvent.delta.stop_reason;
          }
          if (deltaEvent.usage) {
            usage.completionTokens = deltaEvent.usage.output_tokens;
          }
          break;
        case "content_block_start":
          const blockStartEvent = rawEvent as RawContentBlockStartEvent;
          blockOpen = true;
          if (blockStartEvent.content_block.type === "tool_use") {
            lastToolUseId = blockStartEvent.content_block.id;
            lastToolUseName = blockStartEvent.content_block.name;
          }
          // handle redacted thinking
          if (blockStartEvent.content_block.type === "redacted_thinking") {
            yield {
              role: "thinking",
              content: "",
              redactedThinking: blockStartEvent.content_block.data,
            };
          }
          break;
        case "content_block_delta":
          // https://docs.anthropic.com/en/api/messages-streaming#delta-types
          const blockDeltaEvent = rawEvent as RawContentBlockDeltaEvent;
          blockOpen = true;
          switch (blockDeltaEvent.delta.type) {
            case "text_delta":
              yield { role: "assistant", content: blockDeltaEvent.delta.text };
              break;
            case "thinking_delta":
              yield {
                role: "thinking",
                content: blockDeltaEvent.delta.thinking,
              };
              break;
            case "signature_delta":
              yield {
                role: "thinking",
                content: "",
                signature: blockDeltaEvent.delta.signature,
              };
              break;
            case "input_json_delta":
              if (!lastToolUseId || !lastToolUseName) {
                throw new Error("No tool use found");
              }
              yield {
                role: "assistant",
                content: "",
                toolCalls: [
                  {
                    id: lastToolUseId,
                    type: "function",
                    function: {
                      name: lastToolUseName,
                      arguments: blockDeltaEvent.delta.partial_json,
                    },
                  },
                ],
              };
              break;
          }
          break;
        case "content_block_stop":
          blockOpen = false;
          lastToolUseId = undefined;
          lastToolUseName = undefined;
          break;
        case "message_stop":
          sawMessageStop = true;
          break;
        default:
          break;
      }
    }

    // A proxy or load balancer that closes the stream cleanly mid-reply leaves
    // a content block open with neither a stop_reason nor message_stop;
    // without this the reply would end short with no error. (Only an open
    // block counts, so a compatible server that skips message_stop is fine.)
    // When the user stops the reply the body read ends quietly too
    // (streamResponse swallows the AbortError); that is not a cut-off.
    if (blockOpen && !sawMessageStop && !stopReason && !signal?.aborted) {
      throw new Error(
        "The Anthropic stream ended before the response was complete (no message_stop).",
      );
    }

    yield {
      role: "assistant",
      content: "",
      usage: withResponseInfo(usage, {
        stopReason,
        // The header is what Anthropic support asks for; the message ID is
        // the fallback when a proxy strips it.
        requestId: response.headers?.get?.("request-id") ?? messageId,
        serviceTier,
      }),
    };
  }

  protected async *_streamChat(
    messages: ChatMessage[],
    signal: AbortSignal,
    options: CompletionOptions,
  ): AsyncGenerator<ChatMessage> {
    if (!this.apiKey || this.apiKey === "") {
      throw new Error(
        "Request not sent. You have an Anthropic model configured in your config.yaml, but the API key is not set.",
      );
    }

    const systemMessage = stripImages(
      messages.filter((m) => m.role === "system")[0]?.content ?? "",
    );
    const parts = resolveCacheParts(
      options.promptCaching,
      this.cacheBehavior,
      !!systemMessage,
      options.promptCacheSystemOnly,
    );
    const ttl = resolvePromptCacheTtl(
      options.promptCacheTtl,
      this.cacheBehavior?.ttl,
    );
    const anyCaching = parts.tools || parts.system || parts.conversation;

    const msgs = this.convertMessages(
      messages,
      parts.conversation,
      ttl,
      options.model,
    );
    const headers = getAnthropicHeaders(this.apiKey, anyCaching, this.apiBase);

    const convertedArgs = this.convertArgs(options);
    if (parts.tools) {
      markLastToolForCache(convertedArgs.tools, ttl);
    }

    const body: AnthropicRequestParams &
      Pick<MessageCreateParams, "messages" | "system"> = {
      ...convertedArgs,
      messages: msgs,
      system: parts.system
        ? [
            {
              type: "text",
              text: systemMessage,
              cache_control: cacheControlFor(ttl),
            },
          ]
        : systemMessage,
    };

    const response = await this.fetch(new URL("messages", this.apiBase), {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal,
    });

    yield* this.handleResponse(response, options.stream, signal);
  }
}

export default Anthropic;
