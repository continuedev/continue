import { streamSse } from "@continuedev/fetch";
import {
  ChatMessage,
  Chunk,
  CompletionOptions,
  LLMOptions,
  Usage,
} from "../../index.js";
import { renderChatMessage, stripImages } from "../../util/messageContent.js";
import { BaseLLM } from "../index.js";
import { DEFAULT_REASONING_TOKENS } from "../constants.js";
import { withResponseInfo } from "../utils/cacheStats.js";

/**
 * A Cohere `finish_reason` in the OpenAI words the rest of the app reads:
 * COMPLETE and TOOL_CALL are the two the recorded streams show
 * (Cohere.vitest.ts). Any other value is passed through as it came.
 */
export function cohereStopReason(
  finishReason: string | undefined | null,
): string | undefined {
  if (!finishReason) return undefined;
  switch (finishReason) {
    case "COMPLETE":
      return "stop";
    case "TOOL_CALL":
      return "tool_calls";
    default:
      return finishReason;
  }
}

/**
 * The usage of a `message-end` event's `delta`: token counts, the cached part of
 * the input (`cached_tokens`, read as a cache read like the other providers'
 * `promptTokensDetails.cachedTokens`), and why it ended.
 *
 * Without both counts there is no usage object, and a stop reason that came
 * alone is dropped: `Usage` has no way to say "reason without counts", and
 * zeros would report an unknown usage as zero (Ollama's `ollamaUsage` drops it
 * the same way).
 */
export function cohereMessageEndUsage(delta: any): Usage | undefined {
  const input = delta?.usage?.tokens?.input_tokens;
  const output = delta?.usage?.tokens?.output_tokens;
  if (typeof input !== "number" || typeof output !== "number") {
    return undefined;
  }
  const cached = delta?.usage?.cached_tokens;
  const usage: Usage = {
    promptTokens: input,
    completionTokens: output,
    ...(typeof cached === "number" && cached > 0
      ? { promptTokensDetails: { cachedTokens: cached } }
      : {}),
  };
  return withResponseInfo(usage, {
    stopReason: cohereStopReason(delta?.finish_reason),
  });
}

class Cohere extends BaseLLM {
  static providerName = "cohere";
  static defaultOptions: Partial<LLMOptions> = {
    apiBase: "https://api.cohere.ai/v2",
    maxEmbeddingBatchSize: 96,
  };
  static maxStopSequences = 5;

  private _convertMessages(msgs: ChatMessage[]): any[] {
    const messages = [];
    for (const m of msgs) {
      if (!m.content) {
        continue;
      }
      switch (m.role) {
        case "user":
          if (typeof m.content === "string") {
            messages.push({
              role: m.role,
              content: m.content,
            });
            break;
          }

          messages.push({
            role: m.role,
            content: m.content.map((part) => {
              if (part.type === "imageUrl") {
                return {
                  type: "image_url",
                  image_url: { url: part.imageUrl.url },
                };
              }
              return part;
            }),
          });
          break;
        case "thinking":
          messages.push({
            role: "assistant",
            content: [
              {
                type: "thinking",
                thinking: m.content,
              },
            ],
          });
          break;
        case "assistant":
          let msg: any;
          if (messages.at(-1)?.content[0]?.thinking) {
            msg = messages.pop();
          } else {
            msg = {
              role: m.role,
              content: [],
            };
          }

          if (m.toolCalls?.length) {
            msg.tool_calls = m.toolCalls.map((toolCall) => ({
              id: toolCall.id,
              type: "function",
              function: {
                name: toolCall.function?.name,
                arguments: toolCall.function?.arguments,
              },
            }));
          } else {
            if (typeof m.content === "string") {
              msg.content.push({
                type: "text",
                text: m.content,
              });
            } else {
              msg.content.push(...m.content);
            }
          }

          messages.push(msg);
          break;
        case "system":
          messages.push({
            role: m.role,
            content: stripImages(m.content),
          });
          break;
        case "tool":
          messages.push({
            role: m.role,
            content: m.content,
            tool_call_id: m.toolCallId,
          });
          break;
        default:
          break;
      }
    }
    return messages;
  }

