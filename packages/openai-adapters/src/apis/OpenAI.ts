import { streamSse, withExtraBody } from "@continuedev/fetch";
import { OpenAI } from "openai/index";
import {
  ChatCompletion,
  ChatCompletionChunk,
  ChatCompletionCreateParams,
  ChatCompletionCreateParamsNonStreaming,
  ChatCompletionCreateParamsStreaming,
  Completion,
  CompletionCreateParamsNonStreaming,
  CompletionCreateParamsStreaming,
  Model,
} from "openai/resources/index";
import type {
  Response,
  ResponseStreamEvent,
} from "openai/resources/responses/responses.js";
import { z } from "zod";
import {
  recoverChatCompletion,
  recoverChatStream,
  takeChatRecovery,
} from "../dialects/chatStream.js";
import { OpenAIConfigSchema } from "../types.js";
import { customFetch } from "../util.js";
import {
  BaseLlmApi,
  CreateRerankResponse,
  FimCreateParamsStreaming,
  RerankCreateParams,
} from "./base.js";
import {
  createResponsesStreamState,
  fromResponsesChunk,
  isResponsesModel,
  responseToChatCompletion,
  toResponsesParams,
} from "./openaiResponses.js";
import {
  openaiReasoningEffort,
  requestedReasoningEffort,
} from "./reasoningSwitch.js";

/**
 * openai 7 throws when a client is built without credentials, and treats ""
 * as none. Keyless providers (Ollama, LM Studio, local servers, Azure with
 * auth headers from requestOptions) get a placeholder key, and the
 * Authorization header it would produce is removed so no fake token is sent.
 */
export function openAIAuthOptions(apiKey: string | undefined): {
  apiKey: string;
  defaultHeaders?: { Authorization: null };
} {
  return apiKey
    ? { apiKey }
    : { apiKey: "no-api-key", defaultHeaders: { Authorization: null } };
}

export class OpenAIApi implements BaseLlmApi {
  openai: OpenAI;
  apiBase: string = "https://api.openai.com/v1/";

  constructor(protected config: z.infer<typeof OpenAIConfigSchema>) {
    this.apiBase = config.apiBase ?? this.apiBase;

    // Always create the original OpenAI client for fallback
    this.openai = this.createOpenAIClient();
  }

  /** Builds the client for the current `apiBase`; subclasses call it after changing the base. */
  protected createOpenAIClient(): OpenAI {
    return new OpenAI({
      ...openAIAuthOptions(this.config.apiKey),
      baseURL: this.apiBase,
      fetch: customFetch(this.config.requestOptions),
      timeout: this.config?.requestOptions?.timeout || undefined,
      ...(this.config.maxRetries !== undefined
        ? { maxRetries: this.config.maxRetries }
        : {}),
    });
  }
  modifyChatBody<T extends ChatCompletionCreateParams>(body: T): T {
    // Add stream_options to include usage in streaming responses
    if (body.stream) {
      (body as any).stream_options = { include_usage: true };
    }

    // DeepSeek reasoner models use max_completion_tokens instead of max_tokens
    if (
      body.max_tokens &&
      (this.apiBase?.includes("api.deepseek.com") ||
        body.model.includes("deepseek-reasoner"))
    ) {
      body.max_completion_tokens = body.max_tokens;
      body.max_tokens = undefined;
    }

    // o-series models - only apply for official OpenAI API
    const isOfficialOpenAIAPI = this.apiBase === "https://api.openai.com/v1/";
    if (isOfficialOpenAIAPI) {
      if (body.model.startsWith("o") || body.model.includes("gpt-5")) {
        // a) use max_completion_tokens instead of max_tokens
        body.max_completion_tokens = body.max_tokens;
        body.max_tokens = undefined;

        // b) use "developer" message role rather than "system"
        body.messages = body.messages.map((message) => {
          if (message.role === "system") {
            return { ...message, role: "developer" } as any;
          }
          return message;
        });
      }
      if (body.tools?.length && !body.model.startsWith("o3")) {
        body.parallel_tool_calls = false;
      }
    }

    // requestOptions.extraBodyProperties: the config's extra fields for this
    // server (a catalog variant's reasoning_effort, llama.cpp's
    // chat_template_kwargs, ...). They were never applied on this path, so a
    // variant that only set reasoning_effort did nothing in the CLI.
    // `chat_template_kwargs` is merged key by key: the config's kwargs would
    // otherwise drop the `enable_thinking: false` a title or Edit request
    // carries. The config's keys win where both name one.
    const extra = this.config.requestOptions?.extraBodyProperties;
    if (extra) Object.assign(body, withExtraBody(body, extra));

    // The reasoning switch (reasoningSwitch.ts) as OpenAI's own API takes it
    if (isOfficialOpenAIAPI && body.reasoning_effort !== undefined) {
      const effort = openaiReasoningEffort(
        body.model,
        body.reasoning_effort ?? undefined,
      );
      if (effort) {
        body.reasoning_effort = effort as typeof body.reasoning_effort;
      } else {
        delete body.reasoning_effort;
      }
    }
    return body;
  }

