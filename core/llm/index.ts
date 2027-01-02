import { ReplyToolCalls } from "./toolArguments.js";
import {
  ModelRole,
  ToolDialectSetting,
  withToolDialect,
} from "@continuedev/config-yaml";
import { fetchwithRequestOptions, redactUrl } from "@continuedev/fetch";
import { findLlmInfo } from "@continuedev/llm-info";
import {
  BaseLlmApi,
  ChatCompletionCreateParams,
  constructLlmApi,
} from "@continuedev/openai-adapters";
import Handlebars from "handlebars";

import { DevDataSqliteDb } from "../data/devdataSqlite.js";
import { DataLogger } from "../data/log.js";
import {
  CacheBehavior,
  ChatMessage,
  Chunk,
  CompletionOptions,
  ILLM,
  ILLMInteractionLog,
  ILLMLogger,
  LLMFullCompletionOptions,
  LLMOptions,
  MessageOption,
  ModelCapability,
  ModelContextManagement,
  ModelInstaller,
  PromptLog,
  PromptTemplate,
  RequestOptions,
  RequestTiming,
  TabAutocompleteOptions,
  TemplateType,
  Tool,
  ToolOverride,
  Usage,
} from "../index.js";
import {
  historyAgeingEnabled,
  newAgeingState,
  type AgeingState,
} from "../util/contextAgeing";
import { isAbortError } from "../util/isAbortError.js";
import { isLemonadeInstalled } from "../util/lemonadeHelper.js";
import { Logger } from "../util/Logger.js";
import mergeJson from "../util/merge.js";
import { renderChatMessage } from "../util/messageContent.js";
import { retirementNotice } from "../util/modelRetirement.js";
import { isOllamaInstalled } from "../util/ollamaHelper.js";
import { providerRecoversText } from "../util/toolDialectLeak.js";
import {
  MissingSecretError,
  unresolvedSecretNamesOfLlm,
} from "../util/unresolvedSecrets.js";
import { withExponentialBackoff } from "../util/withExponentialBackoff.js";
import {
  isRetryNoticeMessage,
  reportRetryOf,
  retryNoticeMessage,
  withRetryNotices,
} from "./retryNotice.js";
import {
  learnedFactsFor,
  learnedKey,
  rememberLearned,
} from "./learnedLimits.js";
import {
  connectionFailureKind,
  heldLocalServerError,
  localServerAddress,
  localServerError,
} from "./localServerError.js";
import {
  type LocalThinkingServer,
  withLocalThinking,
} from "./localThinking.js";
import {
  isLocalApiBase,
  promptProgressOf,
  reportsFullPromptTokens,
  strataRequestCache,
  streamsPromptProgress,
} from "./localServers.js";
import { providerModelFactsFor } from "./providerModelInfoStore.js";
import {
  resolveModelLimits,
  type ContextLengthSource,
  type LimitInputs,
  type MaxTokensSource,
} from "./providerModelLimits.js";
import { RequestIoTally } from "./ioRecord.js";
import { RequestTimer, withTiming } from "./requestTiming.js";
import { withServerTimings } from "./serverTimings.js";
import { withResponseInfo } from "./utils/cacheStats.js";
import { retryStreamOnDroppedConnection } from "./utils/streamRetry.js";

import { applyToolOverrides } from "../tools/applyToolOverrides.js";
import {
  autodetectPromptTemplates,
  autodetectTemplateFunction,
  autodetectTemplateType,
  modelSupportsImages,
} from "./autodetect.js";
import {
  DEFAULT_CONTEXT_LENGTH,
  DEFAULT_MAX_BATCH_SIZE,
  DEFAULT_MAX_CHUNK_SIZE,
  DEFAULT_MAX_TOKENS,
  LLMConfigurationStatuses,
} from "./constants.js";
import {
  contextCorrectionFor,
  correctedContextLength,
  correctionFromOverflow,
  learnContextCorrection,
  learnTokenCalibration,
  parseContextOverflow,
} from "./contextOverflow.js";
import {
  type CapacityEntry,
  effectiveContextLength,
  findCapacityLimit,
} from "../util/measuredCapacity.js";
import { contextClassFor, outputReserve } from "./contextThresholds.js";
import { unsentOutputAllowance } from "./outputLimit.js";
import { configChecks, type ConfigCheck } from "./configChecks.js";
import {
  serverEndpoint,
  storedServerFacts,
  usableServerFacts,
  type StoredServerFacts,
} from "./serverFactsStore.js";
import { thinkingOfFacts } from "./serverFacts.js";

/** The stored facts, or none when the file cannot be read. */
function safeStoredServerFacts(
  apiBase: string | undefined,
  model: string | undefined,
): StoredServerFacts | undefined {
  if (!model) return undefined;
  try {
    return storedServerFacts(apiBase, model);
  } catch {
    return undefined;
  }
}
import {
  compileChatMessages,
  countTokens,
  estimatePromptTokens,
  pruneRawPromptFromTop,
} from "./countTokens.js";
import { providerRequiresAlternation } from "./normalizeTurns.js";
import {
  fromChatResponse,
  LlmApiRequestType,
  messagesFromChatCompletionChunk,
  toChatBody,
  toCompleteBody,
  toFimBody,
  usageFromCompletionUsage,
} from "./openaiTypeConverters.js";
import { reasoningLogFields } from "./reasoningLog.js";
import { fitRequestMaxTokens } from "./requestBudget.js";
import { windowIsStandIn } from "./requestFit.js";
import {
  firstRouteToTry,
  isContextLengthError,
  markRouteFailed,
  markRouteOk,
  routeKey,
  shouldTryNextRoute,
} from "./routes.js";

export class LLMError extends Error {
  constructor(
    message: string,
    public llm: ILLM,
  ) {
    super(message);
  }
}

export function isModelInstaller(provider: any): provider is ModelInstaller {
  return (
    provider &&
    typeof provider.installModel === "function" &&
    typeof provider.isInstallingModel === "function"
  );
}

type InteractionStatus = "in_progress" | "success" | "error" | "cancelled";

export abstract class BaseLLM implements ILLM {
  static providerName: string;
  static defaultOptions: Partial<LLMOptions> | undefined = undefined;
  /** The class sends OpenAI-style chat requests (OpenAI and its subclasses). */
  static openAICompatible = false;
  // Provider capabilities (overridable by subclasses)
  protected supportsReasoningField: boolean = false;
  protected supportsReasoningDetailsField: boolean = false;
  protected supportsReasoningContentField: boolean = false;

  get providerName(): string {
    return (this.constructor as typeof BaseLLM).providerName;
  }

  get underlyingProviderName(): string {
    return this.providerName;
  }

  autocompleteOptions?: Partial<TabAutocompleteOptions>;

  providerAutocompleteDefaults?: Partial<TabAutocompleteOptions>;

  supportsFim(): boolean {
    return false;
  }

  async prepareForCompletion(_signal: AbortSignal): Promise<void> {}

  supportsImages(): boolean {
    return modelSupportsImages(
      this.providerName,
      this.model,
      this.title,
      this.capabilities,
    );
  }

  supportsCompletions(): boolean {
    if (["openai", "azure"].includes(this.providerName)) {
      if (
        this.apiBase?.includes("api.groq.com") ||
        this.apiBase?.includes("api.mistral.ai") ||
        this.apiBase?.includes(":1337") ||
        this.apiBase?.includes("integrate.api.nvidia.com") ||
        this._llmOptions.useLegacyCompletionsEndpoint?.valueOf() === false
      ) {
        // Jan + Groq + Mistral don't support completions : (
        // Seems to be going out of style...
        return false;
      }
    }
    if (["groq", "mistral", "deepseek"].includes(this.providerName)) {
      return false;
    }
    return true;
  }

  supportsPrefill(): boolean {
    return ["ollama", "anthropic", "mistral"].includes(this.providerName);
  }

  uniqueId: string;
  model: string;

  /** The account this model is served through, when it has routes. */
  routeName?: string;
  /**
   * The model's further routes: the same model on other accounts, tried in
   * order when a request fails in a way another account may not (see
   * shouldTryNextRoute). Set by the config loader.
   */
  fallbackRoutes?: { name: string; llm: BaseLLM }[];
  /**
   * The route that answered last. Later requests start there, so a
   * conversation stays on one account (and one prompt cache) once it has
   * moved; a config reload starts again from the first.
   */
  private activeRoute = 0;
  /** When this model last sent a chat request (see firstRouteToTry). */
  private lastRouteRequestAt?: number;
  /**
   * Waits between retries of a request whose connection dropped before the
   * reply started (see retryStreamOnDroppedConnection); undefined for the
   * defaults. A route with another route after it does not retry: the next
   * account is tried instead, without waiting out this one's timeouts again.
   */
  connectionRetryDelaysMs?: number[];

  get routeNames(): string[] | undefined {
    if (!this.fallbackRoutes?.length) return undefined;
    return [
      this.routeName ?? this.providerName,
      ...this.fallbackRoutes.map((r) => r.name),
    ];
  }