  private _convertArgs(options: CompletionOptions) {
    return {
      model: options.model,
      stream: options.stream ?? true,
      temperature: options.temperature,
      max_tokens: options.maxTokens,
      k: options.topK,
      p: options.topP,
      stop_sequences: options.stop?.slice(0, Cohere.maxStopSequences),
      frequency_penalty: options.frequencyPenalty,
      presence_penalty: options.presencePenalty,
      thinking: options.reasoning
        ? {
            type: "enabled" as const,
            token_budget:
              options.reasoningBudgetTokens ?? DEFAULT_REASONING_TOKENS,
          }
        : // Reasoning is enabled by default for models that support it.
          // https://docs.cohere.com/reference/chat-stream#request.body.thinking
          { type: "disabled" as const },
      tools: options.tools?.map((tool) => ({
        type: "function",
        function: {
          name: tool.function.name,
          parameters: tool.function.parameters,
          description: tool.function.description,
        },
      })),
    };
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

  protected async *_streamChat(
    messages: ChatMessage[],
    signal: AbortSignal,
    options: CompletionOptions,
  ): AsyncGenerator<ChatMessage> {
    const headers = {
      "Content-Type": "application/json",
      Authorization: `Bearer ${this.apiKey}`,
      ...this.requestOptions?.headers,
    };

    const resp = await this.fetch(new URL("chat", this.apiBase), {
      method: "POST",
      headers,
      body: JSON.stringify({
        ...this._convertArgs(options),
        messages: this._convertMessages(messages),
      }),
      signal,
    });

    if (resp.status === 499) {
      return; // Aborted by user
    }

    if (options.stream === false) {
      const data = await resp.json();
      for (const content of data.message.content) {
        if (content.thinking) {
          yield { role: "thinking", content: content.thinking };
          continue;
        }
        yield { role: "assistant", content: content.text };
      }
      if (data.message.tool_calls) {
        if (data.message.tool_plan) {
          yield { role: "thinking", content: data.message.tool_plan };
        }
        yield {
          role: "assistant",
          content: "",
          toolCalls: data.message.tool_calls.map((toolCall: any) => ({
            id: toolCall.id,
            type: "function",
            function: {
              name: toolCall.function?.name,
              arguments: toolCall.function?.arguments,
            },
          })),
        };
        return;
      }
      return;
    }

    let lastToolUseId: string | undefined;
    let lastToolUseName: string | undefined;
    let sawOutput = false;
    let sawMessageEnd = false;
    for await (const value of streamSse(resp)) {
      // https://docs.cohere.com/v2/docs/streaming#stream-events
      switch (value.type) {
        // https://docs.cohere.com/v2/docs/streaming#content-delta
        case "content-delta":
          if (value.delta.message.content.thinking) {
            sawOutput = true;
            yield {
              role: "thinking",
              content: value.delta.message.content.thinking,
            };
            break;
          }
          sawOutput = true;
          yield {
            role: "assistant",
            content: value.delta.message.content.text,
          };
          break;
        // https://docs.cohere.com/reference/chat-stream#request.body.messages.assistant.tool_plan
        case "tool-plan-delta":
          yield {
            role: "thinking",
            content: value.delta.message.tool_plan,
          };
          break;
        case "tool-call-start":
          lastToolUseId = value.delta.message.tool_calls.id;
          lastToolUseName = value.delta.message.tool_calls.function.name;
          yield {
            role: "assistant",
            content: "",
            toolCalls: [
              {
                id: lastToolUseId,
                type: "function",
                function: {
                  name: lastToolUseName,
                  arguments: value.delta.message.tool_calls.function.arguments,
                },
              },
            ],
          };
          break;
        case "tool-call-delta":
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
                  arguments: value.delta.message.tool_calls.function.arguments,
                },
              },
            ],
          };
          break;
        case "tool-call-end":
          lastToolUseId = undefined;
          lastToolUseName = undefined;
          break;
        // The last event carries why the reply ended and the token counts
        case "message-end": {
          sawMessageEnd = true;
          const usage = cohereMessageEndUsage(value.delta);
          if (usage) yield { role: "assistant", content: "", usage };
          break;
        }
        default:
          break;
      }
    }
    if (sawOutput && !sawMessageEnd && !signal.aborted) {
      throw new Error(
        "The Cohere stream ended before the response was complete (no message-end).",
      );
    }
  }

  protected async _embed(chunks: string[]): Promise<number[][]> {
    const resp = await this.fetch(new URL("embed", this.apiBase), {
      method: "POST",
      body: JSON.stringify({
        texts: chunks,
        model: this.model,
        input_type: "search_document",
        embedding_types: ["float"],
        truncate: "END",
      }),
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        "Content-Type": "application/json",
      },
    });

    if (!resp.ok) {
      throw new Error(await resp.text());
    }

    const data = (await resp.json()) as any;
    return data.embeddings.float;
  }

  async rerank(query: string, chunks: Chunk[]): Promise<number[]> {
    const resp = await this.fetch(new URL("rerank", this.apiBase), {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: this.model,
        query,
        documents: chunks.map((chunk) => chunk.content),
      }),
    });

    if (!resp.ok) {
      throw new Error(await resp.text());
    }

    const data = (await resp.json()) as any;
    const results = data.results.sort((a: any, b: any) => a.index - b.index);
    return results.map((result: any) => result.relevance_score);
  }
}

export default Cohere;
