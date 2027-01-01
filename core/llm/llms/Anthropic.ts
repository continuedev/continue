// Modified in the "Continue非公式日本語版" fork (© Schwarzemona) - see FORK_CHANGES.md
import type {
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
  addCacheControlToLastTwoUserMessages,
  getAnthropicErrorMessage,
  getAnthropicHeaders,
  getAnthropicMediaTypeFromDataUrl,
} from "@continuedev/openai-adapters";
import type {
  ChatMessage,
  CompletionOptions,
  LLMOptions,
  MessageContent,
  Tool,
  ToolCallDelta,
  Usage,
} from "../../index.js";
import { safeParseToolCallArgs } from "../../tools/parseArgs.js";
import { renderChatMessage, stripImages } from "../../util/messageContent.js";
import { extractBase64FromDataUrl } from "../../util/url.js";
import { BaseLLM } from "../index.js";
import { resolveReasoningEffort } from "../reasoningEfforts.js";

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
  public convertArgs(
    options: CompletionOptions,
  ): Omit<MessageCreateParams, "messages"> {
    // Anthropic replaced sampling options with `thinking` / `output_config`, and
    // the SDK no longer types `top_k`, `top_p` or `temperature` on
    // `MessageCreateParams`, so they are not forwarded.
    const reasoningEffort = resolveReasoningEffort(options);
    const finalOptions = {
      max_tokens: options.maxTokens ?? 2048,
      model: options.model === "claude-2" ? "claude-2.1" : options.model,
      stop_sequences: options.stop?.filter((x) => x.trim() !== ""),
      stream: options.stream ?? true,
      tools: options.tools?.map((tool) =>
        this.convertToolToAnthropicTool(tool),
      ),
      // 5系列以降は thinking の既定が adaptive で、深さは output_config.effort が担う。
      // display の既定は omitted なので、思考を表示には summarized が必要。
      thinking: reasoningEffort
        ? {
            type: "adaptive" as const,
            display: "summarized" as const,
          }
        : undefined,
      output_config: reasoningEffort
        ? ({
            effort: reasoningEffort,
          } as MessageCreateParams["output_config"])
        : undefined,
      tool_choice: options.toolChoice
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
      case "thinking": {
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
      }
      case "assistant": {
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
      }
      // system, etc.
      default:
        return [];
    }
  }

  public convertMessages(
    msgs: ChatMessage[],
    cachePrompt: boolean,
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

    for (const message of nonSystemMessages) {
      const newRole =
        message.role === "user" || message.role === "tool"
          ? "user"
          : "assistant";
      if (currentRole !== newRole) {
        flushCurrentMessage();
        currentRole = newRole;
      }
      currentParts.push(...this.getContentBlocksFromChatMessage(message));
    }
    flushCurrentMessage();

    if (cachePrompt) {
      addCacheControlToLastTwoUserMessages(convertedMessages);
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
      yield renderChatMessage(update);
    }
  }

  async *handleResponse(
    response: Response,
    stream: boolean | undefined,
  ): AsyncGenerator<ChatMessage> {
    if (response.status === 499) {
      return; // Aborted by user
    }

    if (!response.ok) {
      const json: any = await response.json();
      if (json.type === "error") {
        throw new Error(getAnthropicErrorMessage(json));
      }
      throw new Error(
        `Anthropic API からエラーが返されました (${response.status}): ${JSON.stringify(json)}`,
      );
    }

    if (stream === false) {
      const json: any = await response.json();
      const cost = json.usage
        ? {
            inputTokens: json.usage.input_tokens,
            outputTokens: json.usage.output_tokens,
            totalTokens: json.usage.input_tokens + json.usage.output_tokens,
          }
        : {};
      yield {
        role: "assistant",
        content: json.content[0].text,
        ...(Object.keys(cost).length > 0 ? { cost } : {}),
      };
      return;
    }

    let lastToolUseId: string | undefined;
    let lastToolUseName: string | undefined;
    const usage: Usage = {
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
        case "message_start": {
          // Capture initial usage information
          const startEvent = rawEvent as RawMessageStartEvent;
          usage.promptTokens = startEvent.message.usage.input_tokens;
          // usage は初期化済みだが Usage 型では promptTokensDetails が optional。
          // 参照をまとめて代入し、非 null アサーションを省く。
          usage.promptTokensDetails = {
            cachedTokens:
              startEvent.message.usage.cache_read_input_tokens ?? undefined,
            cacheWriteTokens:
              startEvent.message.usage.cache_creation_input_tokens ?? undefined,
          };
          break;
        }
        case "message_delta": {
          // Update usage information during streaming
          const deltaEvent = rawEvent as RawMessageDeltaEvent;
          if (deltaEvent.usage) {
            usage.completionTokens = deltaEvent.usage.output_tokens;
          }
          break;
        }
        case "content_block_start": {
          const blockStartEvent = rawEvent as RawContentBlockStartEvent;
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
        }
        case "content_block_delta": {
          // https://docs.anthropic.com/en/api/messages-streaming#delta-types
          const blockDeltaEvent = rawEvent as RawContentBlockDeltaEvent;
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
                throw new Error("ツール使用が見つかりませんでした");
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
        }
        case "content_block_stop":
          lastToolUseId = undefined;
          lastToolUseName = undefined;
          break;
        default:
          break;
      }
    }

    yield {
      role: "assistant",
      content: "",
      usage,
    };
  }

  protected async *_streamChat(
    messages: ChatMessage[],
    signal: AbortSignal,
    options: CompletionOptions,
  ): AsyncGenerator<ChatMessage> {
    if (!this.apiKey || this.apiKey === "") {
      throw new Error(
        "リクエストを送信しませんでした。config.yaml に Anthropic モデルが設定されていますが、API キーが設定されていません。",
      );
    }

    const systemMessage = stripImages(
      messages.find((m) => m.role === "system")?.content ?? "",
    );
    const shouldCacheSystemMessage = !!(
      this.cacheBehavior?.cacheSystemMessage && systemMessage
    );
    const shouldCachePrompt = !!(
      this.cacheBehavior?.cacheConversation ||
      this.completionOptions.promptCaching
    );

    const msgs = this.convertMessages(messages, shouldCachePrompt);
    const headers = getAnthropicHeaders(
      this.apiKey,
      shouldCacheSystemMessage || shouldCachePrompt,
      this.apiBase,
    );

    const body: MessageCreateParams = {
      ...this.convertArgs(options),
      messages: msgs,
      system: shouldCacheSystemMessage
        ? [
            {
              type: "text",
              text: systemMessage,
              cache_control: { type: "ephemeral" },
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

    yield* this.handleResponse(response, options.stream);
  }
}

export default Anthropic;