  title?: string;
  baseChatSystemMessage?: string;
  basePlanSystemMessage?: string;
  baseAgentSystemMessage?: string;
  toolDialect?: ToolDialectSetting;
  _contextLength: number | undefined;
  /**
   * Where `_contextLength` came from. `unknown` means the getter's
   * `DEFAULT_CONTEXT_LENGTH` (128,000) is a stand-in, not a published window.
   */
  contextLengthSource: ContextLengthSource = "unknown";
  /** Where `completionOptions.maxTokens` came from; `none`: no cap is sent. */
  maxTokensSource: MaxTokensSource = "fallback";
  /**
   * Names this model on the endpoint as configured, for what its server said
   * about it (core/llm/learnedLimits.ts). Fixed at construction, before a
   * subclass derives an address.
   */
  readonly limitsKey: string;
  maxStopWords?: number | undefined;
  completionOptions: CompletionOptions;
  requestOptions?: RequestOptions;
  template?: TemplateType;
  promptTemplates?: Record<string, PromptTemplate>;
  templateMessages?: (messages: ChatMessage[]) => string;
  logger?: ILLMLogger;
  llmRequestHook?: (model: string, prompt: string) => any;
  apiKey?: string;

  // continueProperties
  apiKeyLocation?: string;
  envSecretLocations?: Record<string, string>;
  apiBase?: string;
  onPremProxyUrl?: string | null;

  cacheBehavior?: CacheBehavior;
  capabilities?: ModelCapability;
  roles?: ModelRole[];

  deployment?: string;
  apiVersion?: string;
  apiType?: string;
  region?: string;
  projectId?: string;
  accountId?: string;
  aiGatewaySlug?: string;
  profile?: string | undefined;
  accessKeyId?: string;
  secretAccessKey?: string;
  sessionToken?: string;
  mantlePathPrefix?: string;
  maxTokensParam?: string;
  crossRegionInference?: string;
  serviceTier?: string;
  latency?: string;
  guardrailIdentifier?: string;
  guardrailVersion?: string;

  // For IBM watsonx
  deploymentId?: string;

  // Embedding options
  embeddingId: string;
  maxEmbeddingChunkSize: number;
  maxEmbeddingBatchSize: number;

  //URI to local block defining this LLM
  sourceFile?: string;

  isFromAutoDetect?: boolean;

  /** Tool overrides for this model */
  toolOverrides?: ToolOverride[];

  contextManagement?: ModelContextManagement;

  lastRequestId: string | undefined;

  private _llmOptions: LLMOptions;

  protected openaiAdapter?: BaseLlmApi;

  constructor(_options: LLMOptions) {
    this._llmOptions = _options;
    this.lastRequestId = undefined;

    // Set default options
    const options = {
      title: (this.constructor as typeof BaseLLM).providerName,
      ...(this.constructor as typeof BaseLLM).defaultOptions,
      ..._options,
    };

    this.model = options.model;
    // Use @continuedev/llm-info package to autodetect certain parameters
    const llmInfo = findLlmInfo(this.model, this.underlyingProviderName);

    const templateType =
      options.template ?? autodetectTemplateType(options.model);

    this.title = options.title;
    this.uniqueId = options.uniqueId ?? "None";
    this.baseAgentSystemMessage = options.baseAgentSystemMessage;
    this.toolDialect = options.toolDialect;
    this.basePlanSystemMessage = options.basePlanSystemMessage;
    this.baseChatSystemMessage = options.baseChatSystemMessage;
    // Context window and output cap: the person's config, then what the
    // provider's own models API last said (Anthropic, OpenAI; cached, never
    // fetched here), then llm-info. The output cap stays at most a quarter
    // of the window so one reply cannot take the whole context.
    // A server on this machine or network that takes OpenAI chat requests
    // picks its own output limit when nobody knows a cap for the model.
    const localOpenAIServer =
      (this.constructor as typeof BaseLLM).openAICompatible &&
      !!options.apiBase &&
      isLocalApiBase(options.apiBase);
    // What a local server last said about this model (serverFactsStore.ts):
    // its window comes before anything learned or published. Ollama's
    // native API is asked too, for its thinking capability only: it reports
    // no window there.
    this.serverFacts =
      localOpenAIServer || this.isLocalOllama(options.apiBase)
        ? safeStoredServerFacts(options.apiBase, options.model)
        : undefined;
    // An inference server (llama.cpp, Basalt, vLLM, LM Studio) runs the
    // model with its own window: a model name that happens to match a
    // hosted model (llm-info's patterns) says nothing about it. A gateway
    // on the network (LiteLLM, Portkey) serving hosted models says nothing
    // of the sort, so those keep the hosted model's figures, and so does a
    // server not asked yet, until it answers.
    this.serverOwnsLimits =
      localOpenAIServer && !!this.serverFacts?.facts.inferenceServer;
    this.limitInputs = {
      userContextLength: _options.contextLength,
      userMaxTokens: _options.completionOptions?.maxTokens,
      classMaxTokens:
        _options.completionOptions === undefined
          ? options.completionOptions?.maxTokens
          : undefined,
      llmInfo: this.serverOwnsLimits ? undefined : llmInfo,
      defaultContextLength: DEFAULT_CONTEXT_LENGTH,
      defaultMaxTokens: DEFAULT_MAX_TOKENS,
      serverDecidesMaxTokens: localOpenAIServer,
    };
    this.limitsKey = learnedKey(
      this.providerName,
      options.apiBase,
      options.model,
    );
    // Facts from a server that did not answer the last time are shown with
    // their date, never used to size requests
    const serverWindow = usableServerFacts(this.serverFacts)?.facts
      .contextLength?.value;
    const providerFacts =
      providerModelFactsFor(this.providerName, {
        apiBase: options.apiBase,
        apiKey: options.apiKey,
        model: options.model,
      }) ??
      (serverWindow ? { contextLength: serverWindow } : undefined) ??
      // What the model's own server said this session, for a model nobody
      // published a window for (core/llm/learnedLimits.ts)
      learnedFactsFor(this.limitsKey);
    this.providerFacts = providerFacts;
    const limits = resolveModelLimits({
      ...this.limitInputs,
      ...(providerFacts ? { provider: providerFacts } : {}),
    });
    this._contextLength = limits.contextLength;
    this.contextLengthSource = limits.contextLengthSource;
    this.maxTokensSource = limits.maxTokensSource;
    this.maxStopWords = options.maxStopWords ?? this.maxStopWords;
    this.completionOptions = {
      ...options.completionOptions,
      model: options.model || "gpt-4",
      maxTokens: limits.maxTokens,
    };
    this.requestOptions = options.requestOptions;
    this.promptTemplates = {
      ...autodetectPromptTemplates(options.model, templateType),
      ...options.promptTemplates,
    };
    this.templateMessages =
      options.templateMessages ??
      autodetectTemplateFunction(
        options.model,
        this.providerName,
        options.template,
      ) ??
      undefined;
    this.logger = options.logger;
    this.llmRequestHook = options.llmRequestHook;
    this.apiKey = options.apiKey;

    // continueProperties
    this.apiKeyLocation = options.apiKeyLocation;
    this.envSecretLocations = options.envSecretLocations;
    this.apiBase = options.apiBase;

    this.onPremProxyUrl = options.onPremProxyUrl;

    this.aiGatewaySlug = options.aiGatewaySlug;
    this.cacheBehavior = options.cacheBehavior;

    // watsonx deploymentId
    this.deploymentId = options.deploymentId;

    if (this.apiBase && !this.apiBase.endsWith("/")) {
      this.apiBase = `${this.apiBase}/`;
    }
    this.accountId = options.accountId;
    this.capabilities = options.capabilities;
    this.roles = options.roles;

    this.deployment = options.deployment;
    this.apiVersion = options.apiVersion;
    this.apiType = options.apiType;
    this.region = options.region;
    this.projectId = options.projectId;
    this.profile = options.profile;
    this.accessKeyId = options.accessKeyId;
    this.secretAccessKey = options.secretAccessKey;
    this.sessionToken = options.sessionToken;
    this.mantlePathPrefix = options.mantlePathPrefix;
    this.maxTokensParam = options.maxTokensParam;
    this.crossRegionInference = options.crossRegionInference;
    this.serviceTier = options.serviceTier;
    this.latency = options.latency;
    this.guardrailIdentifier = options.guardrailIdentifier;
    this.guardrailVersion = options.guardrailVersion;

    this.openaiAdapter = this.createOpenAiAdapter();

    this.maxEmbeddingBatchSize =
      options.maxEmbeddingBatchSize ?? DEFAULT_MAX_BATCH_SIZE;
    this.maxEmbeddingChunkSize =
      options.maxEmbeddingChunkSize ?? DEFAULT_MAX_CHUNK_SIZE;
    this.embeddingId = `${this.constructor.name}::${this.model}::${this.maxEmbeddingChunkSize}`;

    this.autocompleteOptions = options.autocompleteOptions;
    this.sourceFile = options.sourceFile;
    this.isFromAutoDetect = options.isFromAutoDetect;
    this.toolOverrides = options.toolOverrides;
    this.contextManagement = options.contextManagement;
  }

  /** What the limits were resolved from, to apply a newer provider answer. */
  private limitInputs: LimitInputs;
  /** What the provider's own models API (or the server) last said, if anything. */
  private providerFacts?: { contextLength?: number; maxOutputTokens?: number };

