import {
  BedrockClient,
  GetFoundationModelAvailabilityCommand,
  GetUseCaseForModelAccessCommand,
  ListFoundationModelsCommand,
  ListInferenceProfilesCommand,
} from "@aws-sdk/client-bedrock";
import {
  BedrockRuntimeClient,
  ContentBlock,
  ContentBlockDelta,
  ContentBlockStart,
  ContentBlockStartEvent,
  ConversationRole,
  ConverseCommand,
  ConverseCommandOutput,
  ConverseStreamCommand,
  ConverseStreamCommandInput,
  ConverseStreamCommandOutput,
  ImageFormat,
  InvokeModelCommand,
  Message,
  ToolConfiguration,
  ToolUseBlock,
  ToolUseBlockDelta,
} from "@aws-sdk/client-bedrock-runtime";
import {
  ListServiceQuotasCommand,
  ServiceQuotasClient,
} from "@aws-sdk/client-service-quotas";
import { fromNodeProviderChain } from "@aws-sdk/credential-providers";
import { withToolDialect } from "@continuedev/config-yaml";
import { getTlsErrorHint } from "@continuedev/fetch";
import {
  bedrockModelAccessMessage,
  createTextToolRecovery,
  dialectToolsFromConverse,
  fillMissingToolResults,
  recoveredCallId,
  recoverFromText,
  repairConverseTurns,
  textBeforeToolResults,
  type RecoveredCall,
  type TextToolRecovery,
} from "@continuedev/openai-adapters";
import type { NodeHttpHandler } from "@smithy/node-http-handler";

import {
  bedrockRefusedField,
  converseRequestHasField,
  converseRequestWithoutField,
  type BedrockRefusableField,
} from "@continuedev/llm-info";
import type { CompletionOptions, RequestOptions, Usage } from "../../index.js";
import { ChatMessage, Chunk, LLMOptions, MessageContent } from "../../index.js";
import { CANCELLED_TOOL_CALL_MESSAGE } from "../../tools/constants.js";
import { safeParseToolCallArgs } from "../../tools/parseArgs.js";
import { renderChatMessage, stripImages } from "../../util/messageContent.js";
import { isTaskPlanBlockText } from "../../util/taskPlan.js";
import {
  probeToolDialect,
  type ToolDialectProbeResult,
} from "../../util/toolDialectProbe.js";
import { parseDataUrl } from "../../util/url.js";
import { DEFAULT_REASONING_TOKENS } from "../constants.js";
import { BaseLLM } from "../index.js";
import { bedrockSupportsTools } from "../toolSupport.js";
import { withResponseInfo } from "../utils/cacheStats.js";
import { createBedrockRequestHandler } from "./bedrockHttp.js";
import { unofferedToolCallNote } from "../unofferedToolCall.js";

import {
  modelCatalogDir,
  readModelCatalogSettings,
  type ModelCatalogSettings,
} from "../modelCatalogStore.js";
import { resolvePromptCacheTtl } from "./anthropicCache.js";
import { maxTokensAboveThinkingBudget } from "./anthropicThinking.js";
import {
  bedrockCatalogCacheKey,
  readBedrockCatalogCache,
  writeBedrockCatalogCache,
} from "./bedrockCatalogCache.js";
import {
  applyCrossRegionInference,
  applyModelAccess,
  bedrockCachePartsForModel,
  bedrockCachePointAfterTextOnly,
  bedrockCacheTtl,
  bedrockMinMaxTokens,
  BedrockModelAccess,
  BedrockModelOption,
  bedrockOmitUnsupportedInference,
  bedrockReasoningFields,
  bedrockRepairsStreamedToolInput,
  bedrockSamplingParams,
  bedrockStreamsToolInputCleanly,
  bedrockToolsNeedNonStreaming,
  bedrockUsageToUsage,
  buildModelCatalog,
  cleanReplyText,
  createThinkingTagSplitter,
  crossRegionFallbackModelId,
  flushDsmlHold,
  getBedrockErrorHint,
  holdBackDsmlMarker,
  inferenceProfileSuggestion,
  inferenceProfileWarning,
  isInvalidModelIdentifierError,
  isStreamingToolUseUnsupportedError,
  isUseCaseFormMissingError,
  leaksDsmlMarker,
  markAnthropicUseCaseNeeded,
  modelAccessFromAvailability,
  modelsNeedingAccessCheck,
  normalizeToolUseIds,
  repairStreamedToolInput,
  ThinkingSplit,
  ThinkingTagSplitter,
  ToolInputGate,
  toolSchemaKeys,
} from "./bedrockHelpers.js";
import {
  checkBedrockQuotas,
  credentialFingerprint,
  zeroQuotaWarning,
  type BedrockQuotaReport,
  type QuotaCheckTrigger,
} from "./bedrockQuotas.js";

/** The use-case lookup is advisory, so listing never waits on it for long. */
const USE_CASE_LOOKUP_TIMEOUT_MS = 2000;
/**
 * GetFoundationModelAvailability is one call per third-party model (about
 * 0.3 to 0.8 s each). A few run at once, and the whole pass stops at the
 * deadline; models not answered by then carry no access state.
 */
const ACCESS_LOOKUP_CONCURRENCY = 5;
const ACCESS_LOOKUP_DEADLINE_MS = 10000;

/**
 * Fields each model refused this process (the request-field policy,
 * plans/ROADMAP.md C58): left out of later requests. In memory only. Callers
 * that need stop sequences (autocomplete) also cut the output at the stop
 * tokens themselves, so a model that refuses them still completes.
 */
const refusedFieldsByModel = new Map<string, Set<BedrockRefusableField>>();

/** The request without the fields this model refused earlier in the process. */
function withoutRefusedFields(
  input: ConverseStreamCommandInput,
): ConverseStreamCommandInput {
  let request = input;
  for (const field of refusedFieldsByModel.get(input.modelId ?? "") ?? []) {
    request = converseRequestWithoutField(request, field);
  }
  return request;
}

function rememberRefusedField(
  modelId: string,
  field: BedrockRefusableField,
): void {
  const refused = refusedFieldsByModel.get(modelId) ?? new Set();
  refused.add(field);
  refusedFieldsByModel.set(modelId, refused);
}

/**
 * Prefixed model IDs (`us.qwen...`) that Bedrock refused as invalid in this
 * process because the model is only offered on demand. Requests for them go
 * out with the bare ID from then on.
 */
const modelsWithoutInferencePrefix = new Set<string>();

/**
 * Models that answered a ConverseStream request with tools with "This model
 * doesn't support tool use in streaming mode." in this process. Their
 * requests with tools go through Converse from then on, like the models in
 * bedrockToolsNeedNonStreaming.
 */
const modelsWithoutStreamingTools = new Set<string>();

/** Nova 2 returns this in place of its reasoning text; the tokens are billed. */
const NOVA_REDACTED_REASONING = "[REDACTED].";

/**
 * What the stream handler carries between chunks of one reply. DeepSeek V3.2
 * leaks a fragment of its tool-call markup at the end of the text before a
 * toolUse block, so text that could become it is held back until the block
 * ends (holdBackDsmlMarker); Nova Pro, Lite and Micro write their reasoning
 * as <thinking> tags in the text, which the splitter lifts into thinking
 * messages (ThinkingTagSplitter).
 */
interface StreamTextState {
  filterDsml: boolean;
  dsmlHold: string;
  thinkingTags?: ThinkingTagSplitter;
  isNova2: boolean;
  /**
   * The recovery stage, when one is asked for. It sits after the filters
   * above, as cleanReplyText comes before recoverFromText on the whole-message
   * path, so reasoning is never read as a call or shown as the answer.
   */
  recovery?: TextToolRecovery;
  recovered: RecoveredCall[];
  /**
   * The tool call id of each toolUse block, by `contentBlockIndex`. Bedrock
   * sends the id only with the block's start, so its input fragments are
   * stamped with it here; the GUI then matches each fragment to its own call
   * instead of to whichever call it saw last, which mixed parallel calls'
   * arguments and left a call with no id.
   */
  toolUseIds: Map<number, string>;
}

function streamTextState(
  model: string,
  recovery?: TextToolRecovery,
): StreamTextState {
  return {
    filterDsml: leaksDsmlMarker(model),
    dsmlHold: "",
    thinkingTags: createThinkingTagSplitter(model),
    isNova2: /nova-2-/i.test(model),
    recovery,
    recovered: [],
    toolUseIds: new Map(),
  };
}