  protected shouldUseResponsesEndpoint(model: string): boolean {
    if (this.config.useResponsesApi === false) {
      return false;
    }
    const isOfficialOpenAIAPI = this.apiBase === "https://api.openai.com/v1/";
    return isOfficialOpenAIAPI && isResponsesModel(model);
  }

  modifyCompletionBody<
    T extends
      CompletionCreateParamsNonStreaming | CompletionCreateParamsStreaming,
  >(body: T): T {
    return body;
  }

  modifyEmbedBody<T extends OpenAI.Embeddings.EmbeddingCreateParams>(
    body: T,
  ): T {
    return body;
  }

  modifyFimBody<T extends FimCreateParamsStreaming>(body: T): T {
    return body;
  }

  modifyRerankBody<T extends RerankCreateParams>(body: T): T {
    return body;
  }

  protected getHeaders(): Record<string, string> {
    return {
      "Content-Type": "application/json",
      Accept: "application/json",
      "x-api-key": this.config.apiKey ?? "",
      Authorization: `Bearer ${this.config.apiKey}`,
    };
  }

  async chatCompletionNonStream(
    body: ChatCompletionCreateParamsNonStreaming,
    signal: AbortSignal,
  ): Promise<ChatCompletion> {
    if (this.shouldUseResponsesEndpoint(body.model)) {
      const response = await this.responsesNonStream(body, signal);
      return responseToChatCompletion(response);
    }
    // Off unless asked for: see dialects/chatStream.ts.
    const modified = this.modifyChatBody(body);
    const { stage, tools, ask } = takeChatRecovery(modified);
    const response = await this.openai.chat.completions.create(modified, {
      signal,
    });
    return stage ? recoverChatCompletion(response, tools, ask) : response;
  }

  async *chatCompletionStream(
    body: ChatCompletionCreateParamsStreaming,
    signal: AbortSignal,
  ): AsyncGenerator<ChatCompletionChunk, any, unknown> {
    if (this.shouldUseResponsesEndpoint(body.model)) {
      for await (const chunk of this.responsesStream(body, signal)) {
        yield chunk;
      }
      return;
    }
    const modified = this.modifyChatBody(body);
    const { stage } = takeChatRecovery(modified);
    const response = await this.openai.chat.completions.create(modified, {
      signal,
    });
    let lastChunkWithUsage: ChatCompletionChunk | undefined;
    let sawOutput = false;
    let finishReason: string | undefined;
    for await (const result of stage
      ? recoverChatStream(response, stage)
      : response) {
      const choice = result.choices?.[0];
      if (choice?.finish_reason) finishReason = choice.finish_reason;
      if (
        choice?.delta?.content ||
        choice?.delta?.tool_calls?.length ||
        (choice?.delta as { reasoning?: string } | undefined)?.reasoning
      ) {
        sawOutput = true;
      }
      // Check if this chunk contains usage information
      if (result.usage) {
        // Store it to emit after all content chunks
        lastChunkWithUsage = result;
      } else {
        yield result;
      }
    }
    // Emit the usage chunk at the end if we have one
    if (lastChunkWithUsage) {
      yield lastChunkWithUsage;
    }
    if (sawOutput && !finishReason && !signal.aborted) {
      throw new Error(
        "The stream ended before the response was complete (no finish_reason).",
      );
    }
  }
  async completionNonStream(
    body: CompletionCreateParamsNonStreaming,
    signal: AbortSignal,
  ): Promise<Completion> {
    const response = await this.openai.completions.create(
      this.modifyCompletionBody(body),
      { signal },
    );
    return response;
  }
  async *completionStream(
    body: CompletionCreateParamsStreaming,
    signal: AbortSignal,
  ): AsyncGenerator<Completion, any, unknown> {
    const response = await this.openai.completions.create(
      this.modifyCompletionBody(body),
      { signal },
    );
    for await (const result of response) {
      yield result;
    }
  }
  async *fimStream(
    body: FimCreateParamsStreaming,
    signal: AbortSignal,
  ): AsyncGenerator<ChatCompletionChunk, any, unknown> {
    const endpoint = new URL("fim/completions", this.apiBase);
    const modifiedBody = this.modifyFimBody(body);
    const resp = await customFetch(this.config.requestOptions)(endpoint, {
      method: "POST",
      body: JSON.stringify({
        model: modifiedBody.model,
        prompt: modifiedBody.prompt,
        suffix: modifiedBody.suffix,
        max_tokens: modifiedBody.max_tokens,
        max_completion_tokens: (modifiedBody as any).max_completion_tokens,
        temperature: modifiedBody.temperature,
        top_p: modifiedBody.top_p,
        frequency_penalty: modifiedBody.frequency_penalty,
        presence_penalty: modifiedBody.presence_penalty,
        stop: modifiedBody.stop,
        stream: true,
      }),
      headers: this.getHeaders(),
      signal,
    });
    for await (const chunk of streamSse(resp as any)) {
      if (chunk.choices && chunk.choices.length > 0) {
        yield chunk;
      }
    }
  }