  /**
   * The window detection finds for this model: the provider's, else the
   * published one, whatever the config set. Undefined when none is known.
   * A person's contextLength that differs from it is worth telling them.
   */
  get detectedContextLength(): number | undefined {
    return resolveModelLimits({
      ...this.limitInputs,
      userContextLength: undefined,
      ...(this.providerFacts ? { provider: this.providerFacts } : {}),
    }).contextLength;
  }

  /**
   * A newer answer from the provider's models API (the background refresh of
   * the selected model): the window and output cap the person did not set
   * follow it from the next request on.
   */
  applyProviderModelFacts(facts: {
    contextLength?: number;
    maxOutputTokens?: number;
  }): void {
    this.providerFacts = facts;
    const limits = resolveModelLimits({ ...this.limitInputs, provider: facts });
    this._contextLength = limits.contextLength;
    this.contextLengthSource = limits.contextLengthSource;
    this.maxTokensSource = limits.maxTokensSource;
    this.completionOptions = {
      ...this.completionOptions,
      maxTokens: limits.maxTokens,
    };
  }

  get contextLength() {
    return this.withCapacityLimit(this.uncappedContextLength);
  }

  /**
   * The window compaction, the meter and prune plan against: the configured
   * one until a remembered capacity limit is accepted, then the lowered one.
   */
  get planningContextLength(): number {
    return this.contextLength;
  }

  /** The window before the capacity limit: configured, reported or published. */
  get uncappedContextLength(): number {
    const window = this._contextLength ?? DEFAULT_CONTEXT_LENGTH;
    // A configured window larger than the server's would have requests
    // refused: the server's is used, and configChecks says so
    // Only what the server said the last time it answered: stale facts are
    // shown, never used to lower a window
    const server = usableServerFacts(this.serverFacts)?.facts.contextLength
      ?.value;
    return server && window > server ? server : window;
  }

  /** What the model's local server last said about it, with sources. */
  serverFacts?: StoredServerFacts;

  /** Ollama's own API (not its `/v1`) at a local address. */
  isLocalOllama(apiBase = this.apiBase): boolean {
    return (
      (this.constructor as typeof BaseLLM).providerName === "ollama" &&
      !!apiBase &&
      isLocalApiBase(apiBase)
    );
  }

  /** Where a request goes, for the thinking fields a local server reads. */
  protected localThinkingServer(): LocalThinkingServer {
    return {
      apiBase: this.apiBase,
      apiKey: this.apiKey,
      requestOptions: this.requestOptions,
      providerName: this.providerName,
      model: this.model,
      thinking: thinkingOfFacts(this.serverFacts),
    };
  }

  /**
   * The model's local server said it is an inference server, so name-matched
   * limits from llm-info do not apply to it.
   */
  serverOwnsLimits = false;

  /** Settings that disagree with the server or with what it was seen to do. */
  get configChecks(): ConfigCheck[] {
    // Local OpenAI-compatible servers only: they are the ones asked
    if (!this.limitInputs.serverDecidesMaxTokens) return [];
    try {
      const caps = this._llmOptions.capabilities;
      const capacity = this.capacityLimit;
      return configChecks({
        model: this.model,
        endpoint: serverEndpoint(this.apiBase),
        configured: {
          contextLength: this._llmOptions.contextLength,
          maxTokens: this._llmOptions.completionOptions?.maxTokens,
          ...(caps?.tools === undefined ? {} : { tools: caps.tools }),
          ...(caps?.uploadImage === undefined
            ? {}
            : { images: caps.uploadImage }),
        },
        // Stale or old facts are shown, not used to judge the settings
        server: usableServerFacts(this.serverFacts),
        ...(capacity ? { capacity } : {}),
        windowUnknown: this.contextLengthSource === "unknown",
        contextLength: this.contextLength,
      });
    } catch {
      return [];
    }
  }

  /**
   * The reply size pruning plans for. A request's limit when it has one;
   * with none (the server sizes the reply) the reserve rule over what the
   * reply may take of the window, never the hosted 4,096 default.
   */
  private replyTokens(maxTokens: number | undefined): number {
    if (maxTokens !== undefined) return maxTokens;
    const window = this.planningContextLength;
    return outputReserve(window, unsentOutputAllowance(window));
  }

  /**
   * The size this model's server ran out of room at, while it is remembered
   * (core/util/measuredCapacity.ts). Read from the measured-facts file, which
   * is cached by its modification time, so a limit recorded by the chat or by
   * `cn` applies from the next request on.
   */
  get capacityLimit(): CapacityEntry | undefined {
    try {
      return findCapacityLimit({
        provider: this.providerName,
        apiBase: this.apiBase,
        model: this.model,
      });
    } catch {
      return undefined;
    }
  }

  /** A window lowered to the remembered capacity limit; never raised. */
  protected withCapacityLimit(window: number): number {
    return effectiveContextLength(window, this.capacityLimit);
  }

  getConfigurationStatus(): LLMConfigurationStatuses {
    // A credential that is still a `${{ secrets.NAME }}` reference was never
    // given a value on this machine.
    if (unresolvedSecretNamesOfLlm(this).length > 0) {
      return LLMConfigurationStatuses.MISSING_ENV_SECRET;
    }
    return LLMConfigurationStatuses.VALID;
  }

  /**
   * Refuse to call the provider when a credential is an unresolved secret
   * reference. Sending it would only produce a confusing authentication error
   * from the provider.
   */
  protected assertCredentialsResolved(): void {
    const names = unresolvedSecretNamesOfLlm(this);
    if (names.length > 0) {
      throw new MissingSecretError(this.title ?? this.model, names);
    }
  }

  protected createOpenAiAdapter() {
    return constructLlmApi({
      provider: this.providerName as any,
      apiKey: this.apiKey ?? "",
      apiBase: this.apiBase,
      requestOptions: this.requestOptions,
      env: this._llmOptions.env,
      useResponsesApi: this._llmOptions.useResponsesApi,
      ...(this.failsOverQuickly ? { maxRetries: 0 } : {}),
    });
  }

  /** See failOverQuickly. */
  protected failsOverQuickly = false;

  /**
   * For a route with another route after it: a failed request is not retried
   * on this account (not a dropped connection, not a rate limit, not the
   * SDKs' own retries of 429 and 5xx); the next route is tried instead,
   * without waiting out this account's timeouts and backoff first.
   */
  failOverQuickly() {
    if (this.failsOverQuickly) return;
    this.failsOverQuickly = true;
    this.connectionRetryDelaysMs = [];
    if (this.openaiAdapter) this.openaiAdapter = this.createOpenAiAdapter();
  }

  listModels(): Promise<string[]> {
    return Promise.resolve([]);
  }

  private _templatePromptLikeMessages(prompt: string): string {
    if (!this.templateMessages) {
      return prompt;
    }

    // NOTE system message no longer supported here

    const msgs: ChatMessage[] = [{ role: "user", content: prompt }];

    return this.templateMessages(msgs);
  }

  private _logEnd(
    model: string,
    prompt: string,
    completion: string,
    thinking: string | undefined,
    interaction: ILLMInteractionLog | undefined,
    usage: Usage | undefined,
    error?: any,
    timing?: RequestTiming,
  ): InteractionStatus {
    let promptTokens = this.countTokens(prompt);
    let generatedTokens = this.countTokens(completion);
    let thinkingTokens = thinking ? this.countTokens(thinking) : 0;

    void DevDataSqliteDb.logTokensGenerated(
      model,
      this.providerName,
      promptTokens,
      generatedTokens,
    );

    void DataLogger.getInstance().logDevData({
      name: "tokensGenerated",
      data: {
        model: model,
        provider: this.underlyingProviderName,
        promptTokens: promptTokens,
        generatedTokens: generatedTokens,
      },
    });

    if (typeof error === "undefined") {
      interaction?.logItem({
        kind: "success",
        promptTokens,
        generatedTokens,
        thinkingTokens,
        usage,
        ...(timing && { timing }),
      });
      return "success";
    } else {
      if (isAbortError(error)) {
        interaction?.logItem({
          kind: "cancel",
          promptTokens,
          generatedTokens,
          thinkingTokens,
          usage,
          ...(timing && { timing }),
        });
        return "cancelled";
      } else {
        console.log(error);
        interaction?.logItem({
          kind: "error",
          name: error.name,
          message: error.message,
          promptTokens,
          generatedTokens,
          thinkingTokens,
          usage,
          ...(timing && { timing }),
        });
        return "error";
      }
    }
  }