/** What a recovery stage returned: calls are kept, text is shown. */
function* recoveryMessages(
  events: ReturnType<TextToolRecovery["end"]>,
  state: StreamTextState,
): Generator<ChatMessage> {
  for (const event of events) {
    if (event.type === "call") state.recovered.push(event.call);
    else yield { role: "assistant", content: event.text };
  }
  // Say when text starts being held and when it is judged, so the screen can
  // show that the reply is being read rather than stalled.
  const phase = state.recovery?.takeHoldSignal?.();
  if (phase) yield { role: "assistant", content: "", recoveryHold: phase };
}

/** Filtered answer text: shown, or given to the recovery stage when there is one. */
function* answerMessages(
  text: string,
  state: StreamTextState,
): Generator<ChatMessage> {
  if (!text) return;
  if (state.recovery) {
    yield* recoveryMessages(state.recovery.push(text), state);
  } else {
    yield { role: "assistant", content: text };
  }
}

function* thinkingSplitMessages(
  split: ThinkingSplit,
  state: StreamTextState,
): Generator<ChatMessage> {
  if (split.reasoning) {
    yield { role: "thinking", content: split.reasoning };
  }
  yield* answerMessages(split.content, state);
}

/** Text held back by the filters, released when a block or the message ends. */
function* flushHeldText(state: StreamTextState): Generator<ChatMessage> {
  if (state.dsmlHold) {
    const text = flushDsmlHold(state.dsmlHold);
    state.dsmlHold = "";
    yield* answerMessages(text, state);
  }
  if (state.thinkingTags) {
    yield* thinkingSplitMessages(state.thinkingTags.flush(), state);
  }
  if (state.recovery) yield* recoveryMessages(state.recovery.end(), state);
}

/** A call recovered from text, as the tool call message the stream would carry. */
function recoveredCallMessage(call: RecoveredCall, index: number): ChatMessage {
  return {
    role: "assistant",
    content: "",
    toolCalls: [
      {
        id: recoveredCallId(index),
        type: "function",
        function: {
          name: call.name,
          arguments: JSON.stringify(call.arguments),
        },
      },
    ],
  };
}

/** The messages for one content block delta: text, reasoning or tool input. */
function* deltaMessages(
  delta: ContentBlockDelta,
  state: StreamTextState,
  blockIndex?: number,
): Generator<ChatMessage> {
  if (delta.text) {
    let text = delta.text;
    if (state.filterDsml) {
      const split = holdBackDsmlMarker(state.dsmlHold + text);
      state.dsmlHold = split.hold;
      text = split.emit;
    }
    if (state.thinkingTags) {
      yield* thinkingSplitMessages(state.thinkingTags.push(text), state);
    } else {
      yield* answerMessages(text, state);
    }
    return;
  }
  const reasoning = delta.reasoningContent;
  if (reasoning?.redactedContent) {
    // Encrypted bytes; kept as base64, the form Anthropic's own API uses,
    // and decoded again in _convertMessages.
    yield {
      role: "thinking",
      content: "",
      redactedThinking: Buffer.from(reasoning.redactedContent).toString(
        "base64",
      ),
    };
    return;
  }
  if (reasoning?.text) {
    const redacted =
      state.isNova2 && reasoning.text === NOVA_REDACTED_REASONING;
    yield redacted
      ? { role: "thinking", content: "", redactedThinking: reasoning.text }
      : { role: "thinking", content: reasoning.text };
    return;
  }
  if (reasoning?.signature) {
    yield { role: "thinking", content: "", signature: reasoning.signature };
    return;
  }
  // A tool-call input fragment; the id came with the block start (see
  // StreamTextState.toolUseIds), the name only there
  const toolUse = delta.toolUse as
    (ToolUseBlockDelta & ToolUseBlock) | undefined;
  if (toolUse) {
    const id =
      toolUse.toolUseId ??
      (blockIndex === undefined ? undefined : state.toolUseIds.get(blockIndex));
    yield {
      role: "assistant",
      content: "",
      toolCalls: [
        {
          id,
          type: "function",
          function: { name: toolUse.name, arguments: toolUse.input },
        },
      ],
    };
  }
}

/** The tool call a content block start opens, with its id and name. */
function toolCallStartMessage(
  event: ContentBlockStartEvent | undefined,
): ChatMessage | undefined {
  const start = event?.start as ContentBlockStart | undefined;
  const toolUse = start?.toolUse as ToolUseBlock | undefined;
  if (!toolUse?.toolUseId || !toolUse?.name) return undefined;
  return {
    role: "assistant",
    content: "",
    toolCalls: [
      {
        id: toolUse.toolUseId,
        type: "function",
        function: { name: toolUse.name, arguments: "" },
      },
    ],
  };
}

interface ModelConfig {
  formatPayload: (text: string) => any;
  extractEmbeddings: (responseBody: any) => number[][];
}

/**
 * Interface for prompt caching metrics
 */
interface PromptCachingMetrics {
  cacheReadInputTokens: number;
  cacheWriteInputTokens: number;
}

class Bedrock extends BaseLLM {
  static providerName = "bedrock";
  static defaultOptions: Partial<LLMOptions> = {
    region: "us-east-1",
    model: "anthropic.claude-3-sonnet-20240229-v1:0",
    profile: "bedrock",
  };

  /**
   * Autocomplete's modelTimeout counts from the request. On Bedrock the first
   * token takes 0.5-1.1 s warm (Bedrock.tab.live.vitest.ts), and a multi-line
   * body ends by about 1.5 s, so the 150 ms default cut every suggestion to
   * one line and 1000 ms still cut multi-line bodies short.
   */
  providerAutocompleteDefaults = { modelTimeout: 2000 };

  private _promptCachingMetrics: PromptCachingMetrics = {
    cacheReadInputTokens: 0,
    cacheWriteInputTokens: 0,
  };

  public requestOptions: {
    region?: string;
    credentials?: any;
    headers?: Record<string, string>;
  };

  /** True when the user configured `profile` (vs. the built-in default). */
  private _profileExplicit: boolean;

  /**
   * The HTTP-level `requestOptions` from config (proxy, CA bundle, ...).
   * `this.requestOptions` is reused below for Bedrock-specific headers, so the
   * user's options are kept here.
   */
  private _httpRequestOptions: RequestOptions | undefined;
  private _requestHandlers = new Map<
    string,
    Promise<NodeHttpHandler | undefined>
  >();

  constructor(options: LLMOptions) {
    super(options);
    this._httpRequestOptions = options.requestOptions;
    this._profileExplicit = !!options.profile;
    if (!options.apiBase) {
      this.apiBase = `https://bedrock-runtime.${this.region ?? options.region}.amazonaws.com`;
    }

    this.requestOptions = {
      region: options.region,
      headers: {},
    };
  }

  /** Auth portion of an AWS SDK client config (shared by runtime and control-plane clients). */
  private async _clientAuth(): Promise<
    | {
        token: () => Promise<{ token: string }>;
        authSchemePreference: string[];
      }
    | {
        credentials: {
          accessKeyId: string;
          secretAccessKey: string;
          sessionToken?: string;
        };
      }
  > {
    const apiKey = this._resolveApiKey();
    if (apiKey) {
      // Bedrock API key authentication (bearer token)
      // Select bearer auth explicitly: otherwise the SDK may pick SigV4 and go looking for
      // AWS credentials (failing with "Could not load credentials") for key-only setups.
      return {
        token: async () => ({ token: apiKey }),
        authSchemePreference: ["httpBearerAuth"],
      };
    }
    // IAM credential authentication
    const credentials = await this._getCredentials();
    return {
      credentials: {
        accessKeyId: credentials.accessKeyId,
        secretAccessKey: credentials.secretAccessKey,
        sessionToken: credentials.sessionToken || undefined,
      },
    };
  }

  /** One handler (and connection pool) per endpoint, shared by all clients. */
  private _requestHandlerFor(
    endpoint: string,
  ): Promise<NodeHttpHandler | undefined> {
    let handler = this._requestHandlers.get(endpoint);
    if (!handler) {
      handler = createBedrockRequestHandler(endpoint, this._httpRequestOptions);
      this._requestHandlers.set(endpoint, handler);
    }
    return handler;
  }

  private async _getClient(): Promise<BedrockRuntimeClient> {
    const requestHandler = await this._requestHandlerFor(this.apiBase!);
    return new BedrockRuntimeClient({
      region: this.region,
      endpoint: this.apiBase,
      ...(requestHandler ? { requestHandler } : {}),
      ...(await this._clientAuth()),
      // A route with a fallback fails over rather than retrying (see
      // BaseLLM.failOverQuickly); otherwise the SDK's standard retries
      ...(this.failsOverQuickly ? { maxAttempts: 1 } : {}),
    });
  }