  async embed(
    body: OpenAI.Embeddings.EmbeddingCreateParams,
  ): Promise<OpenAI.Embeddings.CreateEmbeddingResponse> {
    const response = await this.openai.embeddings.create(
      this.modifyEmbedBody(body),
    );
    return response;
  }

  async rerank(body: RerankCreateParams): Promise<CreateRerankResponse> {
    const endpoint = new URL("rerank", this.apiBase);
    const modifiedBody = this.modifyRerankBody(body);
    const response = await customFetch(this.config.requestOptions)(endpoint, {
      method: "POST",
      body: JSON.stringify(modifiedBody),
      headers: this.getHeaders(),
    });
    const data = await response.json();
    return data as any;
  }

  async list(): Promise<Model[]> {
    return (await this.openai.models.list()).data;
  }

  /**
   * The body's effort, or the config's (the Responses request is built from
   * the body alone), as OpenAI's API takes it (openaiReasoningEffort).
   */
  private withResponsesEffort<T extends ChatCompletionCreateParams>(
    body: T,
  ): T {
    const effort = openaiReasoningEffort(
      body.model,
      requestedReasoningEffort(
        body,
        this.config.requestOptions?.extraBodyProperties,
      ),
    );
    const { reasoning_effort: _requested, ...rest } = body;
    return (effort ? { ...rest, reasoning_effort: effort } : rest) as T;
  }

  async responsesNonStream(
    body: ChatCompletionCreateParamsNonStreaming,
    signal: AbortSignal,
  ): Promise<Response> {
    const params = toResponsesParams({
      ...(this.withResponsesEffort(body) as ChatCompletionCreateParams),
      stream: false,
    });
    return (await this.openai.responses.create(params, {
      signal,
    })) as Response;
  }

  async *responsesStream(
    body: ChatCompletionCreateParamsStreaming,
    signal: AbortSignal,
  ): AsyncGenerator<ChatCompletionChunk> {
    const params = toResponsesParams({
      ...(this.withResponsesEffort(body) as ChatCompletionCreateParams),
      stream: true,
    });

    const state = createResponsesStreamState({
      model: body.model,
    });

    const stream = this.openai.responses.stream(params as any, {
      signal,
    });

    let sawOutput = false;
    let finished = false;
    for await (const event of stream as AsyncIterable<ResponseStreamEvent>) {
      if (
        event.type === "response.completed" ||
        event.type === "response.incomplete"
      ) {
        finished = true;
      }
      const chunk = fromResponsesChunk(state, event);
      if (chunk) {
        const choice = chunk.choices?.[0];
        if (choice?.finish_reason) finished = true;
        if (choice?.delta?.content || choice?.delta?.tool_calls?.length) {
          sawOutput = true;
        }
        yield chunk;
      }
    }
    if (sawOutput && !finished && !signal.aborted) {
      throw new Error(
        "The stream ended before the response was complete (no finish_reason).",
      );
    }
  }
}