  private async parseError(resp: any): Promise<Error> {
    let text = await resp.text();

    if (resp.status === 404 && !resp.url.includes("/v1")) {
      const parsedError = JSON.parse(text);
      const errorMessageRaw = parsedError?.error ?? parsedError?.message;
      const error =
        typeof errorMessageRaw === "string"
          ? errorMessageRaw.replace(/"/g, "'")
          : undefined;
      let model = error?.match(/model '(.*)' not found/)?.[1];
      if (model && resp.url.match("127.0.0.1:11434")) {
        text = `The model "${model}" was not found. To download it, run \`ollama run ${model}\`.`;
        return new LLMError(text, this); // No need to add HTTP status details
      } else if (text.includes("/api/chat")) {
        text =
          "The /api/chat endpoint was not found. This may mean that you are using an older version of Ollama that does not support /api/chat. Upgrading to the latest version will solve the issue.";
      } else {
        text =
          "This may mean that you forgot to add '/v1' to the end of your 'apiBase' in config.json.";
      }
    } else if (resp.status === 404 && resp.url.includes("api.openai.com")) {
      text =
        "You may need to add pre-paid credits before using the OpenAI API.";
    } else if (
      resp.status === 401 &&
      (resp.url.includes("api.mistral.ai") ||
        resp.url.includes("codestral.mistral.ai"))
    ) {
      if (resp.url.includes("codestral.mistral.ai")) {
        return new Error(
          "You are using a Mistral API key, which is not compatible with the Codestral API. Please either obtain a Codestral API key, or use the Mistral API by setting 'apiBase' to 'https://api.mistral.ai/v1' in config.json.",
        );
      } else {
        return new Error(
          "You are using a Codestral API key, which is not compatible with the Mistral API. Please either obtain a Mistral API key, or use the the Codestral API by setting 'apiBase' to 'https://codestral.mistral.ai/v1' in config.json.",
        );
      }
    }
    return new Error(
      `HTTP ${resp.status} ${resp.statusText} from ${redactUrl(String(resp.url ?? ""))}\n\n${text}${this.retiredModelHint(resp.status)}`,
    );
  }

  /** On a 404 for a model the checked-in table lists as retired, say so and name the replacement. */
  private retiredModelHint(status: number): string {
    if (status !== 404) return "";
    const notice = retirementNotice({
      provider: this.providerName,
      model: this.model,
      now: new Date().toISOString().slice(0, 10),
    });
    return notice?.severity === "retired" ? `\n\n${notice.message}` : "";
  }

  /**
   * A connection to a local or private-range `apiBase` that got no answer,
   * as one sentence with the host and port and what to check. Any other
   * error comes back as it is.
   */
  private async asLocalServerError(e: unknown): Promise<unknown> {
    if (!connectionFailureKind(e)) return e;
    const held = heldLocalServerError(e);
    if (held) return held;
    const target = { provider: this.providerName, apiBase: this.apiBase };
    const address = localServerAddress(target);
    if (!address) return e;
    // Only worth saying for a server that would run on this machine. On
    // Linux and macOS the Lemonade check asks whether it is running, not
    // whether it is installed, so it is not used there.
    let installed: boolean | undefined;
    if (address.loopback && this.providerName === "ollama") {
      installed = await isOllamaInstalled();
    } else if (
      address.loopback &&
      this.providerName === "lemonade" &&
      process.platform === "win32"
    ) {
      installed = await isLemonadeInstalled();
    }
    return localServerError(e, target, { installed }) ?? e;
  }

  fetch(url: RequestInfo | URL, init?: RequestInit): Promise<Response> {
    // Custom Node.js fetch
    const customFetch = async (input: URL | RequestInfo, init: any) => {
      try {
        const resp = await fetchwithRequestOptions(
          new URL(input as any),
          { ...init },
          { ...this.requestOptions },
        );

        // Error mapping to be more helpful
        if (!resp.ok) {
          if (resp.status === 499) {
            return resp; // client side cancellation
          }

          const error = await this.parseError(resp);
          // The retry policy reads the status and the server's Retry-After
          // from the error (retryPolicy.ts retryableFailure); the rewritten
          // message alone loses both. Only that one header is kept.
          const retryAfter = resp.headers?.get?.("retry-after");
          Object.assign(error, {
            status: resp.status,
            ...(retryAfter ? { headers: { "retry-after": retryAfter } } : {}),
          });
          throw error;
        }

        return resp;
      } catch (e: any) {
        Logger.error(e, {
          context: "llm_fetch",
          url: redactUrl(String(input)),
          method: init?.method || "GET",
          model: this.model,
          provider: this.providerName,
        });

        // Errors to ignore
        if (e.message.includes("/api/tags")) {
          throw new Error(`Error fetching tags: ${e.message}`);
        } else if (e.message.includes("/api/show")) {
          throw new Error(
            `HTTP ${e.response.status} ${e.response.statusText} from ${redactUrl(String(e.response.url ?? ""))}\n\n${e.response.body}`,
          );
        } else {
          if (!isAbortError(e)) {
            // Don't pollute console with abort errors. Check on name instead of instanceof, to avoid importing node-fetch here
            console.debug(
              `${e.message}\n\nCode: ${e.code}\nError number: ${e.errno}\nSyscall: ${e.erroredSysCall}\nType: ${e.type}\n\n${e.stack}`,
            );
          }
          throw await this.asLocalServerError(e);
        }
        throw e;
      }
    };
    // A route with another after it fails over instead of backing off
    return withExponentialBackoff<Response>(
      () => customFetch(url, init) as any,
      this.failsOverQuickly ? 1 : 5,
      0.5,
      init?.signal ?? undefined,
      // The activity line says so while it waits (retryNotice.ts)
      reportRetryOf,
    );
  }

  private _parseCompletionOptions(options: LLMFullCompletionOptions) {
    const log = options.log ?? true;
    const raw = options.raw ?? false;
    options.log = undefined;

    const completionOptions: CompletionOptions = mergeJson(
      this.completionOptions,
      options,
    );

    return { completionOptions, logEnabled: log, raw };
  }

  private _formatChatMessages(messages: ChatMessage[]): string {
    const msgsCopy = messages ? messages.map((msg) => ({ ...msg })) : [];
    let formatted = "";
    for (const msg of msgsCopy) {
      formatted += this._formatChatMessage(msg);
    }
    return formatted;
  }

  private _formatChatMessage(msg: ChatMessage): string {
    let contentToShow = renderChatMessage(msg);
    if (msg.role === "assistant" && msg.toolCalls?.length) {
      contentToShow +=
        "\n" +
        msg.toolCalls
          ?.map(
            (toolCall) =>
              `${toolCall.function?.name}(${toolCall.function?.arguments})`,
          )
          .join("\n");
    }

    return `<${msg.role}>\n${contentToShow}\n\n`;
  }

  protected async *_streamFim(
    prefix: string,
    suffix: string,
    signal: AbortSignal,
    options: CompletionOptions,
  ): AsyncGenerator<string, PromptLog> {
    throw new Error("Not implemented");
  }

  protected useOpenAIAdapterFor: (LlmApiRequestType | "*")[] = [];

  private shouldUseOpenAIAdapter(requestType: LlmApiRequestType) {
    return (
      this.useOpenAIAdapterFor.includes(requestType) ||
      this.useOpenAIAdapterFor.includes("*")
    );
  }

  async *streamFim(
    prefix: string,
    suffix: string,
    signal: AbortSignal,
    options: LLMFullCompletionOptions = {},
  ): AsyncGenerator<string> {
    this.lastRequestId = undefined;
    this.assertCredentialsResolved();
    const { completionOptions, logEnabled } =
      this._parseCompletionOptions(options);
    const interaction = logEnabled
      ? this.logger?.createInteractionLog()
      : undefined;
    let status: InteractionStatus = "in_progress";
    // Counted into the I/O record like a chat request (ioRecord.ts)
    const io = new RequestIoTally(
      this.providerName,
      completionOptions.model,
      this.title,
    );
    const timer = new RequestTimer();

    const fimLog = `Prefix: ${prefix}\nSuffix: ${suffix}`;
    if (logEnabled) {
      interaction?.logItem({
        kind: "startFim",
        prefix,
        suffix,
        options: completionOptions,
        provider: this.providerName,
      });
      if (this.llmRequestHook) {
        this.llmRequestHook(completionOptions.model, fimLog);
      }
    }

    let completion = "";
    try {
      if (this.shouldUseOpenAIAdapter("streamFim") && this.openaiAdapter) {
        const stream = this.openaiAdapter.fimStream(
          toFimBody(prefix, suffix, completionOptions),
          signal,
        );
        for await (const chunk of stream) {
          if (!this.lastRequestId && typeof (chunk as any).id === "string") {
            this.lastRequestId = (chunk as any).id;
          }
          for (const result of messagesFromChatCompletionChunk(chunk)) {
            timer.chunk(result);
            const content = renderChatMessage(result);
            const formattedContent = this._formatChatMessage(result);
            interaction?.logItem({
              kind: "chunk",
              chunk: formattedContent,
            });

            completion += formattedContent;
            yield content;
          }
        }
      } else {
        for await (const chunk of this._streamFim(
          prefix,
          suffix,
          signal,
          completionOptions,
        )) {
          interaction?.logItem({
            kind: "chunk",
            chunk,
          });

          timer.chunk({ role: "assistant", content: chunk });
          completion += chunk;
          yield chunk;
        }
      }

      status = this._logEnd(
        completionOptions.model,
        fimLog,
        completion,
        undefined,
        interaction,
        undefined,
      );
      io.end(status, timer.finish(), undefined);
    } catch (e) {
      Logger.error(e as Error, {
        context: "llm_stream_fim",
        model: completionOptions.model,
        provider: this.providerName,
        useOpenAIAdapter: this.shouldUseOpenAIAdapter("streamFim"),
      });

      status = this._logEnd(
        completionOptions.model,
        fimLog,
        completion,
        undefined,
        interaction,
        undefined,
        e,
      );
      io.end(status, timer.finish(undefined, { stopped: true }), undefined);
      throw await this.asLocalServerError(e);
    } finally {
      if (status === "in_progress") {
        io.end(
          this._logEnd(
            completionOptions.model,
            fimLog,
            completion,
            undefined,
            interaction,
            undefined,
            "cancel",
          ),
          timer.finish(undefined, { stopped: true }),
          undefined,
        );
      }
    }

    return {
      prompt: fimLog,
      completion,
      completionOptions,
    };
  }

  async *streamComplete(
    _prompt: string,
    signal: AbortSignal,
    options: LLMFullCompletionOptions = {},
  ) {
    this.lastRequestId = undefined;
    this.assertCredentialsResolved();
    const { completionOptions, logEnabled, raw } =
      this._parseCompletionOptions(options);
    const interaction = logEnabled
      ? this.logger?.createInteractionLog()
      : undefined;
    let status: InteractionStatus = "in_progress";
    // Counted into the I/O record like a chat request (ioRecord.ts)
    const io = new RequestIoTally(
      this.providerName,
      completionOptions.model,
      this.title,
    );
    const timer = new RequestTimer();

    let prompt = pruneRawPromptFromTop(
      completionOptions.model,
      this.planningContextLength,
      _prompt,
      this.replyTokens(completionOptions.maxTokens),
    );

    if (!raw) {
      prompt = this._templatePromptLikeMessages(prompt);
    }

    if (logEnabled) {
      interaction?.logItem({
        kind: "startComplete",
        prompt,
        options: completionOptions,
        provider: this.providerName,
      });
      if (this.llmRequestHook) {
        this.llmRequestHook(completionOptions.model, prompt);
      }
    }

    let completion = "";
    try {
      if (this.shouldUseOpenAIAdapter("streamComplete") && this.openaiAdapter) {
        if (completionOptions.stream === false) {
          // Stream false
          const response = await this.openaiAdapter.completionNonStream(
            { ...toCompleteBody(prompt, completionOptions), stream: false },
            signal,
          );
          this.lastRequestId = response.id ?? this.lastRequestId;
          completion = response.choices[0]?.text ?? "";
          yield completion;
        } else {
          // Stream true
          for await (const chunk of this.openaiAdapter.completionStream(
            {
              ...toCompleteBody(prompt, completionOptions),
              stream: true,
            },
            signal,
          )) {
            if (!this.lastRequestId && typeof (chunk as any).id === "string") {
              this.lastRequestId = (chunk as any).id;
            }
            const content = chunk.choices[0]?.text ?? "";
            timer.chunk({ role: "assistant", content });
            completion += content;
            interaction?.logItem({
              kind: "chunk",
              chunk: content,
            });
            yield content;
          }
        }
      } else {
        for await (const chunk of this._streamComplete(
          prompt,
          signal,
          completionOptions,
        )) {
          timer.chunk({ role: "assistant", content: chunk });
          completion += chunk;
          interaction?.logItem({
            kind: "chunk",
            chunk,
          });
          yield chunk;
        }
      }
      status = this._logEnd(
        completionOptions.model,
        prompt,
        completion,
        undefined,
        interaction,
        undefined,
      );
      io.end(status, timer.finish(), undefined);
    } catch (e) {
      Logger.error(e as Error, {
        context: "llm_stream_complete",
        model: completionOptions.model,
        provider: this.providerName,
        useOpenAIAdapter: this.shouldUseOpenAIAdapter("streamComplete"),
        streamEnabled: completionOptions.stream !== false,
      });

      status = this._logEnd(
        completionOptions.model,
        prompt,
        completion,
        undefined,
        interaction,
        undefined,
        e,
      );
      io.end(status, timer.finish(undefined, { stopped: true }), undefined);
      throw await this.asLocalServerError(e);
    } finally {
      if (status === "in_progress") {
        io.end(
          this._logEnd(
            completionOptions.model,
            prompt,
            completion,
            undefined,
            interaction,
            undefined,
            "cancel",
          ),
          timer.finish(undefined, { stopped: true }),
          undefined,
        );
      }
    }

    return {
      modelTitle: this.title ?? completionOptions.model,
      modelProvider: this.underlyingProviderName,
      prompt,
      completion,
      completionOptions,
    };
  }

  async complete(
    _prompt: string,
    signal: AbortSignal,
    options: LLMFullCompletionOptions = {},
  ) {
    this.lastRequestId = undefined;
    this.assertCredentialsResolved();
    const { completionOptions, logEnabled, raw } =
      this._parseCompletionOptions(options);
    const interaction = logEnabled
      ? this.logger?.createInteractionLog()
      : undefined;
    let status: InteractionStatus = "in_progress";
    // Counted into the I/O record like a chat request (ioRecord.ts)
    const io = new RequestIoTally(
      this.providerName,
      completionOptions.model,
      this.title,
    );
    const timer = new RequestTimer();

    let prompt = pruneRawPromptFromTop(
      completionOptions.model,
      this.planningContextLength,
      _prompt,
      this.replyTokens(completionOptions.maxTokens),
    );

    if (!raw) {
      prompt = this._templatePromptLikeMessages(prompt);
    }

    if (logEnabled) {
      interaction?.logItem({
        kind: "startComplete",
        prompt: prompt,
        options: completionOptions,
        provider: this.providerName,
      });
      if (this.llmRequestHook) {
        this.llmRequestHook(completionOptions.model, prompt);
      }
    }

    let completion: string = "";

    try {
      if (this.shouldUseOpenAIAdapter("complete") && this.openaiAdapter) {
        const result = await this.openaiAdapter.completionNonStream(
          {
            ...toCompleteBody(prompt, completionOptions),
            stream: false,
          },
          signal,
        );
        this.lastRequestId = result.id ?? this.lastRequestId;
        completion = result.choices[0].text;
      } else {
        completion = await this._complete(prompt, signal, completionOptions);
      }

      interaction?.logItem({
        kind: "chunk",
        chunk: completion,
      });

      status = this._logEnd(
        completionOptions.model,
        prompt,
        completion,
        undefined,
        interaction,
        undefined,
      );
      io.end(status, timer.finish(), undefined);
    } catch (e) {
      Logger.error(e as Error, {
        context: "llm_complete",
        model: completionOptions.model,
        provider: this.providerName,
        useOpenAIAdapter: this.shouldUseOpenAIAdapter("complete"),
      });

      status = this._logEnd(
        completionOptions.model,
        prompt,
        completion,
        undefined,
        interaction,
        undefined,
        e,
      );
      io.end(status, timer.finish(undefined, { stopped: true }), undefined);
      throw await this.asLocalServerError(e);
    } finally {
      if (status === "in_progress") {
        io.end(
          this._logEnd(
            completionOptions.model,
            prompt,
            completion,
            undefined,
            interaction,
            undefined,
            "cancel",
          ),
          timer.finish(undefined, { stopped: true }),
          undefined,
        );
      }
    }

    return completion;
  }

  async chat(
    messages: ChatMessage[],
    signal: AbortSignal,
    options: LLMFullCompletionOptions = {},
  ) {
    let completion = "";
    for await (const message of this.streamChat(messages, signal, options)) {
      // A thinking model's reasoning streams as "thinking" messages: it is
      // not the answer. Joined in, it became a session's title ("The user
      // wants a title...") and part of a compaction summary.
      if (message.role !== "assistant") continue;
      completion += renderChatMessage(message);
    }
    return { role: "assistant" as const, content: completion };
  }

  private _ageingState: AgeingState = newAgeingState();

  /** History ageing for the request build; undefined (off) unless CONTINUE_HISTORY_AGEING is set. */
  private _ageing(): { state: AgeingState } | undefined {
    return historyAgeingEnabled() ? { state: this._ageingState } : undefined;
  }

  /**
   * When the provider refused the prompt as too long and said how long it
   * was, remember how far our estimate was off for this model, so the next
   * request (the retry the person makes, or the next turn) is pruned to fit.
   * See contextOverflow.ts.
   */
  private _learnFromContextOverflow(
    e: unknown,
    model: string,
    sent: ChatMessage[],
  ): void {
    const message = e instanceof Error ? e.message : String(e ?? "");
    const overflow = parseContextOverflow(message);
    if (!overflow) return;
    const estimated = sent.reduce(
      (sum, m) => sum + countTokens(m.content, model),
      0,
    );
    const factor = correctionFromOverflow(
      overflow,
      estimated,
      contextCorrectionFor(model),
    );
    if (factor !== undefined) learnContextCorrection(model, factor);
    // The refusal named the window: a model nobody gave one to plans with it
    // from the next request on (learnedLimits.ts reloads the config)
    if (overflow.maxTokens && this.contextLengthSource === "unknown") {
      rememberLearned(this.limitsKey, { contextLength: overflow.maxTokens });
    }
  }

  /**
   * The usage hook: when a local server answered and counted the prompt,
   * fold its count over our estimate of the same prompt into the model's
   * calibration, so the next request is pruned against the real window
   * (contextOverflow.ts, decision D2). Only servers known to count the whole
   * prompt, cached part included (Strata, llama.cpp, vLLM): any other local
   * server keeps only the overflow correction. Hosted providers are left as
   * they are until their ratios are measured (C110).
   */
  private async _learnFromUsage(
    model: string,
    sent: ChatMessage[],
    tools: Tool[] | undefined,
    usage: Usage | undefined,
  ): Promise<void> {
    if (!usage?.promptTokens || !this.apiBase) return;
    if (contextClassFor(this.apiBase) !== "local") return;
    if (!(await reportsFullPromptTokens(this.apiBase, this.apiKey))) return;
    learnTokenCalibration(
      model,
      usage.promptTokens,
      estimatePromptTokens(model, sent, tools),
    );
  }

  compileChatMessages(
    message: ChatMessage[],
    options: LLMFullCompletionOptions,
  ) {
    let { completionOptions } = this._parseCompletionOptions(options);
    completionOptions = this._modifyCompletionOptions(completionOptions);

    return compileChatMessages({
      modelName: completionOptions.model,
      msgs: message,
      // Smaller after the provider refused a prompt our estimate said
      // fitted; larger once a local server's usage shows we over-count
      knownContextLength: correctedContextLength(
        this.planningContextLength,
        completionOptions.model,
      ),
      contextLengthUnknown: windowIsStandIn(
        this.contextLengthSource,
        this.providerName,
      ),
      maxTokens: this.replyTokens(completionOptions.maxTokens),
      supportsImages: this.supportsImages(),
      tools: options.tools,
      ageing: this._ageing(),
      requiresAlternation: providerRequiresAlternation(this.providerName),
      contextClass: contextClassFor(this.apiBase),
    });
  }

  /**
   * Last chance to change a chat body before it goes to the OpenAI adapter.
   * `options` are the request's completion options, with the model's configured
   * defaults already merged in.
   */
  protected modifyChatBody(
    body: ChatCompletionCreateParams,
    options?: CompletionOptions,
  ): ChatCompletionCreateParams {
    return body;
  }

  private _modifyCompletionOptions(
    completionOptions: CompletionOptions,
  ): CompletionOptions {
    // As of 01/14/25 streaming is currently not available with o1
    // See these threads:
    // - https://github.com/continuedev/continue/issues/3698
    // - https://community.openai.com/t/streaming-support-for-o1-o1-2024-12-17-resulting-in-400-unsupported-value/1085043
    if (completionOptions.model === "o1") {
      completionOptions.stream = false;
    }

    return completionOptions;
  }

  // Update the processChatChunk method:
  private processChatChunk(
    chunk: ChatMessage,
    interaction: ILLMInteractionLog | undefined,
  ): {
    completion: string[];
    thinking: string[];
    usage: Usage | null;
    chunk: ChatMessage;
  } {
    const completion: string[] = [];
    const thinking: string[] = [];
    let usage: Usage | null = null;

    if (chunk.role === "assistant") {
      completion.push(this._formatChatMessage(chunk));
    } else if (chunk.role === "thinking" && typeof chunk.content === "string") {
      thinking.push(chunk.content);
    }

    interaction?.logItem({
      kind: "message",
      message: chunk,
    });

    if (chunk.role === "assistant" && chunk.usage) {
      usage = chunk.usage;
    }

    return {
      completion,
      thinking,
      usage,
      chunk,
    };
  }

  private canUseOpenAIResponses(options: CompletionOptions): boolean {
    return (
      this.providerName === "openai" &&
      this._llmOptions.useResponsesApi !== false &&
      typeof (this as any)._streamResponses === "function" &&
      (this as any).isOSeriesOrGpt5PlusModel(options.model)
    );
  }

  /**
   * The model's `toolDialect` as the recovery switch the OpenAI-compatible
   * adapter reads (and removes) from the body. Nothing changes without one,
   * for providers that do not go through that adapter, or with the
   * CONTINUE_RECOVER_TEXT_TOOL_CALLS variable set (it wins).
   */
  private withRecoverySwitch(
    body: ChatCompletionCreateParams,
  ): ChatCompletionCreateParams {
    if (!this.toolDialect || !providerRecoversText(this.providerName)) {
      return body;
    }
    return withToolDialect(
      body as unknown as Record<string, unknown>,
      this.toolDialect,
    ) as unknown as ChatCompletionCreateParams;
  }

  private async *openAIAdapterStream(
    body: ChatCompletionCreateParams,
    signal: AbortSignal,
    onCitations: (c: string[]) => void,
  ): AsyncGenerator<ChatMessage> {
    const stream = this.openaiAdapter!.chatCompletionStream(
      { ...this.withRecoverySwitch(body), stream: true },
      signal,
    );
    let timings: unknown;
    // The reply's finish_reason arrives on a chunk before the usage chunk;
    // it goes onto the usage so an empty reply can say why it stopped
    let finishReason: string | undefined;
    let stopDetail: string | undefined;
    let sawOutput = false;
    const toolCalls = new ReplyToolCalls();
    // `finally`: a cancelled or dropped stream is where calls get cut off
    try {
      for await (const chunk of stream) {
        toolCalls.add((chunk as any).choices?.[0]?.delta?.tool_calls);
        if (!this.lastRequestId && typeof (chunk as any).id === "string") {
          this.lastRequestId = (chunk as any).id;
        }
        const reason = chunk.choices?.[0]?.finish_reason;
        if (reason) finishReason = reason;
        stopDetail = (chunk as any).stopDetail ?? stopDetail;
        const promptProgress = promptProgressOf(chunk);
        if (promptProgress) {
          yield { role: "assistant", content: "", promptProgress };
          continue;
        }
        // llama.cpp, Strata and Ollama's OpenAI endpoint time the request; the
        // timings arrive with the usage, or on an earlier chunk
        if ((chunk as any).timings) timings = (chunk as any).timings;
        for (const chatChunk of messagesFromChatCompletionChunk(chunk as any)) {
          if (
            (chatChunk.role === "assistant" || chatChunk.role === "thinking") &&
            (chatChunk.content ||
              (chatChunk.role === "assistant" && chatChunk.toolCalls?.length))
          ) {
            sawOutput = true;
          }
          if (chatChunk.role === "assistant" && chatChunk.usage && timings) {
            chatChunk.usage = withServerTimings(chatChunk.usage, timings);
          }
          if (
            chatChunk.role === "assistant" &&
            chatChunk.usage &&
            finishReason
          ) {
            chatChunk.usage = withResponseInfo(chatChunk.usage, {
              stopReason: finishReason,
              stopDetail,
            });
          }
          yield chatChunk;
        }
        // The adapter explained a stop on a chunk with no token counts: the
        // account goes on its own message, which has no usage
        if (
          (chunk as any).stopDetail &&
          !usageFromCompletionUsage((chunk as any).usage)
        ) {
          yield {
            role: "assistant",
            content: "",
            response: { stopReason: finishReason, stopDetail },
          };
        }
        if (
          (chunk as any).citations &&
          Array.isArray((chunk as any).citations)
        ) {
          onCitations((chunk as any).citations);
        }
      }
    } finally {
      toolCalls.report(body.model, finishReason);
    }
    if (sawOutput && !finishReason && !signal.aborted) {
      throw new Error(
        "The stream ended before the response was complete (no finish_reason).",
      );
    }
  }

  private async *openAIAdapterNonStream(
    body: ChatCompletionCreateParams,
    signal: AbortSignal,
  ): AsyncGenerator<ChatMessage> {
    const response = await this.openaiAdapter!.chatCompletionNonStream(
      { ...this.withRecoverySwitch(body), stream: false },
      signal,
    );
    this.lastRequestId = response.id ?? this.lastRequestId;
    const messages = fromChatResponse(response as any);
    const timings = (response as any).timings;
    const finishReason = response.choices?.[0]?.finish_reason;
    const toolCalls = new ReplyToolCalls();
    toolCalls.add((response as any).choices?.[0]?.message?.tool_calls);
    toolCalls.report(body.model, finishReason ?? undefined);
    for (const msg of messages) {
      if (msg.role === "assistant" && msg.usage && timings) {
        msg.usage = withServerTimings(msg.usage, timings);
      }
      if (msg.role === "assistant" && msg.usage && finishReason) {
        msg.usage = withResponseInfo(msg.usage, {
          stopReason: finishReason,
          stopDetail: (response as any).stopDetail,
        });
      } else if (msg.role === "assistant" && (response as any).stopDetail) {
        msg.response = {
          stopReason: finishReason,
          stopDetail: (response as any).stopDetail,
        };
      }
      yield msg;
    }
  }

  private async *responsesStream(
    messages: ChatMessage[],
    signal: AbortSignal,
    options: CompletionOptions,
  ): AsyncGenerator<ChatMessage> {
    const g = (this as any)._streamResponses(
      messages,
      signal,
      options,
    ) as AsyncGenerator<ChatMessage>;
    for await (const m of g) {
      yield m;
    }
  }

  private async *responsesNonStream(
    messages: ChatMessage[],
    signal: AbortSignal,
    options: CompletionOptions,
  ): AsyncGenerator<ChatMessage> {
    const msg = await (this as any)._responses(messages, signal, options);
    yield msg as ChatMessage;
  }

  /**
   * A chat request, on the model's routes in turn when it has more than one:
   * a failure before any of the reply arrived moves on to the next route if
   * shouldTryNextRoute says another account may succeed. The message with
   * the usage, and the prompt log, name the route that answered.
   */
  async *streamChat(
    messages: ChatMessage[],
    signal: AbortSignal,
    options: LLMFullCompletionOptions = {},
    messageOptions?: MessageOption,
  ): AsyncGenerator<ChatMessage, PromptLog> {
    if (!this.fallbackRoutes?.length) {
      return yield* this.streamChatOnRoute(
        messages,
        signal,
        options,
        messageOptions,
      );
    }
    const routes: { name: string; llm: BaseLLM }[] = [
      { name: this.routeName ?? this.providerName, llm: this },
      ...this.fallbackRoutes,
    ];
    const keys = routes.map((r) =>
      routeKey(r.llm as BaseLLM & { region?: string }),
    );
    const start = firstRouteToTry({
      active: this.activeRoute,
      keys,
      lastRequestAt: this.lastRouteRequestAt,
    });
    this.lastRouteRequestAt = Date.now();
    for (let i = start; ; i++) {
      const { name, llm } = routes[i];
      if (routes[i + 1]) llm.failOverQuickly();
      const gen =
        llm === this
          ? this.streamChatOnRoute(messages, signal, options, messageOptions)
          : llm.streamChat(messages, signal, options, messageOptions);
      let started = false;
      try {
        let next = await gen.next();
        while (!next.done) {
          const chunk = next.value;
          // A retry notice is not the reply starting
          if (!isRetryNoticeMessage(chunk)) started = true;
          // The usage is the answering account's: its provider and its own
          // id for the model, so the cost is priced for that route
          yield chunk.role === "assistant" && chunk.usage
            ? {
                ...chunk,
                route: name,
                routeProvider: llm.providerName,
                routeModel: llm.model,
              }
            : chunk;
          next = await gen.next();
        }
        this.activeRoute = i;
        markRouteOk(keys[i]);
        return { ...next.value, route: name };
      } catch (e) {
        const following = routes[i + 1];
        // An account that could not serve (not one whose window was too
        // small) is skipped for a while, across config reloads too
        if (!started && !signal.aborted && !isContextLengthError(e)) {
          markRouteFailed(keys[i]);
        }
        if (
          started ||
          signal.aborted ||
          !following ||
          !shouldTryNextRoute(e, llm, following.llm)
        ) {
          throw e;
        }
        console.warn(
          `${this.title ?? this.model}: route "${name}" failed (${
            (e as Error)?.message ?? e
          }); trying "${following.name}"`,
        );
      }
    }
  }

  private async *streamChatOnRoute(
    _messages: ChatMessage[],
    signal: AbortSignal,
    options: LLMFullCompletionOptions = {},
    messageOptions?: MessageOption,
  ): AsyncGenerator<ChatMessage, PromptLog> {
    this.lastRequestId = undefined;
    this.assertCredentialsResolved();
    const startedAt = Date.now();

    // Apply per-model tool overrides if configured
    let effectiveTools = options.tools;
    if (this.toolOverrides?.length && options.tools?.length) {
      const { tools: overriddenTools, errors } = applyToolOverrides(
        options.tools,
        this.toolOverrides,
      );
      effectiveTools = overriddenTools;
      // Log any warnings for unknown tool names
      for (const error of errors) {
        if (!error.fatal) {
          console.warn(`Tool override warning: ${error.message}`);
        }
      }
    }

    // Use effectiveTools for the rest of this method
    const optionsWithOverrides = { ...options, tools: effectiveTools };

    let { completionOptions, logEnabled } =
      this._parseCompletionOptions(optionsWithOverrides);
    const interaction = logEnabled
      ? this.logger?.createInteractionLog()
      : undefined;
    let status: InteractionStatus = "in_progress";

    completionOptions = this._modifyCompletionOptions(completionOptions);

    let messages = _messages;

    // If not precompiled, compile the chat messages
    if (!messageOptions?.precompiled) {
      const { compiledChatMessages } = compileChatMessages({
        modelName: completionOptions.model,
        msgs: _messages,
        knownContextLength: correctedContextLength(
          this.planningContextLength,
          completionOptions.model,
        ),
        contextLengthUnknown: windowIsStandIn(
          this.contextLengthSource,
          this.providerName,
        ),
        maxTokens: this.replyTokens(completionOptions.maxTokens),
        supportsImages: this.supportsImages(),
        tools: optionsWithOverrides.tools,
        ageing: this._ageing(),
        requiresAlternation: providerRequiresAlternation(this.providerName),
        contextClass: contextClassFor(this.apiBase),
      });

      messages = compiledChatMessages;
    }

    // The configured cap is what was asked for. The value that is sent has to
    // fit the model's published output limit and the room left in the window,
    // or the provider rejects the turn. A thinking raise may use the ceiling
    // but not pass it (requestBudget.ts). With no cap at all (a local server
    // that decides for itself) none is sent, so there is nothing to fit.
    if (completionOptions.maxTokens !== undefined) {
      const info = findLlmInfo(
        completionOptions.model,
        this.underlyingProviderName,
      );
      const budget = fitRequestMaxTokens({
        configured: completionOptions.maxTokens,
        // A local server's cap is its own, not a name match's
        modelMax: this.serverOwnsLimits ? undefined : info?.maxCompletionTokens,
        window: correctedContextLength(
          this.planningContextLength,
          completionOptions.model,
        ),
        promptTokens: estimatePromptTokens(
          completionOptions.model,
          messages,
          optionsWithOverrides.tools,
        ),
        // A guessed window is not a limit: it must not shorten the reply
        // (Ollama's stand-in is the num_ctx it really sends, so it counts)
        windowIsStandIn: windowIsStandIn(
          this.contextLengthSource,
          this.providerName,
        ),
      });
      completionOptions = {
        ...completionOptions,
        maxTokens: budget.maxTokens,
        maxTokensCeiling: budget.ceiling,
      };
    }

    const messagesCopy = [...messages]; // templateMessages may modify messages.

    const prompt = this.templateMessages
      ? this.templateMessages(messagesCopy)
      : this._formatChatMessages(messagesCopy);

    if (logEnabled) {
      interaction?.logItem({
        kind: "startChat",
        messages,
        options: completionOptions,
        provider: this.providerName,
      });
      if (this.llmRequestHook) {
        this.llmRequestHook(completionOptions.model, prompt);
      }
    }

    // Performance optimization: Use arrays instead of string concatenation.
    // String concatenation in loops creates new string objects for each operation,
    // which is O(n²) for n chunks. Arrays with push() are O(1) per operation,
    // making the total O(n). We join() only once at the end.
    const thinking: string[] = [];
    const completion: string[] = [];
    let usage: Usage | undefined = undefined;
    let citations: null | string[] = null;
    // J15: what the request does and how fast, from its own stream. Started
    // again when the request goes out (after any /props probe below).
    let timer = new RequestTimer();
    // The request's line in the I/O record (ioRecord.ts): counts and
    // durations only, in memory only
    const io = new RequestIoTally(
      this.providerName,
      completionOptions.model,
      this.title,
    );

    try {
      if (this.templateMessages) {
        for await (const chunk of this._streamComplete(
          prompt,
          signal,
          completionOptions,
        )) {
          completion.push(chunk);
          timer.chunk({ role: "assistant", content: chunk });
          interaction?.logItem({
            kind: "chunk",
            chunk: chunk,
          });
          yield { role: "assistant", content: chunk };
        }
      } else {
        if (this.shouldUseOpenAIAdapter("streamChat") && this.openaiAdapter) {
          let body = toChatBody(messages, completionOptions, {
            includeReasoningField: this.supportsReasoningField,
            includeReasoningDetailsField: this.supportsReasoningDetailsField,
            includeReasoningContentField: this.supportsReasoningContentField,
          });
          body = this.modifyChatBody(body, completionOptions);
          // The Thinking menu's off, on or level (and Edit and Apply's off),
          // in the fields this local server reads
          body = await withLocalThinking(
            body,
            completionOptions,
            this.localThinkingServer(),
          );
          // llama.cpp and Strata report how far they are in a long prompt
          if (
            completionOptions.stream !== false &&
            (await streamsPromptProgress(
              this.apiBase,
              this.apiKey,
              fetch,
              this.requestOptions,
            ))
          ) {
            // Not an OpenAI field, so not in the SDK's type
            body = { ...body, return_progress: true } as unknown as typeof body;
          }

          if (logEnabled) {
            interaction?.logItem({
              kind: "startChat",
              messages,
              options: {
                ...completionOptions,
                requestBody: body,
              } as CompletionOptions,
              provider: this.providerName,
            });
            if (this.llmRequestHook) {
              this.llmRequestHook(completionOptions.model, prompt);
            }
          }

          const canUseResponses = this.canUseOpenAIResponses(completionOptions);
          const useStream = completionOptions.stream !== false;

          const startIterable = (): AsyncIterable<ChatMessage> => {
            if (canUseResponses) {
              return useStream
                ? this.responsesStream(messages, signal, completionOptions)
                : this.responsesNonStream(messages, signal, completionOptions);
            }
            return useStream
              ? this.openAIAdapterStream(body, signal, (c) => {
                  if (!citations) {
                    citations = c;
                  }
                })
              : this.openAIAdapterNonStream(body, signal);
          };
          const iterable = withRetryNotices(
            () =>
              retryStreamOnDroppedConnection(
                startIterable,
                signal,
                this.connectionRetryDelaysMs,
                reportRetryOf,
              ),
            retryNoticeMessage,
          );

          timer = new RequestTimer();
          for await (const chunk of iterable) {
            // Not part of the reply: passed on, not logged or timed
            if (isRetryNoticeMessage(chunk)) {
              io.retryNotice(chunk);
              yield chunk;
              continue;
            }
            const result = this.processChatChunk(
              withTiming(chunk, timer),
              interaction,
            );
            completion.push(...result.completion);
            thinking.push(...result.thinking);
            if (result.usage !== null) {
              usage = result.usage;
            }
            yield result.chunk;
          }
        } else {
          if (logEnabled) {
            interaction?.logItem({
              kind: "startChat",
              messages,
              options: completionOptions,
              provider: this.providerName,
            });
            if (this.llmRequestHook) {
              this.llmRequestHook(completionOptions.model, prompt);
            }
          }

          timer = new RequestTimer();
          for await (const chunk of withRetryNotices(
            () =>
              retryStreamOnDroppedConnection(
                () => this._streamChat(messages, signal, completionOptions),
                signal,
                this.connectionRetryDelaysMs,
                reportRetryOf,
              ),
            retryNoticeMessage,
          )) {
            // Not part of the reply: passed on, not logged or timed
            if (isRetryNoticeMessage(chunk)) {
              io.retryNotice(chunk);
              yield chunk;
              continue;
            }
            const result = this.processChatChunk(
              withTiming(chunk, timer),
              interaction,
            );
            completion.push(...result.completion);
            thinking.push(...result.thinking);
            if (result.usage !== null) {
              usage = result.usage;
            }
            yield result.chunk;
          }
        }
      }

      if (citations) {
        const cits = citations as string[];
        interaction?.logItem({
          kind: "message",
          message: {
            role: "assistant",
            content: `\n\nCitations:\n${cits.map((c: string, i: number) => `${i + 1}: ${c}`).join("\n")}\n\n`,
          },
        });
      }

      const timing = timer.finish(usage);
      status = this._logEnd(
        completionOptions.model,
        prompt,
        completion.join(""),
        thinking.join(""),
        interaction,
        usage,
        undefined,
        timing,
      );
      io.end(status, timing, usage);
    } catch (e) {
      this._learnFromContextOverflow(e, completionOptions.model, messages);
      Logger.error(e as Error, {
        context: "llm_stream_chat",
        model: completionOptions.model,
        provider: this.providerName,
        useOpenAIAdapter: this.shouldUseOpenAIAdapter("streamChat"),
        streamEnabled: completionOptions.stream !== false,
        templateMessages: !!this.templateMessages,
      });

      const timing = timer.finish(usage, { stopped: true });
      status = this._logEnd(
        completionOptions.model,
        prompt,
        completion.join(""),
        thinking.join(""),
        interaction,
        usage,
        e,
        timing,
      );
      io.end(status, timing, usage);
      throw await this.asLocalServerError(e);
    } finally {
      if (status === "in_progress") {
        const timing = timer.finish(usage, { stopped: true });
        io.end(
          this._logEnd(
            completionOptions.model,
            prompt,
            completion.join(""),
            undefined,
            interaction,
            usage,
            "cancel",
            timing,
          ),
          timing,
          usage,
        );
      }
    }
    /*
  TODO: According to: https://docs.anthropic.com/en/docs/build-with-claude/extended-thinking
  During tool use, you must pass thinking and redacted_thinking blocks back to the API,
  and you must include the complete unmodified block back to the API. This is critical
  for maintaining the model's reasoning flow and conversation integrity.

  On the other hand, adding thinking and redacted_thinking blocks are ignored on subsequent
  requests when not using tools, so it's the simplest option to always add to history.
  */

    if (!signal.aborted) {
      await this._learnFromUsage(
        completionOptions.model,
        messages,
        optionsWithOverrides.tools,
        usage,
      );
    }

    // K4: a local Strata server that did not say in the stream how much of
    // the prompt it took from its cache says it in /metrics, read once now
    const serverCache =
      usage &&
      (usage as Usage).promptTokensDetails?.cachedTokens === undefined &&
      !signal.aborted
        ? await strataRequestCache(this.apiBase, {
            startedAt,
            promptTokens: (usage as Usage).promptTokens,
          })
        : undefined;

    return {
      modelTitle: this.title ?? completionOptions.model,
      modelProvider: this.underlyingProviderName,
      ...reasoningLogFields(completionOptions),
      prompt,
      completion: completion.join(""),
      ...(serverCache && {
        serverCache: {
          promptTokens: serverCache.promptTokens,
          reused: serverCache.reused,
          ...(serverCache.promptRead !== undefined && {
            promptRead: serverCache.promptRead,
          }),
          ...(serverCache.promptMs !== undefined && {
            promptMs: serverCache.promptMs,
          }),
        },
      }),
    };
  }

  getBatchedChunks(chunks: string[]): string[][] {
    const batchedChunks = [];

    for (let i = 0; i < chunks.length; i += this.maxEmbeddingBatchSize) {
      batchedChunks.push(chunks.slice(i, i + this.maxEmbeddingBatchSize));
    }

    return batchedChunks;
  }

  async embed(chunks: string[]): Promise<number[][]> {
    this.assertCredentialsResolved();
    const batches = this.getBatchedChunks(chunks);

    return (
      await Promise.all(
        batches.map(async (batch) => {
          if (batch.length === 0) {
            return [];
          }

          const embeddings = await withExponentialBackoff<number[][]>(
            async () => {
              if (this.shouldUseOpenAIAdapter("embed") && this.openaiAdapter) {
                const result = await this.openaiAdapter.embed({
                  model: this.model,
                  input: batch,
                });
                return result.data.map((chunk) => chunk.embedding);
              }

              return await this._embed(batch);
            },
          );

          return embeddings;
        }),
      )
    ).flat();
  }

  async rerank(query: string, chunks: Chunk[]): Promise<number[]> {
    this.assertCredentialsResolved();
    if (this.shouldUseOpenAIAdapter("rerank") && this.openaiAdapter) {
      const results = await this.openaiAdapter.rerank({
        model: this.model,
        query,
        documents: chunks.map((chunk) => chunk.content),
      });

      // Standard OpenAI format
      if (results.data && Array.isArray(results.data)) {
        return results.data
          .sort((a, b) => a.index - b.index)
          .map((result) => result.relevance_score);
      }

      throw new Error(
        `Unexpected rerank response format from ${this.providerName}. ` +
          `Expected 'data' array but got: ${JSON.stringify(Object.keys(results))}`,
      );
    }

    throw new Error(
      `Reranking is not supported for provider type ${this.providerName}`,
    );
  }

  protected async *_streamComplete(
    prompt: string,
    signal: AbortSignal,
    options: CompletionOptions,
  ): AsyncGenerator<string> {
    throw new Error("Not implemented");
  }

  protected async *_streamChat(
    messages: ChatMessage[],
    signal: AbortSignal,
    options: CompletionOptions,
  ): AsyncGenerator<ChatMessage> {
    if (!this.templateMessages) {
      throw new Error(
        "You must either implement templateMessages or _streamChat",
      );
    }

    for await (const chunk of this._streamComplete(
      this.templateMessages(messages),
      signal,
      options,
    )) {
      yield { role: "assistant", content: chunk };
    }
  }

  protected async _complete(
    prompt: string,
    signal: AbortSignal,
    options: CompletionOptions,
  ) {
    let completion = "";
    for await (const chunk of this._streamComplete(prompt, signal, options)) {
      completion += chunk;
    }
    return completion;
  }

  protected async _embed(chunks: string[]): Promise<number[][]> {
    throw new Error(
      `Embedding is not supported for provider type ${this.providerName}`,
    );
  }

  countTokens(text: string): number {
    return countTokens(text, this.model);
  }

  public renderPromptTemplate(
    template: PromptTemplate,
    history: ChatMessage[],
    otherData: Record<string, string>,
    canPutWordsInModelsMouth = false,
  ): string | ChatMessage[] {
    if (typeof template === "string") {
      const data: any = {
        history: history,
        ...otherData,
      };
      if (history.length > 0 && history[0].role === "system") {
        data.system_message = history.shift()!.content;
      }

      const compiledTemplate = Handlebars.compile(template);
      return compiledTemplate(data);
    }
    const rendered = template(history, {
      ...otherData,
      supportsCompletions: this.supportsCompletions() ? "true" : "false",
      supportsPrefill: this.supportsPrefill() ? "true" : "false",
    });
    if (
      typeof rendered !== "string" &&
      rendered[rendered.length - 1]?.role === "assistant" &&
      !canPutWordsInModelsMouth
    ) {
      // Some providers don't allow you to put words in the model's mouth
      // So we have to manually compile the prompt template and use
      // raw /completions, not /chat/completions
      const templateMessages = autodetectTemplateFunction(
        this.model,
        this.providerName,
        autodetectTemplateType(this.model),
      );
      if (templateMessages) {
        return templateMessages(rendered);
      }
    }
    return rendered;
  }
}