  /** Control-plane client (model/profile listing). Uses the regional default endpoint. */
  private async _getControlClient(): Promise<BedrockClient> {
    const requestHandler = await this._requestHandlerFor(
      `https://bedrock.${this.region}.amazonaws.com`,
    );
    return new BedrockClient({
      region: this.region,
      ...(requestHandler ? { requestHandler } : {}),
      ...(await this._clientAuth()),
    });
  }

  /**
   * List the models this account can use in `region`: on-demand models by ID,
   * and models that require it by inference profile ID. Third-party models
   * carry the account's access state, and Anthropic models are flagged when
   * the account has not filled out Anthropic's use-case form.
   *
   * The answer is cached for an hour per account and region (see
   * bedrockCatalogCache.ts); `refresh` lists again regardless.
   */
  async listAvailableModels(options?: {
    refresh?: boolean;
  }): Promise<BedrockModelOption[]> {
    const cacheKey = this._catalogCacheKey();
    if (!options?.refresh) {
      const cached = readBedrockCatalogCache(cacheKey);
      if (cached) return cached;
    }
    try {
      const client = await this._getControlClient();
      const useCaseMissing = this._isAnthropicUseCaseMissing(client);

      const models = await client.send(
        new ListFoundationModelsCommand({ byOutputModality: "TEXT" }),
      );

      const profiles: any[] = [];
      let nextToken: string | undefined;
      do {
        const page: any = await client.send(
          new ListInferenceProfilesCommand({ maxResults: 1000, nextToken }),
        );
        profiles.push(...(page.inferenceProfileSummaries ?? []));
        nextToken = page.nextToken;
      } while (nextToken);

      let catalog = buildModelCatalog(models.modelSummaries ?? [], profiles);
      catalog = applyModelAccess(
        catalog,
        await this._modelAccess(client, modelsNeedingAccessCheck(catalog)),
      );
      if (await useCaseMissing) catalog = markAnthropicUseCaseNeeded(catalog);
      writeBedrockCatalogCache(cacheKey, catalog);
      return catalog;
    } catch (e) {
      throw this._withHint(e);
    }
  }

  /** The catalog cache key for this account and region (no network call). */
  private _catalogCacheKey(): string {
    return bedrockCatalogCacheKey(
      {
        apiKey: this._resolveApiKey(),
        accessKeyId: this.accessKeyId,
        profile: this._profileExplicit ? this.profile : undefined,
      },
      this.region,
    );
  }

  /**
   * The catalog listed for this account and region within the last hour, or
   * undefined. Never calls Bedrock.
   */
  cachedCatalog(): BedrockModelOption[] | undefined {
    return readBedrockCatalogCache(this._catalogCacheKey());
  }

  /**
   * The account's per-minute inference quotas in this region, from Service
   * Quotas (`servicequotas:ListServiceQuotas`, optional), through a cache
   * under the model information setting. Uses the same credentials, region,
   * proxy and CA settings as the Bedrock client. Advisory: never throws,
   * gives up after five seconds, and a refusal is remembered for a day (see
   * bedrockQuotas.ts).
   */
  async checkQuotas(
    trigger: QuotaCheckTrigger,
    opts: {
      settings?: ModelCatalogSettings;
      dir?: string;
      listPage?: Parameters<typeof checkBedrockQuotas>[0]["listPage"];
      now?: () => number;
      timeoutMs?: number;
    } = {},
  ): Promise<BedrockQuotaReport> {
    const region = this.region ?? "us-east-1";
    let client: ServiceQuotasClient | undefined;
    // Resolved once: the fingerprint and the client use the same credentials
    let credentials: ReturnType<Bedrock["_getCredentials"]> | undefined;
    const getCredentials = () => (credentials ??= this._getCredentials());
    const listPage =
      opts.listPage ??
      (async (nextToken: string | undefined, signal: AbortSignal) => {
        client ??= await this._getQuotasClient(await getCredentials());
        return client.send(
          new ListServiceQuotasCommand({
            ServiceCode: "bedrock",
            MaxResults: 100,
            NextToken: nextToken,
          }),
          { abortSignal: signal },
        );
      });
    try {
      return await checkBedrockQuotas({
        key: this._catalogCacheKey(),
        region,
        trigger,
        settings: opts.settings ?? readModelCatalogSettings(),
        dir: opts.dir ?? modelCatalogDir(),
        apiKey: !!this._resolveApiKey(),
        credentials: async () =>
          credentialFingerprint((await getCredentials()).accessKeyId),
        listPage,
        now: opts.now,
        timeoutMs: opts.timeoutMs,
      });
    } catch {
      return { status: "skipped", region };
    } finally {
      client?.destroy();
    }
  }

  /**
   * The warning for a 0 tokens- or requests-per-minute quota on the route
   * this model's requests take, from a quota report; undefined otherwise.
   */
  zeroQuotaWarning(report: BedrockQuotaReport): string | undefined {
    if (!report.quotas || !this.model) return undefined;
    const effective = applyCrossRegionInference(
      this.model,
      this.crossRegionInference,
      this.region,
    );
    return zeroQuotaWarning(
      report.quotas,
      effective,
      report.region,
      this.title ?? this.model,
    );
  }

  /** Service Quotas client: IAM credentials only, one attempt, the user's network settings. */
  private async _getQuotasClient(credentials: {
    accessKeyId: string;
    secretAccessKey: string;
    sessionToken?: string;
  }): Promise<ServiceQuotasClient> {
    const region = this.region ?? "us-east-1";
    const requestHandler = await this._requestHandlerFor(
      `https://servicequotas.${region}.amazonaws.com`,
    );
    return new ServiceQuotasClient({
      region,
      ...(requestHandler ? { requestHandler } : {}),
      credentials: {
        accessKeyId: credentials.accessKeyId,
        secretAccessKey: credentials.secretAccessKey,
        sessionToken: credentials.sessionToken || undefined,
      },
      maxAttempts: 1,
    });
  }

  /**
   * A non-fatal config warning when `model` is a bare ID that the cached
   * catalog offers only through inference profiles and `crossRegionInference`
   * is unset: such a request fails with a ValidationException, so say so at
   * config load. Undefined when nothing is wrong or nothing is cached.
   */
  inferenceProfileWarning(): string | undefined {
    if (!this.model || this.crossRegionInference) return undefined;
    const catalog = this.cachedCatalog();
    if (!catalog) return undefined;
    const suggestion = inferenceProfileSuggestion(
      catalog,
      this.model,
      this.region,
    );
    return suggestion
      ? inferenceProfileWarning(this.model, this.region, suggestion)
      : undefined;
  }

  /**
   * The account's access state per base model ID, from
   * GetFoundationModelAvailability. Advisory like the use-case lookup: a
   * failed or late answer leaves that model without a state, and nothing here
   * rejects.
   */
  private async _modelAccess(
    client: BedrockClient,
    modelIds: string[],
  ): Promise<Map<string, BedrockModelAccess>> {
    const access = new Map<string, BedrockModelAccess>();
    if (modelIds.length === 0) return access;
    const abort = new AbortController();
    const deadline = setTimeout(() => abort.abort(), ACCESS_LOOKUP_DEADLINE_MS);
    const queue = [...modelIds];
    const worker = async () => {
      while (queue.length > 0 && !abort.signal.aborted) {
        const modelId = queue.shift()!;
        try {
          const availability: any = await client.send(
            new GetFoundationModelAvailabilityCommand({ modelId }),
            { abortSignal: abort.signal },
          );
          access.set(modelId, modelAccessFromAvailability(availability));
        } catch {
          // No state for this model.
        }
      }
    };
    try {
      await Promise.all(
        Array.from(
          { length: Math.min(ACCESS_LOOKUP_CONCURRENCY, modelIds.length) },
          worker,
        ),
      );
    } finally {
      clearTimeout(deadline);
    }
    return access;
  }

  /**
   * True only when Bedrock says the use-case form has not been filled out.
   * Bedrock lists Anthropic models as ACTIVE on such an account and then refuses
   * chat. Never rejects: an error, a timeout or a permission refusal is `false`,
   * so a failed lookup leaves the listing as it would otherwise be.
   */
  private async _isAnthropicUseCaseMissing(
    client: BedrockClient,
  ): Promise<boolean> {
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        client
          .send(new GetUseCaseForModelAccessCommand({}), {
            abortSignal: abort.signal,
          })
          .then(() => false, isUseCaseFormMissingError),
        new Promise<boolean>((resolve) => {
          timer = setTimeout(() => {
            abort.abort();
            resolve(false);
          }, USE_CASE_LOOKUP_TIMEOUT_MS);
        }),
      ]);
    } catch {
      return false;
    } finally {
      clearTimeout(timer);
    }
  }

  /** Extra Converse fields driven by config: service tier, latency mode, guardrails. */
  private _extraConverseFields(): Record<string, unknown> {
    return {
      ...(this.serviceTier ? { serviceTier: { type: this.serviceTier } } : {}),
      ...(this.latency ? { performanceConfig: { latency: this.latency } } : {}),
      ...(this.guardrailIdentifier
        ? {
            guardrailConfig: {
              guardrailIdentifier: this.guardrailIdentifier,
              guardrailVersion: this.guardrailVersion ?? "DRAFT",
            },
          }
        : {}),
    };
  }

  /**
   * The request body the recovery switch reads: the extra body properties
   * with this model's `toolDialect` applied (nothing changes without one).
   */
  private _recoveryBody(): Record<string, unknown> | undefined {
    return withToolDialect(
      this._httpRequestOptions?.extraBodyProperties,
      this.toolDialect,
    );
  }

  /**
   * The add-model wizard's tool-call probe: one Converse request offering a
   * made-up tool at temperature 0. The calls in the reply are never run.
   */
  async probeToolCalls(): Promise<ToolDialectProbeResult> {
    const modelId = applyCrossRegionInference(
      this.model,
      this.crossRegionInference,
      this.region,
    );
    const client = await this._getClient();
    return probeToolDialect(
      async (probe) => {
        const response = await client.send(
          new ConverseCommand({
            modelId,
            system: [{ text: probe.messages[0].content }],
            messages: [
              { role: "user", content: [{ text: probe.messages[1].content }] },
            ],
            toolConfig: {
              tools: probe.tools.map((t) => ({
                toolSpec: {
                  name: t.function.name,
                  description: t.function.description,
                  inputSchema: { json: t.function.parameters },
                },
              })),
              toolChoice: { auto: {} },
            },
            inferenceConfig: bedrockOmitUnsupportedInference(modelId, {
              temperature: probe.params.temperature,
              maxTokens: probe.params.max_tokens,
            }),
            ...this._extraConverseFields(),
          } as any),
        );
        const blocks = response.output?.message?.content ?? [];
        return {
          content: blocks
            .map((b) => ("text" in b ? (b.text ?? "") : ""))
            .join(""),
          toolCalls: blocks.flatMap((b, i) =>
            "toolUse" in b && b.toolUse
              ? [
                  {
                    id: b.toolUse.toolUseId ?? `call_${i}`,
                    name: b.toolUse.name ?? "",
                    arguments: JSON.stringify(b.toolUse.input ?? {}),
                  },
                ]
              : [],
          ),
        };
      },
      this.model,
      {
        surface: {
          query: { provider: "bedrock", api: "converse" },
          label: "Bedrock Converse",
        },
      },
    );
  }

  /** Send a tiny request to verify credentials, region and access to `model`. */
  async testModel(): Promise<{
    modelId: string;
    latencyMs: number;
    reply: string;
  }> {
    const modelId = applyCrossRegionInference(
      this.model,
      this.crossRegionInference,
      this.region,
    );
    const started = Date.now();
    try {
      const client = await this._getClient();
      const response = await client.send(
        new ConverseCommand({
          modelId,
          messages: [
            {
              role: "user",
              content: [{ text: "Reply with the single word: ok" }],
            },
          ],
          inferenceConfig: { maxTokens: 16 },
          ...this._extraConverseFields(),
        } as any),
      );
      const reply =
        response.output?.message?.content
          ?.map((b) => ("text" in b ? b.text : ""))
          .join("")
          .trim() ?? "";
      return { modelId, latencyMs: Date.now() - started, reply };
    } catch (e) {
      throw this._withHint(e);
    }
  }

  /**
   * `apiKey` wins; otherwise fall back to the AWS_BEARER_TOKEN_BEDROCK env var
   * (the same variable the AWS SDK/CLI use) unless the user chose IAM keys or
   * a named profile explicitly.
   */
  private _resolveApiKey(): string | undefined {
    if (this.apiKey) return this.apiKey;
    if ((this.accessKeyId && this.secretAccessKey) || this._profileExplicit) {
      return undefined;
    }
    return process.env.AWS_BEARER_TOKEN_BEDROCK || undefined;
  }

  protected async *_streamComplete(
    prompt: string,
    signal: AbortSignal,
    options: CompletionOptions,
  ): AsyncGenerator<string> {
    const messages = [{ role: "user" as const, content: prompt }];
    for await (const update of this._streamChat(messages, signal, options)) {
      // A completion is the answer only: reasoning (gpt-oss, thinking models)
      // would otherwise be pasted into the editor as code.
      if (update.role !== "assistant") continue;
      yield renderChatMessage(update);
    }
  }

  protected async *_streamChat(
    messages: ChatMessage[],
    signal: AbortSignal,
    options: CompletionOptions,
  ): AsyncGenerator<ChatMessage> {
    try {
      yield* this._streamChatInner(messages, signal, options);
    } catch (e) {
      const accessMessage = bedrockModelAccessMessage(
        e,
        applyCrossRegionInference(
          options.model,
          this.crossRegionInference,
          this.region,
        ),
      );
      if (accessMessage && e instanceof Error) {
        // The same error object, so route failover still sees its name.
        e.message = accessMessage;
        throw e;
      }
      throw this._withHint(e);
    }
  }

  /** Append an actionable hint (SSO login, model access, ...) to known AWS errors. */
  private _withHint(e: unknown): unknown {
    if (!(e instanceof Error)) return e;
    const hint =
      getTlsErrorHint(e) ??
      getBedrockErrorHint(e, {
        profile: this._profileExplicit ? this.profile : undefined,
        region: this.region,
        apiKey: !!this._resolveApiKey(),
      });
    if (hint && !e.message.includes(hint)) {
      e.message = `${e.message}\n\n${hint}`;
    }
    return e;
  }

  /**
   * Sends a ConverseStream request, with two kinds of retry, both remembered
   * so later requests skip the failing attempt. A model that refuses an
   * optional field that only changes cost (`stopSequences`, a `cachePoint`;
   * the request-field policy, plans/ROADMAP.md C58) is sent the request once
   * more without it, and fields that change the answer are never dropped. A
   * prefixed model ID that Bedrock does not know is retried once as
   * `fallbackModelId` (the bare ID, when the prefix came from
   * `crossRegionInference: auto`). Both can apply to one model (Qwen refuses
   * the prefix and then the stops).
   */
  private _sendConverseStream(
    client: BedrockRuntimeClient,
    input: ConverseStreamCommandInput,
    signal: AbortSignal,
    fallbackModelId?: string,
  ): Promise<ConverseStreamCommandOutput> {
    return this._sendWithRetries(
      input,
      fallbackModelId,
      async (request) =>
        (await client.send(new ConverseStreamCommand(request), {
          abortSignal: signal,
        })) as ConverseStreamCommandOutput,
    );
  }

  /** Converse (no stream), with the same retries as _sendConverseStream. */
  private _sendConverse(
    client: BedrockRuntimeClient,
    input: ConverseStreamCommandInput,
    signal: AbortSignal,
    fallbackModelId?: string,
  ): Promise<ConverseCommandOutput> {
    return this._sendWithRetries(
      input,
      fallbackModelId,
      async (request) =>
        (await client.send(new ConverseCommand(request), {
          abortSignal: signal,
        })) as ConverseCommandOutput,
    );
  }

  private async _sendWithRetries<T>(
    input: ConverseStreamCommandInput,
    fallbackModelId: string | undefined,
    send: (request: ConverseStreamCommandInput) => Promise<T>,
  ): Promise<T> {
    if (fallbackModelId && modelsWithoutInferencePrefix.has(input.modelId!)) {
      input.modelId = fallbackModelId;
    }
    let request = withoutRefusedFields(input);

    let retriedPrefix = false;
    for (;;) {
      try {
        return await send(request);
      } catch (e) {
        // Once per field: the resent request no longer carries it, so the
        // same refusal again is thrown.
        const field = bedrockRefusedField(e);
        if (field && converseRequestHasField(request, field)) {
          rememberRefusedField(request.modelId ?? "", field);
          request = converseRequestWithoutField(request, field);
          continue;
        }
        if (
          !retriedPrefix &&
          fallbackModelId &&
          request.modelId !== fallbackModelId &&
          isInvalidModelIdentifierError(e)
        ) {
          retriedPrefix = true;
          modelsWithoutInferencePrefix.add(request.modelId!);
          input.modelId = fallbackModelId;
          request = withoutRefusedFields({
            ...request,
            modelId: fallbackModelId,
          });
          continue;
        }
        throw e;
      }
    }
  }

  private async *_streamChatInner(
    messages: ChatMessage[],
    signal: AbortSignal,
    options: CompletionOptions,
  ): AsyncGenerator<ChatMessage> {
    const client = await this._getClient();

    let config_headers =
      this.requestOptions && this.requestOptions.headers
        ? this.requestOptions.headers
        : {};
    // AWS SigV4 requires strict canonicalization of headers.
    // DO NOT USE "_" in your header name. It will return an error like below.
    // "The request signature we calculated does not match the signature you provided."

    client.middlewareStack.add(
      (next) => async (args: any) => {
        args.request.headers = {
          ...args.request.headers,
          ...config_headers,
        };
        return next(args);
      },
      {
        step: "build",
      },
    );

    const input = this._generateConverseInput(messages, {
      ...options,
      stream: true,
    });
    const fallbackModelId = crossRegionFallbackModelId(
      options.model,
      this.crossRegionInference,
      this.region,
    );

    // Reset cache metrics for new request
    this._promptCachingMetrics = {
      cacheReadInputTokens: 0,
      cacheWriteInputTokens: 0,
    };

    // Tools go through Converse for models that cannot stream them, and for
    // a model that refused them in streaming mode earlier in this process.
    if (
      input.toolConfig &&
      (bedrockToolsNeedNonStreaming(options.model) ||
        modelsWithoutStreamingTools.has(options.model))
    ) {
      yield* this._converseWholeMessage(client, input, signal, fallbackModelId);
      return;
    }

    let response: ConverseStreamCommandOutput;
    try {
      response = await this._sendConverseStream(
        client,
        input,
        signal,
        fallbackModelId,
      );
    } catch (e) {
      // Llama 4's refusal: retried once through Converse and remembered
      if (!input.toolConfig || !isStreamingToolUseUnsupportedError(e)) throw e;
      modelsWithoutStreamingTools.add(options.model);
      yield* this._converseWholeMessage(client, input, signal, fallbackModelId);
      return;
    }

    if (!response?.stream) {
      throw new Error("No stream received from Bedrock API");
    }

    try {
      let usage: Usage | undefined;
      let stopReason: string | undefined;
      let latencyMs: number | undefined;
      let serviceTier: string | undefined;
      // Off unless asked for (the CONTINUE_RECOVER_TEXT_TOOL_CALLS variable or
      // extraBodyProperties.x_continue_recover_text_tool_calls): calls the
      // model wrote as text are held until the reply ends and made only when
      // it made no toolUse of its own. The parsers live in openai-adapters.
      const recovery = createTextToolRecovery(
        options.model,
        dialectToolsFromConverse(input.toolConfig),
        this._recoveryBody(),
      );
      const state = streamTextState(options.model, recovery);
      let sawToolUse = false;
      let sawOutput = false;
      let sawMessageStop = false;
      // A toolUse block is held until its input is known to parse (see
      // ToolInputGate): a model that streams it broken is retried once
      // through Converse, before any of it has reached the caller.
      // With CONTINUE_BEDROCK_REPAIR_STREAMED_TOOL_INPUT=1, input that can be
      // repaired without inventing a value is released instead (see
      // repairStreamedToolInput); the rest is retried as before.
      let toolName: string | undefined;
      const gate = new ToolInputGate<ChatMessage>(
        !bedrockStreamsToolInputCleanly(options.model),
        bedrockRepairsStreamedToolInput(options.model)
          ? {
              input: (text) =>
                repairStreamedToolInput(text, {
                  allowedKeys: toolSchemaKeys(
                    input.toolConfig?.tools,
                    toolName,
                  ),
                }),
              fragment: (text) => ({
                role: "assistant",
                content: "",
                toolCalls: [
                  {
                    type: "function",
                    function: { name: undefined, arguments: text },
                  },
                ],
              }),
            }
          : undefined,
      );
      for await (const chunk of response.stream) {
        if (chunk.contentBlockStart?.start?.toolUse) {
          const retry = yield* this._settleToolCall(gate, options.model);
          if (retry) {
            yield* this._converseWholeMessage(
              client,
              input,
              signal,
              fallbackModelId,
            );
            return;
          }
        }
        if (chunk.metadata?.usage) {
          usage = bedrockUsageToUsage(chunk.metadata.usage);
        }
        if (chunk.metadata?.metrics?.latencyMs !== undefined) {
          latencyMs = chunk.metadata.metrics.latencyMs;
        }
        if (chunk.metadata?.serviceTier?.type) {
          serviceTier = chunk.metadata.serviceTier.type;
        }
        sawMessageStop = sawMessageStop || !!chunk.messageStop;
        stopReason = chunk.messageStop?.stopReason ?? stopReason;
        if (chunk.contentBlockStop || chunk.messageStop) {
          for (const held of flushHeldText(state)) {
            gate.noteOutput();
            yield held;
          }
          const retry = yield* this._settleToolCall(gate, options.model);
          if (retry) {
            yield* this._converseWholeMessage(
              client,
              input,
              signal,
              fallbackModelId,
            );
            return;
          }
        }
        if (chunk.contentBlockDelta?.delta) {
          const delta = chunk.contentBlockDelta.delta;
          for (const message of deltaMessages(
            delta,
            state,
            chunk.contentBlockDelta.contentBlockIndex,
          )) {
            if (delta.toolUse && gate.holding) {
              gate.add(message, delta.toolUse.input);
              continue;
            }
            gate.noteOutput();
            sawOutput = true;
            yield message;
          }
          continue;
        }
        const started = toolCallStartMessage(chunk.contentBlockStart);
        if (started) {
          sawToolUse = true;
          const startedCall =
            started.role === "assistant" ? started.toolCalls?.[0] : undefined;
          toolName = startedCall?.function?.name;
          const blockIndex = chunk.contentBlockStart?.contentBlockIndex;
          if (blockIndex !== undefined && startedCall?.id) {
            state.toolUseIds.set(blockIndex, startedCall.id);
          }
          yield* gate.open(started);
        }
      }
      if (yield* this._settleToolCall(gate, options.model)) {
        yield* this._converseWholeMessage(
          client,
          input,
          signal,
          fallbackModelId,
        );
        return;
      }
      if (!sawToolUse) {
        for (const [index, call] of state.recovered.entries()) {
          yield recoveredCallMessage(call, index);
        }
      }
      if (usage) {
        // The metadata event arrives after the content; BaseLLM picks the
        // usage up from the last assistant chunk that carries it.
        yield {
          role: "assistant",
          content: "",
          usage: withResponseInfo(usage, {
            stopReason,
            latencyMs,
            requestId: response.$metadata?.requestId,
            serviceTier,
            // Set by the send: the bare ID when `auto` fell back to it
            sentModelId: input.modelId,
          }),
        };
      }
      throwIfBedrockCutOff(sawOutput, sawMessageStop, signal.aborted);
    } catch (error: unknown) {
      // Clean up state and let the original error bubble up for retry handling
      throw error;
    }
  }

  /**
   * Ends the toolUse block held in the gate: yields it when its input parses.
   * When it does not, the model is remembered as one whose tool input must not
   * be streamed, and the result says whether the turn is to be retried through
   * Converse (nothing has gone out that a retry would repeat). Otherwise the
   * block is yielded as streamed, since text or an earlier call went out.
   */
  private *_settleToolCall(
    gate: ToolInputGate<ChatMessage>,
    model: string,
  ): Generator<ChatMessage, boolean> {
    const closed = gate.close();
    if (closed.broken) {
      modelsWithoutStreamingTools.add(model);
      console.debug(
        `Bedrock: ${model} streamed tool input that is not JSON; ${
          closed.retry ? "retrying through Converse" : "too late to retry"
        }`,
      );
    }
    yield* closed.parts;
    return closed.retry;
  }

  /**
   * A request with tools to a model that cannot stream them
   * (bedrockToolsNeedNonStreaming): sent through Converse, and the whole
   * reply yielded as the messages the stream would have produced: text,
   * reasoning, each toolUse block as a complete tool call, then the usage with
   * the stop reason.
   */
  private async *_converseWholeMessage(
    client: BedrockRuntimeClient,
    input: ConverseStreamCommandInput,
    signal: AbortSignal,
    fallbackModelId: string | undefined,
  ): AsyncGenerator<ChatMessage> {
    const response = await this._sendConverse(
      client,
      input,
      signal,
      fallbackModelId,
    );
    const isNova2 = /nova-2-/i.test(input.modelId ?? "");
    const recovered: RecoveredCall[] = [];
    let sawToolUse = false;
    for (const block of response.output?.message?.content ?? []) {
      // The same filters the stream applies: DeepSeek's DSML fragment is
      // dropped and reasoning tags are lifted out of the answer.
      const cleaned = block.text
        ? cleanReplyText(input.modelId ?? "", block.text)
        : undefined;
      const found = cleaned
        ? recoverFromText(
            input.modelId ?? "",
            cleaned.content,
            dialectToolsFromConverse(input.toolConfig),
            this._recoveryBody(),
          )
        : undefined;
      if (cleaned && found) {
        if (cleaned.reasoning) {
          yield { role: "thinking", content: cleaned.reasoning };
        }
        recovered.push(...found.calls);
        if (found.text) yield { role: "assistant", content: found.text };
      } else if (block.reasoningContent) {
        const { reasoningText, redactedContent } = block.reasoningContent;
        if (redactedContent) {
          yield {
            role: "thinking",
            content: "",
            redactedThinking: Buffer.from(redactedContent).toString("base64"),
          };
        } else if (reasoningText?.text) {
          if (isNova2 && reasoningText.text === NOVA_REDACTED_REASONING) {
            yield {
              role: "thinking",
              content: "",
              redactedThinking: reasoningText.text,
            };
          } else {
            yield { role: "thinking", content: reasoningText.text };
          }
          if (reasoningText.signature) {
            yield {
              role: "thinking",
              content: "",
              signature: reasoningText.signature,
            };
          }
        }
      } else if (block.toolUse?.toolUseId && block.toolUse.name) {
        sawToolUse = true;
        yield {
          role: "assistant",
          content: "",
          toolCalls: [
            {
              id: block.toolUse.toolUseId,
              type: "function",
              function: {
                name: block.toolUse.name,
                arguments: JSON.stringify(block.toolUse.input ?? {}),
              },
            },
          ],
        };
      }
    }
    if (!sawToolUse) {
      for (const [index, call] of recovered.entries()) {
        yield recoveredCallMessage(call, index);
      }
    }
    if (response.usage) {
      yield {
        role: "assistant",
        content: "",
        usage: withResponseInfo(bedrockUsageToUsage(response.usage), {
          stopReason: response.stopReason,
          latencyMs: response.metrics?.latencyMs,
          requestId: response.$metadata?.requestId,
          serviceTier: response.serviceTier?.type,
          sentModelId: input.modelId,
        }),
      };
    }
  }

  /**
   * Generates the input payload for the Bedrock Converse API
   * @param messages - Array of chat messages
   * @param options - Completion options
   * @returns Formatted input payload for the API
   */
  private _generateConverseInput(
    messages: ChatMessage[],
    options: CompletionOptions,
  ): any {
    const systemMessage = stripImages(
      messages.find((m) => m.role === "system")?.content ?? "",
    );

    // Prompt and system message caching settings. `options` already includes the
    // model's configured default, so an explicit `promptCaching: false` (for
    // example from the toolbar) wins over `cacheBehavior`.
    //
    // Cache points go only where the model accepts them: Claude takes them on
    // the tools, the system prompt and the messages; Nova on the system prompt
    // and the messages only; GPT and Grok cache by themselves and reject a
    // request that carries a cachePoint field anywhere (checked live), so a
    // model config with `promptCaching: true` must not reach them. See
    // `bedrockCachePointFields`.
    const parts = bedrockCachePartsForModel(
      options.model,
      options.promptCaching,
      this.cacheBehavior,
      !!systemMessage,
      options.promptCacheSystemOnly,
    );
    const cacheTtl = bedrockCacheTtl(
      options.model,
      resolvePromptCacheTtl(options.promptCacheTtl, this.cacheBehavior?.ttl),
    );
    const cachePoint = {
      cachePoint: {
        type: "default" as const,
        ...(cacheTtl ? { ttl: cacheTtl } : {}),
      },
    };
    const enablePromptCaching =
      parts.tools || parts.system || parts.conversation;

    if (enablePromptCaching) {
      this.requestOptions.headers = {
        ...this.requestOptions.headers,
        "x-amzn-bedrock-enablepromptcaching": "true",
      };
    }

    // First get tools
    const supportsTools =
      (this.capabilities?.tools ||
        bedrockSupportsTools(
          options.model,
          this.toolDialect,
          this._httpRequestOptions?.extraBodyProperties,
        )) ??
      false;

    let toolConfig: undefined | ToolConfiguration = undefined;
    const availableTools = new Set<string>();
    if (supportsTools && options.tools && options.tools.length > 0) {
      toolConfig = {
        tools: options.tools.map((tool) => ({
          toolSpec: {
            name: tool.function.name,
            description: tool.function.description,
            inputSchema: {
              json: tool.function.parameters,
            },
          },
        })),
        // Without it Llama 3.3 writes the call as plain JSON text; every
        // tool-capable family accepts it (checked live, 2026-11-08).
        toolChoice: { auto: {} },
      } as ToolConfiguration;
      const shouldCacheToolsConfig = parts.tools;
      if (shouldCacheToolsConfig) {
        toolConfig.tools!.push(cachePoint);
      }
      options.tools.forEach((tool) => {
        availableTools.add(tool.function.name);
      });
    }

    // The person's text goes ahead of the tool results for the models that
    // end their turn with nothing otherwise (textBeforeToolResults)
    const convertedMessages = textBeforeToolResults(
      normalizeToolUseIds(
        fillMissingToolResults(
          this._convertMessages(
            messages,
            availableTools,
            {
              conversation: parts.conversation,
              ttl: cacheTtl,
              afterTextOnly: bedrockCachePointAfterTextOnly(options.model),
            },
            options.model,
          ),
          CANCELLED_TOOL_CALL_MESSAGE,
        ),
        options.model,
      ),
      options.model,
    );

    // The reasoning switch differs per family (see bedrockReasoningFields);
    // Claude's sampling fields depend on whether thinking is on.
    const reasoningRequest = bedrockReasoningFields(
      options.model,
      options.reasoning,
      options.reasoningBudgetTokens ?? DEFAULT_REASONING_TOKENS,
    );
    const sampling = bedrockSamplingParams(
      options.model,
      options.temperature,
      options.topP,
      !!options.reasoning,
      options.omitSampling,
    );
    const outputCap = bedrockMinMaxTokens(options.model, options.maxTokens);
    const maxTokens =
      reasoningRequest.omitMaxTokens || outputCap === undefined
        ? undefined
        : maxTokensAboveThinkingBudget(
            outputCap,
            reasoningRequest.additionalModelRequestFields as {
              thinking?: unknown;
            },
            options.maxTokensCeiling,
          );

    return {
      modelId: applyCrossRegionInference(
        options.model,
        this.crossRegionInference,
        this.region,
      ),
      system: systemMessage
        ? parts.system
          ? [{ text: systemMessage }, cachePoint]
          : [{ text: systemMessage }]
        : undefined,
      toolConfig: toolConfig,
      messages: convertedMessages,
      inferenceConfig: bedrockOmitUnsupportedInference(options.model, {
        maxTokens,
        temperature: sampling.temperature,
        topP: sampling.topP,
        // TODO: The current approach selects the first 4 items from the list to comply with Bedrock's requirement
        // of having at most 4 stop sequences, as per the AWS documentation:
        // https://docs.aws.amazon.com/bedrock/latest/APIReference/API_agent_InferenceConfiguration.html
        // However, it might be better to implement a strategy that dynamically selects the most appropriate stop sequences
        // based on the context.
        // TODO: Additionally, consider implementing a global exception handler for the providers to give users clearer feedback.
        // For example, differentiate between client-side errors (4XX status codes) and server-side issues (5XX status codes),
        // providing meaningful error messages to improve the user experience.
        stopSequences: options.stop
          ?.filter((stop) => stop.trim() !== "")
          .slice(0, 4),
      }),
      ...this._extraConverseFields(),
      additionalModelRequestFields: {
        ...reasoningRequest.additionalModelRequestFields,
        anthropic_beta: options.model.includes("claude")
          ? ["fine-grained-tool-streaming-2025-05-14"]
          : undefined,
      },
    };
  }

  /*
    Converts the messages to the format expected by the Bedrock API.
    
    */
  private _convertMessages(
    messages: ChatMessage[],
    availableTools: Set<string>,
    cache?: { conversation: boolean; ttl?: "1h"; afterTextOnly?: boolean },
    modelId: string = this.model,
  ): Message[] {
    const replaysRedactedThinking = /claude/i.test(modelId);
    // Claude refuses a thinking block without its signature
    const requiresSignedThinking = replaysRedactedThinking;
    let currentRole: "user" | "assistant" = "user";
    let currentBlocks: ContentBlock[] = [];

    const converted: Message[] = [];
    // A turn that converts to nothing is left out here and the turns around
    // it are joined by repairConverseTurns below
    const pushCurrentMessage = () => {
      if (currentBlocks.length > 0) {
        converted.push({
          role: currentRole,
          content: currentBlocks,
        });
      }
      currentBlocks = [];
    };

    const nonSystemMessages = messages.filter((m) => m.role !== "system");
    const hasAddedToolCallIds = new Set<string>();

    for (let idx = 0; idx < nonSystemMessages.length; idx++) {
      const message = nonSystemMessages[idx];

      if (message.role === "user" || message.role === "tool") {
        // Detect conversational turn change
        if (currentRole !== ConversationRole.USER) {
          pushCurrentMessage();
          currentRole = ConversationRole.USER;
        }

        // USER messages:
        // Non-empty user message content is converted to "text" and "image" blocks
        // If ANY user message part is cached, we add a single cache point block when we push the message
        if (message.role === "user") {
          const trimmedContent =
            typeof message.content === "string"
              ? message.content.trim()
              : message.content;
          if (trimmedContent) {
            currentBlocks.push(
              ...this._convertMessageContentToBlocks(trimmedContent),
            );
          }
        }
        // TOOL messages:
        // Tool messages are represented by "toolResult" blocks
        // toolResult blocks must follow valid toolUse blocks (which also verifies that the tool name is present in toolConfig)
        // If it doesn't, we convert it to a text block
        else if (message.role === "tool") {
          const trimmedContent = message.content.trim() || "No tool output";
          if (hasAddedToolCallIds.has(message.toolCallId)) {
            currentBlocks.push({
              toolResult: {
                toolUseId: message.toolCallId,
                content: [
                  {
                    text: trimmedContent,
                  },
                ],
              },
            });
          } else {
            currentBlocks.push({
              text: `Tool call output for Tool Call ID ${message.toolCallId}:\n\n${trimmedContent}`,
            });
          }
        }
      } else if (message.role === "assistant" || message.role === "thinking") {
        // Detect conversational turn change
        if (currentRole !== ConversationRole.ASSISTANT) {
          pushCurrentMessage();
          currentRole = ConversationRole.ASSISTANT;
        }

        // ASSISTANT messages:
        // Non-empty assistant message content is converted to "text" and "image" blocks
        if (message.role === "assistant") {
          const trimmedContent =
            typeof message.content === "string"
              ? message.content.trim()
              : message.content;
          if (trimmedContent) {
            currentBlocks.push(
              ...this._convertMessageContentToBlocks(trimmedContent),
            );
          }
          // TOOL CALLS:
          // Tool calls are represented by "toolUse" blocks
          // Each tool call must have an id and a function name
          // The function name must match one of the available tools
          // Otherwise, we will convert it to a text block (e.g. Chat mode will pass no tools)
          if (message.toolCalls) {
            for (const toolCall of message.toolCalls) {
              if (toolCall.id && toolCall.function?.name) {
                if (availableTools.has(toolCall.function.name)) {
                  currentBlocks.push({
                    toolUse: {
                      toolUseId: toolCall.id,
                      name: toolCall.function.name,
                      input: safeParseToolCallArgs(toolCall),
                    },
                  });
                  hasAddedToolCallIds.add(toolCall.id);
                } else {
                  const toolCallText = unofferedToolCallNote(
                    toolCall.function.name,
                    toolCall.function?.arguments,
                  );
                  currentBlocks.push({
                    text: toolCallText,
                  });
                }
              } else {
                console.warn(
                  `Bedrock: tool call missing id or name, skipping tool call: ${JSON.stringify(toolCall)}`,
                );
                continue;
              }
            }
          }
        } else if (message.role === "thinking") {
          // THINKING:
          // Thinking messages are represented by "reasoningContent" blocks which can have redacted content or reasoning content
          if (message.redactedThinking) {
            // Claude's encrypted bytes, base64 in the message (as the
            // streaming side and Anthropic's own API keep them), go back as
            // redactedContent. Nova 2's "[REDACTED]." placeholder carries
            // nothing to replay.
            if (!replaysRedactedThinking) continue;
            const block: ContentBlock.ReasoningContentMember = {
              reasoningContent: {
                redactedContent: new Uint8Array(
                  Buffer.from(message.redactedThinking, "base64"),
                ),
              },
            };
            currentBlocks.push(block);
          } else {
            // Claude checks a thinking block's signature: one without (the
            // reply was stopped or cut off before its signature arrived, or
            // the thinking came from a model that does not sign, before a
            // switch) fails the whole request, "messages.N.content.0.thinking.
            // signature: Field required". Left out, the request is accepted,
            // in a past turn and in the current tool-use turn alike (measured
            // on Bedrock with Claude Haiku 4.5, 2026-11-14).
            // The Anthropic provider drops these the same way. Other families
            // do not sign their reasoning and take it back as it is.
            if (!message.signature && requiresSignedThinking) continue;
            const block: ContentBlock.ReasoningContentMember = {
              reasoningContent: {
                reasoningText: {
                  text: (message.content as string) || "",
                  ...(message.signature
                    ? { signature: message.signature }
                    : {}),
                },
              },
            };
            currentBlocks.push(block);
          }
        }
      }
    }
    if (currentBlocks.length > 0) {
      pushCurrentMessage();
    }

    // An assistant reply stopped or failed before any text, reasoning this
    // model can't take back, a tool call without an id: any of them leaves an
    // empty turn, and Converse refuses two user or two assistant messages in
    // a row
    const repaired = repairConverseTurns(converted);

    // If caching is enabled, we add cache_control parameter to the last two user messages
    // The second-to-last because it retrieves potentially already cached contents,
    // The last one because we want it cached for later retrieval.
    // See: https://docs.aws.amazon.com/bedrock/latest/userguide/prompt-caching.html
    // Callers that do not pass `cache` (tests) get the settings configured on the model.
    const cacheConversation =
      cache?.conversation ??
      !!(
        this.cacheBehavior?.cacheConversation ||
        this.completionOptions.promptCaching
      );
    if (cacheConversation) {
      this._addCachingToLastTwoUserMessages(
        repaired,
        cache?.ttl,
        cache?.afterTextOnly ?? bedrockCachePointAfterTextOnly(modelId),
      );
    }

    return repaired;
  }

  /**
   * Put cache points on the last two user messages.
   *
   * No per-process marker goes into the prompt. One used to (a random
   * `<!-- SID: ... -->` on the first user message, from continuedev/continue
   * #5035, meant to keep users of one AWS account from sharing cache
   * entries), but a cache hit needs the identical prefix and yields nothing
   * but a cheaper request, so the marker bought no isolation and made every
   * resumed or forked session rewrite its whole history at the cache-write
   * price instead of reading it (measured 2026-11-08).
   *
   * The task list block (core/util/taskPlan.ts) is the last text of the last
   * user message and changes between requests, so the cache point goes before
   * it: the next request, which no longer has the block there, then starts
   * with exactly the bytes this one cached.
   *
   * With `afterTextOnly` (Nova) a cache point goes right after the last text
   * block of a user message, and a user message with no text block (tool
   * results only) gets none: Nova refuses a cachePoint next to a toolResult
   * ("extraneous key [cachePoint]"). Claude takes it after a toolResult.
   */
  private _addCachingToLastTwoUserMessages(
    converted: Message[],
    ttl?: "1h",
    afterTextOnly = false,
  ) {
    const cachePoint = () => ({
      cachePoint: { type: "default" as const, ...(ttl ? { ttl } : {}) },
    });
    let numCached = 0;
    for (let i = converted.length - 1; i >= 0 && numCached < 2; i--) {
      const message = converted[i];
      if (message.role !== "user") continue;
      const content = message.content ?? [];
      if (afterTextOnly) {
        // The last text block that is not the task list (no findLastIndex:
        // the extension builds target an older lib)
        let at = -1;
        for (let j = content.length - 1; j >= 0; j--) {
          const text = content[j].text;
          if (text !== undefined && !isTaskPlanBlockText(text)) {
            at = j;
            break;
          }
        }
        if (at === -1) continue;
        content.splice(at + 1, 0, cachePoint());
      } else {
        const last = content[content.length - 1];
        if (content.length > 1 && isTaskPlanBlockText(last?.text)) {
          content.splice(content.length - 1, 0, cachePoint());
        } else {
          content.push(cachePoint());
        }
      }
      numCached++;
    }
  }

  // Converts Continue message content (string/parts) to Bedrock ContentBlock format.
  // Unsupported/problematic image formats are skipped with a warning.
  private _convertMessageContentToBlocks(
    content: MessageContent,
  ): ContentBlock[] {
    const blocks: ContentBlock[] = [];
    if (typeof content === "string") {
      blocks.push({ text: content });
    } else {
      for (const part of content) {
        if (part.type === "text") {
          blocks.push({ text: part.text });
        } else if (part.type === "imageUrl" && part.imageUrl) {
          const parsed = parseDataUrl(part.imageUrl.url);
          if (parsed) {
            const { mimeType, base64Data } = parsed;
            const format = mimeType.split("/")[1]?.split(";")[0] || "jpeg";
            if (
              format === ImageFormat.JPEG ||
              format === ImageFormat.PNG ||
              format === ImageFormat.WEBP ||
              format === ImageFormat.GIF
            ) {
              blocks.push({
                image: {
                  format,
                  source: {
                    bytes: Uint8Array.from(Buffer.from(base64Data, "base64")),
                  },
                },
              });
            } else {
              console.warn(
                `Bedrock: skipping unsupported image part format: ${format}`,
                part,
              );
            }
          } else {
            console.warn("Bedrock: failed to process image part", part);
          }
        }
      }
    }
    return blocks;
  }

  /** Seam over the AWS SDK credential chain (overridden in tests). */
  // The return type is spelled through fromNodeProviderChain rather than
  // AwsCredentialIdentity: inferring it makes tsc (TS2742) try to name the
  // @smithy/types copy nested under @aws-sdk/client-bedrock when a dependency
  // bump leaves one, and @smithy/types is not a direct dependency of core.
  protected async _credentialChain(
    profile: string | undefined,
  ): Promise<Awaited<ReturnType<ReturnType<typeof fromNodeProviderChain>>>> {
    return fromNodeProviderChain(await this._credentialChainInit(profile))();
  }

  protected async _credentialChainInit(profile: string | undefined) {
    // The SSO, SSO-OIDC, STS AssumeRole and web-identity providers build their
    // own clients with the SDK's default HTTP handler, which ignores the proxy
    // and CA settings. `clientConfig` is passed to those clients
    // (FromIniInit/FromSSOInit/FromTokenFileInit in @aws-sdk/credential-provider-*),
    // so the same handler as the runtime client applies. Undefined (SDK default)
    // unless a proxy, CA, the OS store or verifySsl:false is in play. One handler
    // for the regional STS endpoint serves all of them, so a NO_PROXY entry for
    // one AWS host applies to all.
    const requestHandler = await this._requestHandlerFor(
      `https://sts.${this.region ?? "us-east-1"}.amazonaws.com`,
    );
    return {
      profile,
      ignoreCache: true,
      ...(requestHandler ? { clientConfig: { requestHandler } } : {}),
    };
  }

  private async _getCredentials() {
    if (this.accessKeyId && this.secretAccessKey) {
      return {
        accessKeyId: this.accessKeyId,
        secretAccessKey: this.secretAccessKey,
        ...(this.sessionToken ? { sessionToken: this.sessionToken } : {}),
      };
    }

    try {
      if (this._profileExplicit) {
        // The user asked for this profile: don't silently use another one.
        return await this._credentialChain(this.profile);
      }

      // Nothing configured. Keep honouring the historical "bedrock" profile if
      // it exists, then fall back to the standard AWS chain (env vars,
      // [default] profile, SSO, container/instance roles, ...).
      try {
        return await this._credentialChain("bedrock");
      } catch {
        return await this._credentialChain(undefined);
      }
    } catch (e) {
      throw this._withHint(e);
    }
  }

  // EMBED //
  async _embed(chunks: string[]): Promise<number[][]> {
    const client = await this._getClient();

    return (
      await Promise.all(
        chunks.map(async (chunk) => {
          const input = this._generateInvokeModelCommandInput(chunk);
          const command = new InvokeModelCommand(input);
          const response = await client.send(command);
          if (response.body) {
            const decoder = new TextDecoder();
            const decoded = decoder.decode(response.body);
            try {
              const responseBody = JSON.parse(decoded);
              return this._extractEmbeddings(responseBody);
            } catch (e) {
              console.error(`Error parsing response body from:\n${decoded}`, e);
            }
          }
          return [];
        }),
      )
    ).flat();
  }

  private _generateInvokeModelCommandInput(text: string): any {
    const modelConfig = this._getModelConfig();
    const payload = modelConfig.formatPayload(text);

    return {
      body: JSON.stringify(payload),
      modelId: this.model,
      accept: "*/*",
      contentType: "application/json",
    };
  }

  private _extractEmbeddings(responseBody: any): number[][] {
    const modelConfig = this._getModelConfig();
    return modelConfig.extractEmbeddings(responseBody);
  }

  private _getModelConfig() {
    const modelConfigs: { [key: string]: ModelConfig } = {
      cohere: {
        formatPayload: (text: string) => ({
          texts: [text],
          input_type: "search_document",
          truncate: "END",
        }),
        extractEmbeddings: (responseBody: any) => responseBody.embeddings || [],
      },
      "amazon.titan-embed": {
        formatPayload: (text: string) => ({
          inputText: text,
        }),
        extractEmbeddings: (responseBody: any) =>
          responseBody.embedding ? [responseBody.embedding] : [],
      },
    };

    const modelPrefix = Object.keys(modelConfigs).find((prefix) =>
      this.model!.startsWith(prefix),
    );
    if (!modelPrefix) {
      throw new Error(`Unsupported model: ${this.model}`);
    }
    return modelConfigs[modelPrefix];
  }

  async rerank(query: string, chunks: Chunk[]): Promise<number[]> {
    if (!query || !chunks.length) {
      throw new Error("Query and chunks must not be empty");
    }

    try {
      const client = await this._getClient();

      // Base payload for both models
      const payload: any = {
        query: query,
        documents: chunks.map((chunk) => chunk.content),
        top_n: chunks.length,
      };

      // Add api_version for Cohere model
      if (this.model.startsWith("cohere.rerank")) {
        payload.api_version = 2;
      }

      const input = {
        body: JSON.stringify(payload),
        modelId: this.model,
        accept: "*/*",
        contentType: "application/json",
      };

      const command = new InvokeModelCommand(input);
      const response = await client.send(command);

      if (!response.body) {
        throw new Error("Empty response received from Bedrock");
      }

      const decoder = new TextDecoder();
      const decoded = decoder.decode(response.body);
      try {
        const responseBody = JSON.parse(decoded);
        // Sort results by index to maintain original order
        return responseBody.results
          .sort((a: any, b: any) => a.index - b.index)
          .map((result: any) => result.relevance_score);
      } catch (e) {
        throw new Error(
          `Error parsing JSON from Bedrock response body:\n${decoded}, ${JSON.stringify(e)}`,
        );
      }
    } catch (error: unknown) {
      if (error instanceof Error) {
        if ("code" in error) {
          // AWS SDK specific errors
          throw new Error(
            `AWS Bedrock rerank error (${(error as any).code}): ${error.message}`,
          );
        }
        throw new Error(`Error in BedrockReranker.rerank: ${error.message}`);
      }
      throw new Error(
        "Error in BedrockReranker.rerank: Unknown error occurred",
      );
    }
  }
}

function throwIfBedrockCutOff(
  sawOutput: boolean,
  sawMessageStop: boolean,
  aborted: boolean,
): void {
  if (sawOutput && !sawMessageStop && !aborted) {
    throw new Error(
      "The Bedrock stream ended before the response was complete (no messageStop).",
    );
  }
}

export default Bedrock;
