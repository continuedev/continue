import { fetchwithRequestOptions } from "@continuedev/fetch";
import fs from "node:fs";
import path from "node:path";
import * as URI from "uri-js";
import { v4 as uuidv4 } from "uuid";

import { CompletionProvider } from "./autocomplete/CompletionProvider";
import {
  openedFilesLruCache,
  prevFilepaths,
} from "./autocomplete/util/openedFilesLruCache";
import { ConfigHandler } from "./config/ConfigHandler";
import {
  getModelBlockWithLayers,
  previewModelEdit,
  saveModelEdit,
} from "./config/modelEdit/modelBlockEdit";
import {
  convertConnectionToAccount,
  saveAccountSetup,
} from "./config/providers/accountSetup";
import {
  getGlobalModelsPath,
  loadModelCatalog,
} from "./config/providers/modelsFile";
import { addModel, deleteModel } from "./config/util";
import { listCatalog, saveModelRoles } from "./config/yaml/saveModelRoles";
import { saveModeModels } from "./config/yaml/saveModeModels";
import { saveRulesByMode } from "./config/yaml/saveRulesByMode";
import { saveToolDialect } from "./config/yaml/saveToolDialect";
import {
  setElicitationAsker,
  setElicitationNoticeSink,
  setQuestionsLevel,
} from "./context/mcp/mcpElicitation";
import { createIdeElicitationAsker } from "./context/mcp/mcpElicitationIde";
import {
  createNativeElicitationAsker,
  wantsNativeQuestions,
} from "./context/mcp/mcpElicitationNative";
import { DevDataSqliteDb } from "./data/devdataSqlite";
import { DataLogger } from "./data/log";
import { CodebaseIndexer } from "./indexing/CodebaseIndexer";
import DocsService from "./indexing/docs/DocsService";
import {
  BedrockMetadataTracker,
  withQuotaWarnings,
} from "./llm/bedrockMetadata";
import { ensureBedrockPriceList } from "./llm/bedrockPriceList";
import type { CommunityCatalog } from "./llm/communityCatalog";
import {
  createCommunityRefresher,
  loadCommunityPrices,
  needsCommunityPrice,
  pullCommunityCatalog,
  readCommunityCatalog,
} from "./llm/communityCatalogStore";
import { countingSafetyBuffer, outputReserve } from "./llm/contextThresholds";
import { countTokens } from "./llm/countTokens";
import { fetchModels } from "./llm/fetchModels";
import { ioMonitor } from "./llm/ioRecord";
import {
  firstAttempt,
  rememberLearned,
  usableLearnedFacts,
} from "./llm/learnedLimits";
import Bedrock from "./llm/llms/Bedrock";
import { globalProfileStatus } from "./llm/llms/bedrockHelpers";
import BedrockMantle, { mantleRegionError } from "./llm/llms/BedrockMantle";
import { zeroQuotaWarning } from "./llm/llms/bedrockQuotas";
import Lemonade from "./llm/llms/Lemonade";
import Ollama from "./llm/llms/Ollama";
import {
  detectLocalServers,
  isLocalApiBase,
  serverCapabilities,
  serverConcurrency,
} from "./llm/localServers";
import { withLocalRequestGate } from "./llm/localRequestGate";
import {
  createOpenRouterRefresher,
  underTestRunner,
  type ModelCatalogRefresher,
} from "./llm/modelCatalogRefresh";
import {
  loadOpenRouterPrices,
  modelInfoFetchBlocked,
  pullOpenRouterCatalog,
  readModelCatalogSettings,
  readOpenRouterCatalog,
  saveModelCatalogSettings,
} from "./llm/modelCatalogStore";
import {
  createSelectedModelRefresher,
  targetKey,
  type RefreshTarget,
  type SelectedModelRefresher,
} from "./llm/providerModelRefresh";
import { refreshServerFacts } from "./llm/serverFactsStore";
import { EditAggregator } from "./nextEdit/context/aggregateEdits";
import { createNewPromptFileV2 } from "./promptFiles/createNewPromptFile";
import { BuiltInToolNames } from "./tools/builtIn";
import { callTool } from "./tools/callTool";
import { toolForPolicy } from "./tools/definitions/sessionMessaging";
import { workingDirectoryFor } from "./tools/implementations/runTerminalCommand";
import { effectiveCwdForPolicy } from "./tools/implementations/terminalCwd";
import { readArgsForTool } from "./tools/parseArgs";
import {
  readUserAdditionalFolders,
  withAdditionalFolders,
} from "./tools/permissions/additionalFolders";
import { recordAutoAnswer } from "./tools/permissions/audit/autoAnswer";
import { getAuditTrail } from "./tools/permissions/audit/global";
import {
  auditPolicyOf,
  clampPolicy,
  recordPolicyDecision,
  recordReviewDecision,
} from "./tools/permissions/audit/hook";
import { registerAuditListHandlers } from "./tools/permissions/audit/listingHandlers";
import { machineAuditHost } from "./tools/permissions/audit/listingHost";
import { registerAuditOverview } from "./tools/permissions/audit/overviewHandler";
import { registerShadowSettingsHandlers } from "./tools/permissions/audit/shadowSettingsHandlers";
import { terminalEndOf } from "./tools/permissions/audit/terminalEnd";
import { autoReviewToolCall } from "./tools/permissions/auto/handler";
import { IdeShadow } from "./tools/permissions/auto/shadowIde";
import { AutoReviewSessions } from "./tools/permissions/auto/state";
import { listEffectiveRules } from "./tools/permissions/effectiveRules";
import { evaluateToolPolicyWithRules } from "./tools/permissions/evaluate";
import { uriToPath } from "./tools/permissions/names";
import { builtinRuleOn, type PolicyLevels } from "./tools/permissions/policy";
import {
  previewPolicySave,
  savePolicyWithConfirmation,
} from "./tools/permissions/policySave";
import {
  readRuleSources,
  readUserTrustedDomains,
  ruleSourcesOfLoadedConfig,
} from "./tools/permissions/readRuleSources";
import { recordedDecisions } from "./tools/permissions/recordedDecisions";
import {
  recordRefusal,
  recordResult,
  refusalSteer,
  resultSteer,
} from "./tools/permissions/repeatGuard";
import {
  confirmInIde,
  registerRuleEditorHandlers,
  undoAvailable,
} from "./tools/permissions/ruleEditorHandlers";
import { builtinSwitchOff } from "./tools/permissions/secretSwitch";
import {
  diffPolicySettings,
  recordFileEdits,
  recordSettingChanges,
  rememberSettings,
} from "./tools/permissions/settingChanges";
import { readPolicyFile } from "./tools/permissions/settingsFile";
import {
  suggestAllowRule,
  withLoosensCheck,
} from "./tools/permissions/suggest";
import { taintInput } from "./tools/permissions/taint/taintWiring";
import { testToolCall } from "./tools/permissions/testToolCall";
import { initTreeSitterBash } from "./tools/permissions/treeSitterBash";
import { readUserEnvNames } from "./tools/permissions/userEnvNames";
import { readUserLargeChangeLines } from "./tools/permissions/userLimits";
import { readUserReviewerPrompt } from "./tools/permissions/userReviewerPrompt";
import { forgetWebGrants, webGrantsFor } from "./tools/permissions/webGrants";
import { readUserHostAllow } from "./tools/permissions/webHostRules";
import { webCallContext } from "./tools/permissions/webPolicy";
import { deputyWorkspace } from "./tools/permissions/workspaceRoots";
import { unknownToolResult } from "./tools/unknownTool";
import { ChatDescriber } from "./util/chatDescriber";
import { judgeCheckpointFile } from "./util/checkpoints";
import {
  commandOutputOf,
  commandsEndNotices,
  stopCommandById,
  watchCommands,
  commandsList,
} from "./util/commandHandlers";
import {
  listCommands,
  markBackground,
  findCommand,
} from "./util/commandOutputStore";
import {
  compactConversation,
  summarizeConversation,
} from "./util/conversationCompaction";
import { editorDisclosure } from "./util/environmentDetail";
import { editorFileFilter, turnContextOf } from "./util/environmentEditor";
import {
  EDITOR_SURFACE,
  editorSessionEnvironment,
} from "./util/environmentSession";
import { getFetchLog } from "./util/fetchRecord";
import { GlobalContext } from "./util/GlobalContext";
import historyManager, {
  damagedSessionNotice,
  divergedSessionNotice,
  newerSessionNotice,
} from "./util/history";
import {
  describeListedLimits,
  limitsFromModelsBody,
} from "./util/listedModelLimits";
import { runAuditedLoopCheck } from "./util/loopCheckRun";
import {
  acceptCapacityLimit,
  clearCapacityLimit,
  recordCapacityFailure,
} from "./util/measuredCapacity";
import { probeStatusFor } from "./util/measuredFacts";
import { liveFromFetched } from "./util/modelRetirement";
import { modelToolFetch } from "./util/modelToolFetch";
import { reasoningOptionsForEffort } from "./util/modelUse";
import { getOllamaShowHint } from "./util/ollamaShowHint";
import {
  openAICompatBase,
  testOpenAICompatConnection,
} from "./util/openaiCompatTest";
import {
  editConfigFile,
  getConfigYamlPath,
  getContinueGlobalPath,
  getEditableConfigYamlPath,
  getGlobalFolderWithName,
  migrateV1DevDataFiles,
} from "./util/paths";
import { localPathOrUriToPath, localPathToUri } from "./util/pathToUri";
import {
  isDismissed,
  recordLive,
  recordLiveMany,
} from "./util/retirementNoticeState";
import {
  currentNotice,
  dismissCurrentNotice,
  noticesFor,
} from "./util/retirementStartup";
import { SESSION_LOG_STORAGE_DEFAULT } from "./util/sessionLog";
import { searchSessions, titlesOf } from "./util/sessionSearch";
import {
  appendStuckNoteToResult,
  stuckNoteForIdeCall,
} from "./util/stuckNoteHistory";
import { executionShell, remoteNameOf } from "./util/shell";
import {
  credentialUrlNames,
  getTerminalEnvironmentStatus,
} from "./util/terminalEnvironment";
import { readUserGuidance } from "./util/userGuidance";
import { saveUserTerminalSettings } from "./util/userTerminalSettings";
import {
  getWebSpotlightStatus,
  saveUserWebSpotlight,
} from "./util/userWebSettings";
import { getWebConfig } from "./util/webConfig";
import { isIgnoreFile } from "./util/workspaceDirs";
import { ideInWorkspace } from "./util/workspaceOverride";
import {
  applyPatch,
  createItemWorktree,
  dirtyFiles,
  execFileGit,
  removeStaleItemWorktree,
  removeWorktree,
  worktreePatch,
} from "./util/worktree";

import {
  isProcessBackgrounded,
  killTerminalProcess,
  markProcessAsBackgrounded,
} from "./util/processTerminalStates";
import { getSymbolsForManyFiles } from "./util/treeSitter";
import { TTS } from "./util/tts";

import {
  CompleteOnboardingPayload,
  ContextItemId,
  ContextItemWithId,
  IdeSettings,
  InternalMcpOptions,
  McpOauthSettings,
  ModelDescription,
  Position,
  RangeInFile,
  ToolCall,
  type ChatMessage,
  type ContextItem,
  type IDE,
  type ILLM,
  type LLMFullCompletionOptions,
  type RequestOptions,
} from ".";
import type { BaseLLM } from "./llm";
import type { ProviderModelFacts } from "./util/providerModelLookup";

import { ConfigYaml } from "@continuedev/config-yaml";
import { getDiffFn, GitDiffCache } from "./autocomplete/snippets/gitDiffCache";
import { stringifyMcpPrompt } from "./commands/slash/mcpSlashCommand";
import { annotateAwsProfileKinds } from "./config/awsProfileKind";
import { createNewAssistantFile } from "./config/createNewAssistantFile";
import {
  existingMcpServerNames,
  currentSettingsEnv,
  importMcpServers,
  previewImport,
  readGlobalConfigYaml,
} from "./config/importClineMcp";
import { discoverImportSources } from "./config/mcpImport/sources";
import {
  isColocatedRulesFile,
  isContinueAgentConfigFile,
  isContinueConfigRelatedUri,
} from "./config/loadLocalAssistants";
import { CodebaseRulesCache } from "./config/markdown/loadCodebaseRules";
import { registerMcpWizardHandlers } from "./config/mcpWizard/protocolHandlers";
import { setupLocalConfig } from "./config/onboarding";
import { openSecretLocation } from "./config/openSecretLocation";
import {
  moveCredentialsToSecrets,
  requestHasCredentials,
} from "./config/providers/modelCredentials";
import {
  ConfigFileContent,
  deleteProviderInstance,
  findPlaintextKeys,
  listProviderInstances,
  movePlaintextKeys,
  saveProviderInstance,
} from "./config/providers/providerInstances";
import {
  getGlobalProvidersPath,
  loadProviderInstances,
  readWorkspaceProvidersFiles,
} from "./config/providers/providersFile";
import {
  ProviderSetupError,
  readProviderConnections,
  removeProviderConnection,
  saveProviderModelsNamed,
  validateSaveRequest,
} from "./config/providerSetup";
import { reloadConfigWhenLearned } from "./config/reloadConfigWhenLearned";
import { coalesceRuns } from "./util/coalesceRuns";
import {
  annotateKeyStorage,
  isSecureStorageAvailable,
  moveEnvSecretToSecureStorage,
  removeEnvSecret,
  storeSecret,
} from "./config/secretStorage";
import {
  createNewGlobalRuleFile,
  createNewWorkspaceBlockFile,
} from "./config/workspace/workspaceBlocks";
import { MCPManagerSingleton } from "./context/mcp/MCPManagerSingleton";
import { serveMcpStates } from "./context/mcp/mcpStatesProtocol";
import { performAuth, removeMCPAuth } from "./context/mcp/MCPOauth";
import { oauthOptionsFromSettings } from "./context/mcp/mcpOauthSettings";
import {
  forgetCheckedCall,
  noteCheckedTool,
} from "./context/mcp/mcpCallApprovals";
import { getToolPinStore, pinKey } from "./context/mcp/mcpToolPins";
import {
  createMcpEventFile,
  setMcpEventSink,
} from "./context/mcp/mcpEventFile";
import { stdioLogFor } from "./context/mcp/stdioLog";
import { myersDiff } from "./diff/myers";
import { ApplyAbortManager } from "./edit/applyAbortManager";
import { streamDiffLines } from "./edit/streamDiffLines";
import { shouldIgnore } from "./indexing/shouldIgnore";
import { walkDirCache } from "./indexing/walkDir";
import { localPrewarm, strataMetrics } from "./llm/localPrewarm";
import { LLMLogger } from "./llm/logger";
import { llmStreamChat } from "./llm/streamChat";
import { BeforeAfterDiff } from "./nextEdit/context/diffFormatting";
import { processSmallEdit } from "./nextEdit/context/processSmallEdit";
import { PrefetchQueue } from "./nextEdit/NextEditPrefetchQueue";
import { NextEditProvider } from "./nextEdit/NextEditProvider";
import type { FromCoreProtocol, ToCoreProtocol } from "./protocol";
import { OnboardingModes } from "./protocol/core";
import type { IMessenger, Message } from "./protocol/messenger";
import { loadSubagentDefinitions } from "./subagents/loadSubagents";
import { ContinueError, ContinueErrorReason } from "./util/errors";
import { shareSession } from "./util/historyUtils";
import { Logger } from "./util/Logger.js";
import { formatToolCheckTiming } from "./tools/checkTiming";
import { MessageAbortControllers } from "./util/messageAbortControllers";
import { webContentStore } from "./util/web/contentStore";
import { setWebAgentVersion } from "./web/webHeaders";

/**
 * The folder the permission layer judges a call against. For a terminal
 * command that is the folder it was asked to run in (`cwd`), so a relative
 * path in the command is read from where it really runs; for every other tool
 * it is the workspace's first folder, as before.
 */
function terminalCwdForPolicy(
  toolName: string,
  parsedArgs: Record<string, unknown>,
  dirs: string[],
): string | undefined {
  const first = uriToPath(dirs[0]);
  if (first === undefined) return undefined;
  if (toolName !== BuiltInToolNames.RunTerminalCommand) return first;
  return effectiveCwdForPolicy(parsedArgs?.cwd, {
    defaultCwd: first,
    workspaceRoots: dirs.flatMap((d) => {
      const p = uriToPath(d);
      return p === undefined ? [] : [p];
    }),
  });
}

export class Core {
  configHandler: ConfigHandler;
  codeBaseIndexer: CodebaseIndexer;
  completionProvider: CompletionProvider;
  nextEditProvider: NextEditProvider;
  private docsService: DocsService;
  private globalContext = new GlobalContext();
  private autoReviewSessions = new AutoReviewSessions();
  private shadowIde = new IdeShadow();
  llmLogger = new LLMLogger();

  /** The background OpenRouter list refresh (not started in tests). */
  private modelCatalogRefresher?: ModelCatalogRefresher;
  private selectedModelRefresher?: SelectedModelRefresher;
  private selectedChatModel?: ILLM;
  /** The background community catalogue refresh (not started in tests). */
  private communityCatalogRefresher?: ModelCatalogRefresher<CommunityCatalog>;
  /** Prices and quotas for the selected Bedrock model (not started in tests). */
  private bedrockMetadata?: BedrockMetadataTracker;
  private messageAbortControllers = new MessageAbortControllers();
  /** The running `tools/call`s, by tool call id, for `tools/cancel`. */
  private toolCallAborts = new MessageAbortControllers();
  private addMessageAbortController(
    id: string,
    sessionId?: string,
    blocksBusy = true,
  ): AbortController {
    return this.messageAbortControllers.add(id, sessionId, blocksBusy);
  }
  private abortById(messageId: string) {
    this.messageAbortControllers.abort(messageId);
  }

  /** In-flight summarize/compact per session, so a second request joins. */
  private sessionCompaction = new Map<
    string,
    { index: number; work: Promise<string> }
  >();

  abortAllInFlight(): void {
    this.messageAbortControllers.abortAll();
    this.toolCallAborts.abortAll();
  }

  /** One summary request per session and span; a second caller joins it. */
  private summaryForSession(params: {
    sessionId: string;
    index: number;
    historyManager: typeof historyManager;
    currentModel: ILLM;
    conversationPrefix?: {
      messages: ChatMessage[];
      options: LLMFullCompletionOptions;
    };
    signal: AbortSignal;
  }): Promise<string> {
    const existing = this.sessionCompaction.get(params.sessionId);
    if (existing && existing.index === params.index) return existing.work;
    const work = withLocalRequestGate(
      params.currentModel.apiBase,
      params.signal,
      () =>
        summarizeConversation({
          sessionId: params.sessionId,
          index: params.index,
          historyManager: params.historyManager,
          currentModel: params.currentModel,
          conversationPrefix: params.conversationPrefix,
          signal: params.signal,
        }),
    ).finally(() => {
      const current = this.sessionCompaction.get(params.sessionId);
      if (current?.work === work) {
        this.sessionCompaction.delete(params.sessionId);
      }
    });
    this.sessionCompaction.set(params.sessionId, {
      index: params.index,
      work,
    });
    return work;
  }

  sessionIsBusy(sessionId: string): boolean {
    return (
      this.messageAbortControllers.busyFor(sessionId) ||
      this.toolCallAborts.busyFor(sessionId)
    );
  }

  invoke<T extends keyof ToCoreProtocol>(
    messageType: T,
    data: ToCoreProtocol[T][0],
  ): ToCoreProtocol[T][1] {
    return this.messenger.invoke(messageType, data);
  }

  send<T extends keyof FromCoreProtocol>(
    messageType: T,
    data: FromCoreProtocol[T][0],
    messageId?: string,
  ): string {
    return this.messenger.send(messageType, data, messageId);
  }

  // TODO: It shouldn't actually need an IDE type, because this can happen
  // through the messenger (it does in the case of any non-VS Code IDEs already)
  constructor(
    private readonly messenger: IMessenger<ToCoreProtocol, FromCoreProtocol>,
    private readonly ide: IDE,
  ) {
    try {
      // Ensure .continuous directory is created
      migrateV1DevDataFiles();

      // What happens to each MCP server over time, kept in a capped file that
      // survives a reload (core/context/mcp/mcpEventFile.ts)
      setMcpEventSink(createMcpEventFile(getContinueGlobalPath()));

      // A second reader of POSIX commands for the read-only classifier. It
      // loads in the background and changes nothing if it cannot: the strict
      // scanner stands alone.
      void initTreeSitterBash();

      const ideInfoPromise = messenger.request("getIdeInfo", undefined);
      const ideSettingsPromise = messenger.request("getIdeSettings", undefined);
      // Sessions saved before the config has loaded use the setting as stored
      historyManager.setSessionLog(
        this.globalContext.getSharedConfig().sessionLogStorage ??
          SESSION_LOG_STORAGE_DEFAULT,
      );
      this.configHandler = new ConfigHandler(this.ide, this.llmLogger);
      reloadConfigWhenLearned(this.configHandler);

      this.docsService = DocsService.createSingleton(
        this.configHandler,
        this.ide,
        this.messenger,
      );

      // One reload at a time for MCP changes, a burst folded into one after
      // it; a tool check does not wait for it (the change is a server's
      // tools, not a rule), and uses the config loaded before
      const reloadForMcp = coalesceRuns(() =>
        this.configHandler.reloadConfig(
          "MCP Connections refreshed",
          undefined,
          {
            toolCheckGraceMs: 0,
          },
        ),
      );
      serveMcpStates(this.messenger);
      MCPManagerSingleton.getInstance().onConnectionsRefreshed = () => {
        reloadForMcp();

        // Refresh @mention dropdown submenu items for MCP providers
        const mcpManager = MCPManagerSingleton.getInstance();
        const mcpProviderNames = Array.from(mcpManager.connections.keys()).map(
          (mcpId) => `mcp-${mcpId}`,
        );

        if (mcpProviderNames.length > 0) {
          this.messenger.send("refreshSubmenuItems", {
            providers: mcpProviderNames,
          });
        }
      };

      this.codeBaseIndexer = new CodebaseIndexer(
        this.configHandler,
        this.ide,
        this.messenger,
        this.globalContext.get("indexingPaused"),
      );

      this.configHandler.onConfigUpdate((result) => {
        historyManager.setSessionLog(
          result.config?.ui?.sessionLogStorage ?? SESSION_LOG_STORAGE_DEFAULT,
        );
        void this.offerToMovePlaintextKeys();
        this.selectedChatModel =
          result.config?.selectedModelByRole.chat ?? undefined;
        this.selectedModelRefresher?.select(
          refreshTargetOf(this.selectedChatModel),
        );
        void this.learnUnknownWindow(this.selectedChatModel);
        void this.refreshLocalServerFacts(this.selectedChatModel);
        void (async () => {
          const serializedResult =
            await this.configHandler.getSerializedConfig();
          this.messenger.send("configUpdate", {
            result: serializedResult,
            profileId:
              this.configHandler.currentProfile?.profileDescription.id || null,
            profiles: this.configHandler.profileDescriptions,
          });

          if (await this.codeBaseIndexer.wasAnyOneIndexAdded()) {
            await this.codeBaseIndexer.refreshCodebaseIndex(
              await this.ide.getWorkspaceDirs(),
            );
          }

          // update additional submenu context providers registered via VSCode API
          const additionalProviders =
            this.configHandler.getAdditionalSubmenuContextProviders();
          if (additionalProviders.length > 0) {
            this.messenger.send("refreshSubmenuItems", {
              providers: additionalProviders,
            });
          }
        })();
      });

      // Dev Data Logger
      const dataLogger = DataLogger.getInstance();
      dataLogger.core = this;
      dataLogger.ideInfoPromise = ideInfoPromise;
      // The release the web User-Agent names (major.minor only)
      void ideInfoPromise
        .then((info) => setWebAgentVersion(info?.extensionVersion))
        .catch(() => undefined);
      dataLogger.ideSettingsPromise = ideSettingsPromise;

      void ideSettingsPromise.then((ideSettings) => {
        // Index on initialization
        void this.ide.getWorkspaceDirs().then(async (dirs) => {
          // Respect pauseCodebaseIndexOnStart user settings
          if (ideSettings.pauseCodebaseIndexOnStart) {
            this.codeBaseIndexer.paused = true;
            void this.messenger.request("indexProgress", {
              progress: 0,
              desc: "Initial Indexing Skipped",
              status: "paused",
            });
            return;
          }

          // Check for disableIndexing to prevent race condition
          const { config } = await this.configHandler.loadConfig();
          if (!config || config.disableIndexing) {
            void this.messenger.request("indexProgress", {
              progress: 0,
              desc: "Indexing is disabled",
              status: "disabled",
            });
            return;
          }

          void this.codeBaseIndexer.refreshCodebaseIndex(dirs);
        });
      });

      const getLlm = async () => {
        const { config } = await this.configHandler.loadConfig();
        if (!config) {
          return undefined;
        }
        return config.selectedModelByRole.autocomplete ?? undefined;
      };
      this.completionProvider = new CompletionProvider(
        this.configHandler,
        ide,
        getLlm,
        (e) => {},
        (..._) => Promise.resolve([]),
      );

      const codebaseRulesCache = CodebaseRulesCache.getInstance();
      void codebaseRulesCache
        .refresh(ide)
        .catch((e) =>
          Logger.error("Failed to initialize colocated rules cache"),
        )
        .then(() => {
          void this.configHandler.reloadConfig(
            "Initial codebase rules post-walkdir/load reload",
          );
        });
      this.nextEditProvider = NextEditProvider.initialize(
        this.configHandler,
        ide,
        getLlm,
        (e) => {},
        (..._) => Promise.resolve([]),
        "fineTuned",
      );

      this.registerMessageHandlers(ideSettingsPromise);
      this.registerSessionControlHandlers();
      this.registerSubagentHandlers();
      this.registerCommandHandlers();
      this.registerModelListHandlers();
      this.registerHistoryTrashHandlers();
      this.registerMcpElicitation();
      this.registerCompactionHandlers();
      this.registerMcpWizardHandlers();
      this.registerMcpPanelHandlers();
      this.registerEnvironmentHandlers();
    } catch (error) {
      Logger.error(error);
      throw error; // Re-throw to prevent partially initialized core
    }
  }

  /**
   * MCP servers that ask a question (a form) are answered in the chat of the
   * extension's webview; without a chat on screen they are cancelled
   * (core/context/mcp/mcpElicitationIde.ts).
   */
  private registerMcpElicitation() {
    const asker = createIdeElicitationAsker({
      // resolves when a live webview has the form (or "undelivered")
      sendElicit: (request) => this.messenger.request("mcp/elicit", request),
      sendWithdraw: (requestId) =>
        void this.messenger.send("mcp/elicit/withdraw", { requestId }),
    });
    setElicitationAsker(asker);
    // A question answered without asking the person is shown as a notice
    setElicitationNoticeSink(
      (notice) => void this.messenger.send("mcp/elicit/notice", notice),
    );
    this.messenger.on("mcp/elicit/ack", (msg) =>
      asker.acknowledge(msg.data.requestId),
    );
    this.messenger.on("mcp/elicit/answer", (msg) => {
      asker.answer(msg.data.requestId, msg.data.response);
    });
    // VS Code can ask with its own controls, which the chat's content cannot
    // reach: those replace the chat's form, and add url mode (a page opened
    // in the person's browser after they agree)
    void this.ide
      .getIdeInfo()
      .then((info) => {
        if (!wantsNativeQuestions(info.ideType, process.env)) return;
        setElicitationAsker(
          createNativeElicitationAsker({
            request: (r) => this.messenger.request("elicitNative", r),
            cancel: (requestId) =>
              void this.messenger.send("elicitNative/cancel", { requestId }),
          }),
        );
      })
      .catch(() => undefined);
  }

  /**
   * The session's environment (core/util/environmentSession.ts): gathered
   * once for a new session, a saved one sent back on resume.
   */
  private registerEnvironmentHandlers() {
    this.messenger.on("environment/session", async (msg) =>
      editorSessionEnvironment({
        saved: msg.data?.saved,
        workspaceDirs: () => this.ide.getWorkspaceDirs(),
        // A remote window: the system line says so, the shell is not known
        // here and the local git is not read (ENV15)
        remoteName: () => remoteNameOf(this.ide),
        // The first-message block names the editor and its version (ENV row editorName)
        editor: async () => {
          const info = await this.ide.getIdeInfo();
          return { name: info.name, version: info.version };
        },
        disclosure: editorDisclosure(),
      }),
    );
    // A message the person typed: the editor's state and the commands this
    // window started that still run, for the session's level. Paths and line
    // numbers only; the webview decides what changed and places the blocks.
    this.messenger.on("environment/turnContext", async (msg) => {
      const env = msg.data.environment;
      // The rollback switch, turned on during the session: nothing more is told
      if (editorDisclosure().mode === "legacy") return {};
      const roots = env.told?.roots ?? env.snapshot.workspace.roots ?? [];
      return turnContextOf({
        env,
        surface: EDITOR_SURFACE,
        attached: msg.data.attached,
        editorState: () => this.ide.getEditorState(),
        hidden: () => editorFileFilter(this.ide, roots),
        commands: () =>
          listCommands()
            .filter((c) => c.endedAt === undefined)
            .map((c) => ({
              id: c.id,
              toolCallId: c.toolCallId,
              command: c.command,
              startedAt: c.startedAt,
            })),
      });
    });
  }

  /**
   * The commands the agent started in this window: the list the webview
   * shows, the end notices it delivers to the agent at the next request, and
   * the person's stop (core/util/commandHandlers.ts).
   */
  private registerCommandHandlers() {
    this.messenger.on("commands/list", async (msg) =>
      commandsList(msg.data.sessionId),
    );
    this.messenger.on("commands/endNotices", async (msg) =>
      commandsEndNotices(msg.data.sessionId, msg.data.toolCallIds),
    );
    this.messenger.on("commands/stop", async (msg) =>
      stopCommandById(msg.data.sessionId, msg.data.id),
    );
    this.messenger.on("commands/output", async (msg) =>
      commandOutputOf(msg.data.sessionId, msg.data.id, msg.data.lines),
    );
    watchCommands(
      () => void this.messenger.send("commands/changed", undefined),
    );
  }

  /** Subagent definitions, read fresh for each run (see core/subagents). */
  private registerSubagentHandlers() {
    this.messenger.on("subagents/list", async () =>
      loadSubagentDefinitions(this.ide),
    );
  }

  /** The session trash and message-text search of the History page (NI10). */
  private registerHistoryTrashHandlers() {
    const on = this.messenger.on.bind(this.messenger);
    // Another window changed a session while this one had turns for it:
    // those were saved as a copy, and the chat says so in one sentence
    historyManager.onSessionDiverged((event) => {
      void this.messenger.send("history/diverged", {
        sessionId: event.sessionId,
        copyId: event.copyId,
        copyTitle: event.copyTitle,
        text: divergedSessionNotice(event),
      });
    });
    on("history/trash", (msg) => {
      // The session's fetched pages go with it, whether or not it is restored
      webContentStore.deleteSession(msg.data.id);
      return historyManager.trash(msg.data.id, { force: msg.data.force });
    });
    on("history/restore", (msg) => historyManager.restore(msg.data.id));
    on("history/loadOpen", (msg) => historyManager.loadOpen(msg.data.id));
    on("history/loadRange", (msg) =>
      historyManager.loadRange(msg.data.id, msg.data.from, msg.data.to),
    );
    on("history/archive", (msg) =>
      historyManager.setArchived(
        msg.data.id,
        msg.data.archived,
        typeof msg.data.at === "number" && Number.isFinite(msg.data.at)
          ? msg.data.at
          : Date.now(),
      ),
    );
    // The window's open set: what a cleanup elsewhere must leave alone
    on("history/open", (msg) => {
      historyManager.openSession(msg.data.id);
    });
    on("history/close", (msg) => historyManager.closeSession(msg.data.id));
    on("history/closeOthers", (msg) =>
      historyManager.closeOtherSessions(msg.data.keep),
    );
    on("history/pin", (msg) =>
      historyManager.setPinned(msg.data.id, msg.data.pinned),
    );
    on("history/rename", (msg) =>
      historyManager.rename(msg.data.id, msg.data.title),
    );
    // A live session's status from the window that runs it (multi-session)
    on("history/setRunFields", (msg) =>
      msg.data.onlyLeftOver
        ? historyManager.correctLeftOverStatus(
            msg.data.id,
            msg.data.fields ?? {},
          )
        : historyManager.setLiveStatus(
            msg.data.id,
            msg.data.fields ?? {},
            msg.data.backgroundUpTo,
          ),
    );
    on("history/lookup", (msg) => historyManager.lookup(msg.data));
    on("history/listTrash", () => historyManager.listTrash());
    on("history/deleteFromTrash", (msg) => {
      historyManager.deleteFromTrash(msg.data.id);
    });
    on("history/emptyTrash", () => {
      historyManager.emptyTrash();
    });
    on("history/search", (msg) =>
      searchSessions({
        query: msg.data.query,
        maxSessions: msg.data.maxSessions,
        maxResults: msg.data.maxResults,
        titles: titlesOf(historyManager.list({})),
      }),
    );
  }

  /** Live model lists, and the local servers running on this machine. */
  private registerModelListHandlers() {
    const on = this.messenger.on.bind(this.messenger);

    // Counts and durations per model since the app started; memory only
    on("ioMonitor/record", () => ioMonitor.snapshot());

    on("models/fetch", async (msg) => {
      try {
        const models = await fetchModels(
          msg.data.provider,
          msg.data.apiKey,
          msg.data.apiBase,
          (await this.configHandler.loadConfig()).config?.requestOptions,
        );
        // The list already carries `deprecated` / `retiresAt`: keep them for
        // the picker's and the config check's notices (no extra request).
        recordLiveMany(
          liveFromFetched(msg.data.provider, models),
          new Date().toISOString().slice(0, 10),
        );
        return models;
      } catch (error: any) {
        void this.ide.showToast("error", error.message);
        return [];
      }
    });

    // Cost figures use the downloaded prices, if there are any (a file read)
    loadOpenRouterPrices();

    // "Model information updates: Automatic" (the default): refresh the
    // OpenRouter list in the background when it is older than the interval.
    // Only a timer is set here; start-up and requests never wait for it.
    const requestOptions = async () =>
      (await this.configHandler.loadConfig()).config?.requestOptions;
    if (!underTestRunner()) {
      this.modelCatalogRefresher = createOpenRouterRefresher({
        requestOptions,
        log: (m) => console.warn(m),
      });
      this.modelCatalogRefresher.start();
      // The selected Anthropic or OpenAI model's own facts, from its
      // provider with the person's key; armed by the config update that
      // names the selected model, never at start-up itself
      this.selectedModelRefresher = createSelectedModelRefresher({
        log: (m) => console.warn(m),
        onUpdated: (target, facts) => this.applyModelFacts(target, facts),
      });
      // Prices and quotas for the selected Bedrock model
      this.startBedrockMetadata(requestOptions);
    }

    // The community catalogue (models.dev) is the last price source: its copy
    // is used when there is one (a file read), and with updates automatic it
    // is downloaded in the background only while a selected model has no
    // price from a better source (plans/research/provider-model-metadata.md).
    loadCommunityPrices();
    const unpricedSelection = async () => {
      const { config } = await this.configHandler.loadConfig();
      return [
        config?.selectedModelByRole.chat,
        config?.selectedModelByRole.reviewer,
      ].some(
        (m) =>
          !!m &&
          needsCommunityPrice({
            provider: m.providerName,
            model: m.model,
            apiBase: m.apiBase,
          }),
      );
    };
    if (!underTestRunner()) {
      this.communityCatalogRefresher = createCommunityRefresher({
        unpriced: unpricedSelection,
        requestOptions,
        log: (m) => console.warn(m),
      });
      this.communityCatalogRefresher.start();
    }

    on("modelCatalog/status", async () => {
      const cached = readOpenRouterCatalog();
      const community = readCommunityCatalog();
      const settings = readModelCatalogSettings();
      const refresh = this.modelCatalogRefresher?.getStatus();
      return {
        policy: settings.policy,
        refreshHours: settings.refreshHours,
        ...(refresh?.lastAttemptAt
          ? {
              lastAttempt: {
                at: refresh.lastAttemptAt,
                ...(refresh.lastError ? { error: refresh.lastError } : {}),
              },
            }
          : {}),
        ...(cached
          ? {
              openrouter: {
                fetchedAt: cached.fetchedAt,
                count: cached.models.length,
              },
            }
          : {}),
        ...(community
          ? {
              community: {
                fetchedAt: community.fetchedAt,
                count: community.prices.length,
              },
            }
          : {}),
      };
    });

    // The community copy for the window's cost figures; none when updates
    // are off
    on("modelCatalog/communityCached", async () => {
      if (readModelCatalogSettings().policy === "off") return null;
      const cached = readCommunityCatalog();
      return cached
        ? { fetchedAt: cached.fetchedAt, prices: cached.prices }
        : null;
    });

    // With updates off the bundled model data applies, not a copy kept from
    // before
    on("modelCatalog/cached", async () => {
      if (readModelCatalogSettings().policy === "off") return null;
      const cached = readOpenRouterCatalog();
      return cached
        ? { fetchedAt: cached.fetchedAt, models: cached.models }
        : null;
    });

    // Refresh now / Pull now: the person's own request. Refused only when
    // model information updates are off.
    on("modelCatalog/pull", async () => {
      const blocked = modelInfoFetchBlocked();
      if (blocked) return { ok: false as const, error: blocked };
      try {
        const catalog = await pullOpenRouterCatalog(await requestOptions());
        // The person's refresh also covers the community catalogue, but only
        // while a selected model has no better price; its failure does not
        // fail the refresh
        try {
          if (await unpricedSelection()) {
            await pullCommunityCatalog(await requestOptions());
          }
        } catch (e) {
          console.warn(
            `Community catalogue refresh failed: ${e instanceof Error ? e.message : String(e)}`,
          );
        }
        return {
          ok: true as const,
          fetchedAt: catalog.fetchedAt,
          models: catalog.models,
        };
      } catch (e: any) {
        return {
          ok: false as const,
          error: e instanceof Error ? e.message : String(e),
        };
      }
    });

    on("modelCatalog/setPolicy", async (msg) => ({
      saved: saveModelCatalogSettings({
        policy: msg.data.policy,
        refreshHours: msg.data.refreshHours,
      }),
    }));

    on("models/detectLocal", async () => detectLocalServers());

    on("models/catalog", async () => {
      const [catalog, accounts] = await Promise.all([
        loadModelCatalog(this.ide),
        loadProviderInstances(this.ide),
      ]);
      return listCatalog(catalog.models, accounts.providers);
    });

    on("config/setModelRoles", async ({ data: { updates } }) => {
      const saved = saveModelRoles(updates);
      if (saved) {
        await this.configHandler.reloadConfig(
          "Model roles changed (config/setModelRoles message)",
        );
      }
      return { saved };
    });

    // How many requests a chat model's own server takes at once (subagents)
    on("models/serverConcurrency", async ({ data: { title } }) => {
      const { config } = await this.configHandler.loadConfig();
      const llm = config?.modelsByRole.chat.find((m) => m.title === title);
      if (!llm?.apiBase) return undefined;
      return serverConcurrency(llm.apiBase, llm.apiKey);
    });
    // What the model's own server lists for it (window, output cap): asked
    // with the model's resolved key, for the Configure dialog. OpenAI-style
    // clients only (OpenAI-compatible servers, Bedrock Mantle).
    on("models/listedLimits", async ({ data: { title } }) => {
      try {
        const { config } = await this.configHandler.loadConfig();
        const llm = Object.values(config?.modelsByRole ?? {})
          .flat()
          .find((m) => m.title === title);
        const adapter = (
          llm as unknown as
            { openaiAdapter?: { list(): Promise<unknown[]> } } | undefined
        )?.openaiAdapter;
        if (!llm || !adapter) {
          return {
            ok: false as const,
            error: "This model's server has no model listing to read.",
          };
        }
        const limits = limitsFromModelsBody(
          { data: await adapter.list() },
          llm.model,
        );
        if (!limits) return { ok: true as const };
        const note = describeListedLimits(limits);
        return {
          ok: true as const,
          limits: { ...limits, ...(note ? { note } : {}) },
        };
      } catch (e) {
        return {
          ok: false as const,
          error: e instanceof Error ? e.message : String(e),
        };
      }
    });
  }

  /** Config files, provider accounts and plaintext key handling. */
  private registerProfileAndProviderHandlers() {
    const on = this.messenger.on.bind(this.messenger);

    const profileFileError = (e: unknown) => ({
      ok: false as const,
      error: e instanceof Error ? e.message : String(e),
    });

    on("config/createProfile", async (msg) => {
      try {
        const profileId = await this.configHandler.createProfile(msg.data);
        return { ok: true as const, profileId };
      } catch (e) {
        return profileFileError(e);
      }
    });

    on("config/renameProfile", async (msg) => {
      try {
        const profileId = await this.configHandler.renameProfile(
          msg.data.profileId,
          msg.data.name,
        );
        return { ok: true as const, profileId };
      } catch (e) {
        return profileFileError(e);
      }
    });

    on("config/deleteProfile", async (msg) => {
      try {
        await this.configHandler.deleteProfile(msg.data.profileId);
        return { ok: true as const };
      } catch (e) {
        return profileFileError(e);
      }
    });

    on("providers/list", async () => {
      return listProviderInstances(this.ide, {
        workspaceFiles: await readWorkspaceProvidersFiles(this.ide),
        configFiles: await this.configHandler.getLocalConfigFiles(),
        continueDir: getContinueGlobalPath(),
        secureStorageAvailable: await isSecureStorageAvailable(this.ide),
      });
    });

    on("providers/save", async (msg) => {
      const result = await saveProviderInstance(this.ide, msg.data, {
        continueDir: getContinueGlobalPath(),
        configFiles: await this.configHandler.getLocalConfigFiles(),
      });
      if (result.saved) {
        const storage = msg.data.key?.storage;
        if (storage === "secure" || storage === "env") {
          this.globalContext.update("preferredKeyStorage", storage);
        }
        await this.configHandler.reloadConfig(
          "Provider instance saved (providers/save message)",
        );
      }
      return result;
    });

    on("providers/delete", async (msg) => {
      const result = deleteProviderInstance(msg.data.name);
      if (result.deleted) {
        await this.configHandler.reloadConfig(
          "Provider instance deleted (providers/delete message)",
        );
      }
      return result;
    });

    on("config/convertConnectionToAccount", async (msg) => {
      const { provider, connection, accountName } = msg.data;
      try {
        const result = convertConnectionToAccount(
          provider,
          connection,
          accountName,
        );
        if (result.converted > 0) {
          await this.configHandler.reloadConfig(
            "Connection turned into an account (config/convertConnectionToAccount message)",
          );
        }
        return result;
      } catch (e) {
        return {
          converted: 0,
          error: e instanceof Error ? e.message : String(e),
        };
      }
    });

    // Settings > Providers: Remove. Only config.yaml entries go; the account
    // in providers.yaml and stored keys stay.
    on("config/removeProviderConnection", async (msg) => {
      const { provider, connection, account } = msg.data;
      try {
        const result = removeProviderConnection(
          { provider, connection: connection ?? {}, account },
          { models: getGlobalModelsPath() },
        );
        if (!result) {
          return {
            removed: [],
            error: "The selected config is not a local YAML file",
          };
        }
        if (result.removed.length > 0) {
          await this.configHandler.reloadConfig(
            "Provider connection removed (config/removeProviderConnection message)",
          );
        }
        return result;
      } catch (e) {
        return {
          removed: [],
          error: e instanceof Error ? e.message : String(e),
        };
      }
    });

    on("config/addConnectedModel", async (msg) => {
      const { connection, model } = msg.data;
      const name = msg.data.name?.trim() || model.trim();
      if (!connection || !model.trim()) {
        return { saved: false, error: "Choose a provider and a model." };
      }
      let edited = false;
      let duplicate = false;
      editConfigFile(
        (c) => c,
        (config) => {
          edited = true;
          const models = config.models ?? [];
          if (models.some((m: any) => m?.name === name)) {
            duplicate = true;
            return config;
          }
          return {
            ...config,
            models: [
              ...models,
              {
                name,
                connection,
                model: model.trim(),
                ...(msg.data.roles?.length ? { roles: msg.data.roles } : {}),
              } as any,
            ],
          };
        },
      );
      if (!edited) {
        return {
          saved: false,
          error: "The selected config is not a local YAML file.",
        };
      }
      if (duplicate) {
        return {
          saved: false,
          error: `This config already has a model named "${name}".`,
        };
      }
      await this.configHandler.reloadConfig(
        "Connected model added (config/addConnectedModel message)",
      );
      return { saved: true };
    });

    on("config/findPlaintextKeys", async () => {
      return {
        keys: findPlaintextKeys(await this.getKeyScanFiles()),
        secureStorageAvailable: await isSecureStorageAvailable(this.ide),
      };
    });

    on("config/movePlaintextKeys", async (msg) => {
      const result = await movePlaintextKeys(this.ide, msg.data.ids, {
        storage: msg.data.storage,
        continueDir: getContinueGlobalPath(),
      });
      if (result.moved.length > 0) {
        await this.configHandler.reloadConfig(
          "Plaintext keys moved (config/movePlaintextKeys message)",
        );
      }
      return result;
    });
  }

  /* eslint-disable max-lines-per-function */
  /**
   * Loop mode's parallel waves: the worktrees live in core (git runs here, in
   * the extension host); the gui asks for each step (core/util/worktree.ts).
   */
  private registerLoopWorktreeHandlers() {
    const on = this.messenger.on.bind(this.messenger);
    const worktreeDeps = {
      git: execFileGit,
      notify: (message: string) => {
        void this.ide.showToast("warning", message);
      },
    };
    on("loop/worktreeCreate", async ({ data }) => {
      // What a wave interrupted by a reload left on this item's branch goes
      // first; the new worktree takes the branch
      await removeStaleItemWorktree(
        data.repo,
        data.slug,
        data.itemId,
        worktreeDeps,
      );
      return createItemWorktree(data, worktreeDeps);
    });
    on("loop/worktreePatch", async ({ data }) =>
      worktreePatch(data, worktreeDeps),
    );
    on("loop/worktreeApply", async ({ data: { repo, patch, touchedSince } }) =>
      applyPatch(repo, patch, { touchedSince }, worktreeDeps),
    );
    on("loop/worktreeRemove", async ({ data: { repo, path, branch } }) =>
      removeWorktree(
        repo,
        { path, branch },
        { deleteBranch: true },
        worktreeDeps,
      ),
    );
    on("loop/dirtyFiles", async ({ data: { repo } }) =>
      dirtyFiles(repo, worktreeDeps),
    );
    // An item's check starts where a terminal command starts, not in the
    // editor's `subprocess`
    on("loop/runCheck", async ({ data: { command, callId } }) => {
      const where = workingDirectoryFor(
        await this.ide.getWorkspaceDirs(),
        undefined,
      );
      if (!where.ok) {
        return { exitCode: null, output: where.error, notRun: true as const };
      }
      return runAuditedLoopCheck(
        { command, callId },
        {
          trail: getAuditTrail(),
          decisions: recordedDecisions,
          cwd: where.cwd,
          remoteName: (await this.ide.getIdeInfo()).remoteName,
        },
      );
    });
  }

  /**
   * The settings file shared with the CLI, and the read-only Permissions
   * page: every rule in effect, and a call tried against them.
   */
  private registerPolicyHandlers() {
    const on = this.messenger.on.bind(this.messenger);
    // Not a policy handler: a method of its own would be one more statement
    // in registerMessageHandlers, which is at its limit
    // The person ended a running call (Stop, "end it"): tools that take an
    // abort signal (MCP calls) stop; the others finish on their own
    on("tools/cancel", ({ data: { toolCallId } }) => {
      this.toolCallAborts.abort(toolCallId);
    });

    on("policy/load", async () => ({
      ...readPolicyFile(policyFilePath()),
      // From config.yaml, so the settings show the threshold in use
      largeChangeLines: readUserLargeChangeLines(),
    }));

    on("policy/save", async ({ data }) => {
      const file = policyFilePath();
      const before = readPolicyFile(file).settings;
      try {
        // An edit of the file since the last look is its own entry, not this save's
        recordFileEdits(getAuditTrail(), before);
      } catch {
        // the audit never blocks a save
      }
      // A save that loosens waits for the IDE's own dialog; a "no" writes nothing
      await savePolicyWithConfirmation(file, data, {
        confirm: (text) => confirmInIde(this.ide, text),
      });
      // The settings page changed levels, built-in switches or the question
      // lists: what moved is written to the audit trail. Never blocks the save.
      try {
        const trail = getAuditTrail();
        const after = readPolicyFile(file).settings;
        recordSettingChanges(trail, diffPolicySettings(before, after), {
          source: "gui-settings",
        });
        rememberSettings(trail, after);
      } catch {
        // the audit never blocks a save
      }
    });

    // The save, dry-run: the exact permissions.yaml text and what would be asked
    on("policy/preview", async ({ data }) =>
      previewPolicySave(policyFilePath(), data),
    );

    on("policy/rules", async ({ data }) => {
      const { config } = await this.configHandler.loadConfig();
      const report = listEffectiveRules(
        readRuleSources({
          merged: config?.toolPermissions,
          levels: data?.levels,
        }),
      );
      if (report.userFile) report.userFile.undoable = undoAvailable();
      return report;
    });

    registerAuditOverview(on as never, {
      sources: async () =>
        readRuleSources({
          merged: (await this.configHandler.loadConfig()).config
            ?.toolPermissions,
        }),
      cwd: async () => {
        const dirs = await this.ide.getWorkspaceDirs();
        return dirs[0] ? uriToPath(dirs[0]) : undefined;
      },
    });

    registerRuleEditorHandlers(on as never, {
      mergedRules: async () =>
        (await this.configHandler.loadConfig()).config?.toolPermissions,
      cwd: async () => {
        const dirs = await this.ide.getWorkspaceDirs();
        return dirs[0] ? uriToPath(dirs[0]) : undefined;
      },
      reload: async (reason) => {
        await this.configHandler.reloadConfig(reason);
      },
      confirmLoosening: (text) => confirmInIde(this.ide, text),
    });

    registerAuditListHandlers(on as never, machineAuditHost);

    registerShadowSettingsHandlers(on as never, {
      confirm: (text) => confirmInIde(this.ide, text),
    });

    on("policy/test", async ({ data }) => {
      const { config } = await this.configHandler.loadConfig();
      const dirs = await this.ide.getWorkspaceDirs();
      const { remoteName } = await this.ide.getIdeInfo();
      return testToolCall({
        ...data,
        remoteName,
        envNames: readUserEnvNames(),
        sources: readRuleSources({
          merged: config?.toolPermissions,
          levels: data.levels as PolicyLevels | undefined,
        }),
        ...(dirs[0] ? { cwd: uriToPath(dirs[0]) } : {}),
      });
    });
  }

  /**
   * The MCP add dialog (MCPW4a). The probe needs `consent: true` in its
   * request, and no answer carries a secret value
   */
  private registerMcpWizardHandlers() {
    const on = this.messenger.on.bind(this.messenger);

    registerMcpWizardHandlers(on as never, {
      // The MCP servers saved for "all my projects" go in the active config, so
      // each config keeps its own (not always the main config.yaml)
      configPath: () => getEditableConfigYamlPath() ?? getConfigYamlPath(),
      continueDir: () => getContinueGlobalPath(),
      projectDir: async () => {
        const dirs = await this.ide.getWorkspaceDirs();
        return dirs[0] ? localPathOrUriToPath(dirs[0]) : undefined;
      },
      projectDirs: async () =>
        (await this.ide.getWorkspaceDirs()).map(localPathOrUriToPath),
      globalMcpDir: () => getGlobalFolderWithName("mcpServers"),
      onLoosened: async ({ name, from, to }) => {
        // Approvals kept from an earlier server of this name do not carry
        // over: every tool waits for approval again
        const pins = getToolPinStore() as {
          delete?: (key: string) => Promise<boolean>;
        };
        await pins.delete?.(
          pinKey({ name, configSource: "user" } as InternalMcpOptions),
        );
        recordSettingChanges(
          getAuditTrail(),
          [
            {
              kind: "mcp-trust",
              op: "grant",
              name,
              from: `workspace file ${from}`,
              to: `all projects, ${to}`,
              loosens: true,
            },
          ],
          { source: "gui-settings", confirmed: "prompt" },
        );
      },
      ide: this.ide,
      probeIde: this.ide,
      secretStorage: async () =>
        this.globalContext.get("preferredKeyStorage") !== "env" &&
        (await isSecureStorageAvailable(this.ide))
          ? "secure"
          : "env",
      reload: async (reason) => {
        await this.configHandler.reloadConfig(reason);
      },
    });
  }

  /** "Compact" and planned compaction's background summary. */
  private registerCompactionHandlers() {
    const on = this.messenger.on.bind(this.messenger);

    on("conversation/compact", async (msg) => {
      const id = msg.data.requestId ?? msg.messageId;
      const abortController = this.addMessageAbortController(
        id,
        msg.data.sessionId,
      );
      const currentModel = (await this.configHandler.loadConfig()).config
        ?.selectedModelByRole.chat;

      if (!currentModel) {
        this.messageAbortControllers.release(id, abortController);
        throw new Error("No chat model selected");
      }

      try {
        abortController.signal.throwIfAborted();
        const summary =
          msg.data.summary ??
          (await this.summaryForSession({
            sessionId: msg.data.sessionId,
            index: msg.data.index,
            historyManager,
            currentModel,
            conversationPrefix: msg.data.prefix,
            signal: abortController.signal,
          }));
        await compactConversation({
          sessionId: msg.data.sessionId,
          index: msg.data.index,
          historyManager,
          currentModel,
          conversationPrefix: msg.data.prefix,
          summary,
          signal: abortController.signal,
        });
        return undefined;
      } catch (error) {
        Logger.error(`Error compacting conversation: ${error}`);
        // Passed on, so the GUI can say why nothing changed. Returning
        // undefined here made a failed "Compact now" look like it did nothing.
        throw error;
      } finally {
        this.messageAbortControllers.release(id, abortController);
      }
    });

    // Planned compaction's background summary: nothing is saved, and the
    // GUI aborts it (by `requestId`) when the person starts typing or sending.
    on("conversation/summarize", async (msg) => {
      // Registered first, so an abort sent while the config loads still lands
      const id = msg.data.requestId ?? msg.messageId;
      const abortController = this.addMessageAbortController(
        id,
        msg.data.sessionId,
        false,
      );
      try {
        const currentModel = (await this.configHandler.loadConfig()).config
          ?.selectedModelByRole.chat;
        if (!currentModel) throw new Error("No chat model selected");
        abortController.signal.throwIfAborted();
        const summary = await this.summaryForSession({
          sessionId: msg.data.sessionId,
          index: msg.data.index,
          historyManager,
          currentModel,
          conversationPrefix: msg.data.prefix,
          signal: abortController.signal,
        });
        return { summary };
      } catch (error) {
        return {
          error: error instanceof Error ? error.message : String(error),
          aborted: abortController.signal.aborted,
        };
      } finally {
        this.messageAbortControllers.release(id, abortController);
      }
    });

    // The compaction pre-warm (C106): the compacted request with one output
    // token, so the local server reads it while the person is away
    on("llm/prewarm", async (msg) => {
      const id = msg.data.requestId;
      const abortController = this.addMessageAbortController(
        id,
        msg.data.sessionId,
        false,
      );
      try {
        const llm = (await this.configHandler.loadConfig()).config
          ?.selectedModelByRole.chat;
        if (!llm) {
          return {
            status: "skipped" as const,
            reason: "failed" as const,
            detail: "No chat model selected",
          };
        }
        return await withLocalRequestGate(
          llm.apiBase,
          abortController.signal,
          () =>
            localPrewarm({
              llm,
              messages: msg.data.messages,
              options: msg.data.options,
              promptTokens: msg.data.promptTokens,
              liveTokens: msg.data.liveTokens,
              signal: abortController.signal,
            }),
        );
      } finally {
        this.messageAbortControllers.release(id, abortController);
      }
    });

    on("llm/strataMetrics", async () => {
      const llm = (await this.configHandler.loadConfig()).config
        ?.selectedModelByRole.chat;
      return strataMetrics(llm?.apiBase, llm?.apiKey);
    });

    // A server that had no room for the conversation (capacityOverflow.ts):
    // the size is remembered and the model comes back with a lowered window
    on("llm/recordCapacityOverflow", async (msg) => {
      try {
        const llm = await this.chatModelByTitle(msg.data.title);
        if (!llm) return {};
        const before = llm.contextLength;
        const entry = recordCapacityFailure({
          provider: llm.providerName,
          apiBase: llm.apiBase,
          model: llm.model,
          failedAt: msg.data.positions,
          accepted: true,
        });
        if (!entry) return {};
        const contextLength = Math.min(before, entry.limit);
        if (contextLength < before) {
          // advisory: the model object already reads the new limit
          void this.configHandler
            .reloadConfig("Capacity limit learned")
            .catch(() => {});
        }
        return { limit: entry.limit, contextLength };
      } catch {
        return {};
      }
    });

    on("llm/acceptCapacityLimit", async (msg) => {
      const llm = await this.chatModelByTitle(msg.data.title);
      if (!llm) return false;
      const entry = acceptCapacityLimit({
        provider: llm.providerName,
        apiBase: llm.apiBase,
        model: llm.model,
      });
      if (entry) {
        void this.configHandler
          .reloadConfig("Capacity limit accepted")
          .catch(() => {});
      }
      return !!entry;
    });

    on("llm/clearCapacityLimit", async (msg) => {
      const llm = await this.chatModelByTitle(msg.data.title);
      if (!llm) return false;
      const cleared = clearCapacityLimit({
        provider: llm.providerName,
        apiBase: llm.apiBase,
        model: llm.model,
      });
      if (cleared) {
        void this.configHandler
          .reloadConfig("Capacity limit cleared")
          .catch(() => {});
      }
      return cleared;
    });
  }

  /** The chat model with this title, else the selected one. */
  private async chatModelByTitle(
    title: string | undefined,
  ): Promise<ILLM | undefined> {
    const config = (await this.configHandler.loadConfig()).config;
    return (
      (title
        ? config?.modelsByRole.chat.find((m) => m.title === title)
        : undefined) ??
      config?.selectedModelByRole.chat ??
      undefined
    );
  }

  /** Auto approval and the audit answer: the reviewer's decision is written to the audit trail. */
  private registerAutoReviewHandlers() {
    const on = this.messenger.on.bind(this.messenger);

    // A slow tool check, as the webview measured it (no argument values)
    on("tools/checkTiming", async ({ data }) => {
      Logger.warn(formatToolCheckTiming(data));
    });

    on("tools/autoReview", async ({ data }) => {
      const { config } = await this.configHandler.loadConfigForToolCheck();
      if (!config) {
        throw new Error("Config not loaded");
      }
      const dirs = await this.ide.getWorkspaceDirs();
      const repo = dirs[0] ? await this.ide.getRepoName(dirs[0]) : undefined;
      const reply = await autoReviewToolCall(
        {
          tool: config.tools.find((t) => t.function.name === data.toolName),
          permissions: config.toolPermissions,
          enabled: config.experimental?.enableAutoApproval === true,
          reviewer: config.selectedModelByRole.reviewer,
          guidance: readUserGuidance(),
          reviewerPrompt: readUserReviewerPrompt(),
          trustedDomains: readUserTrustedDomains(),
          envNames: readUserEnvNames(),
          shell: executionShell((await this.ide.getIdeInfo()).remoteName).kind,
          reviewerReasoning: reasoningOptionsForEffort(
            config.modeModels?.reviewer?.reasoningEffort,
          ),
          environment: {
            workspaceDirs: dirs,
            gitRemotes: repo ? [repo] : undefined,
            os: process.platform,
          },
          sessions: this.autoReviewSessions,
        },
        data,
      );
      recordReviewDecision(
        getAuditTrail(),
        {
          session: data.sessionId,
          callId: data.callId,
          toolName: data.toolName,
          parsedArgs: data.parsedArgs,
          approval: data.approval,
          agent: data.agent,
        },
        reply,
      );
      this.shadowIde.afterAutoReview(data.callId, reply.by);
      return reply;
    });

    on("audit/autoAnswer", async ({ data }) => {
      recordAutoAnswer(getAuditTrail(), data);
    });

    on("audit/answer", async ({ data }) => {
      getAuditTrail().answer(data.callId, data.approved);
      recordedDecisions.answer(data.callId, data.approved);
      if (!data.approved) forgetCheckedCall(data.callId);
      void this.shadowIde.answered(data.callId, data.approved);
    });

    on("audit/timer", async ({ data }) => {
      getAuditTrail().timerResolved(data.callId, data.resolved, data.held);
      if (data.resolved.final !== "allow") forgetCheckedCall(data.callId);
      void this.shadowIde.answered(
        data.callId,
        data.resolved.final === "allow",
      );
    });

    on("web/fetchLog", async ({ data }) => getFetchLog().list(data?.session));
    on("web/endTurn", ({ data }) => {
      webContentStore.endTurn(data.sessionId);
    });
    on("web/closeSession", ({ data }) => {
      webContentStore.deleteSession(data.sessionId);
    });
  }

  /**
   * Prices (AWS Price List) and quotas (Service Quotas) for the selected
   * Bedrock model: looked at when the selection or config changes, and
   * refreshed in the background under "Model information updates:
   * Automatic". Never for a provider that is not selected.
   */
  private startBedrockMetadata(
    requestOptions: () => Promise<RequestOptions | undefined>,
  ) {
    const tracker = new BedrockMetadataTracker({
      requestOptions,
      onZeroQuota: (warning) => void this.ide.showToast("warning", warning),
      log: (m) => console.warn(m),
    });
    this.bedrockMetadata = tracker;
    this.configHandler.onConfigUpdate((result) => {
      const chat = result.config?.selectedModelByRole.chat;
      void tracker.select(chat instanceof Bedrock ? chat : undefined);
    });
    tracker.refresher.start();
  }

  /**
   * The Bedrock test-connection handlers and the tool-dialect setting. Kept
   * out of registerMessageHandlers, which is at its statement limit.
   */
  private registerToolDialectHandlers(
    on: IMessenger<ToCoreProtocol, FromCoreProtocol>["on"],
  ) {
    on("bedrock/testModel", async (msg) => {
      try {
        const { endpoint, ...params } = msg.data;
        if (endpoint === "mantle") {
          const unavailable = mantleRegionError(params.region);
          if (unavailable) return { ok: false as const, error: unavailable };
          const mantle = new BedrockMantle({ ...params });
          return { ok: true as const, ...(await mantle.testModel()) };
        }
        const bedrock = new Bedrock({ ...params });
        return { ok: true as const, ...(await bedrock.testModel()) };
      } catch (e) {
        return {
          ok: false as const,
          error: e instanceof Error ? e.message : String(e),
        };
      }
    });

    // The wizard's tool-call probe: one request with a made-up tool, never run.
    on("bedrock/probeToolCalls", async (msg) => {
      try {
        const { endpoint, ...params } = msg.data;
        if (endpoint === "mantle") {
          return {
            ok: false as const,
            error: "The tool-call check is not available for Mantle yet.",
          };
        }
        const result = await new Bedrock({ ...params }).probeToolCalls();
        return {
          ok: true as const,
          label: result.label,
          kind: result.support.kind,
          preset: result.preset,
          facts: result.facts,
        };
      } catch (e) {
        return {
          ok: false as const,
          error: e instanceof Error ? e.message : String(e),
        };
      }
    });

    // Test connection for any OpenAI-compatible endpoint; never throws.
    // Only the four connection fields are taken: the page cannot choose a file.
    on("openaiCompat/testConnection", async (msg) =>
      testOpenAICompatConnection({
        provider: msg.data.provider,
        apiBase: msg.data.apiBase,
        apiKey: msg.data.apiKey,
        model: msg.data.model,
        checkModel: msg.data.checkModel,
      }),
    );

    on("openaiCompat/probeStatus", async (msg) =>
      probeStatusFor(
        {
          provider: msg.data.provider,
          apiBase: openAICompatBase(msg.data.provider, msg.data.apiBase),
          model: msg.data.model,
        },
        new Date().toISOString().slice(0, 10),
      ),
    );

    // Retirement notice for the model chip: offline, dismissible.
    on("model/retirementNotice", async (msg) => {
      const notice = currentNotice(msg.data);
      return notice && !isDismissed(notice.key) ? { notice } : {};
    });
    on("model/dismissRetirementNotice", async (msg) => {
      dismissCurrentNotice(msg.data);
    });
    // Every listed model's notice, for the picker and Settings > Models.
    on("model/retirementNotices", async (msg) => ({
      notices: noticesFor(msg.data.models ?? []),
    }));

    // Cached per model per process; no hint (an empty object) on any failure.
    on("ollama/showHint", async (msg) => ({
      ...(await getOllamaShowHint(msg.data)),
    }));

    on("config/setToolDialect", async (msg) => {
      if (
        msg.data.confirm &&
        !(await confirmInIde(this.ide, msg.data.confirm).catch(() => false))
      ) {
        return { saved: false, declined: true };
      }
      const saved = saveToolDialect(msg.data.title, msg.data.toolDialect);
      if (saved) {
        await this.configHandler.reloadConfig(
          "Tool dialect changed (config/setToolDialect message)",
        );
      }
      return { saved };
    });

    on("config/getModelBlock", async (msg) =>
      getModelBlockWithLayers(msg.data.title, this.ide),
    );
    on("config/previewModelEdit", async (msg) =>
      previewModelEdit(msg.data.title, msg.data.ops),
    );
    on("config/saveModelEdit", async (msg) => {
      const result = saveModelEdit(
        msg.data.title,
        msg.data.ops,
        msg.data.baseHash,
      );
      if (result.saved) {
        await this.configHandler.reloadConfig(
          "Model settings changed (config/saveModelEdit message)",
        );
      }
      return result;
    });

    on("config/getTerminalEnvironment", async () => ({
      ...getTerminalEnvironmentStatus(),
      hostEnvNames: Object.keys(process.env).sort(),
      credentialUrlNames: credentialUrlNames(),
      platform: process.platform,
    }));

    on("config/getWebSpotlight", async () => getWebSpotlightStatus());

    on("config/setWebSpotlight", async (msg) => {
      const result = saveUserWebSpotlight(msg.data.enabled);
      if (result.saved) {
        await this.configHandler.reloadConfig(
          "Web spotlight changed (config/setWebSpotlight message)",
        );
      }
      return result;
    });

    on("config/setTerminalEnvironment", async (msg) => {
      const update: Parameters<typeof saveUserTerminalSettings>[0] = {};
      if ("environment" in msg.data) {
        update.environment = msg.data.environment ?? undefined;
      }
      if (msg.data.passEnv) update.passEnv = msg.data.passEnv;
      const saved = saveUserTerminalSettings(update);
      if (saved) {
        await this.configHandler.reloadConfig(
          "Terminal environment changed (config/setTerminalEnvironment message)",
        );
      }
      return { saved };
    });
  }

  /**
   * Abort every in-flight request, report whether a session is busy, and
   * drop a saved summary. Kept out of registerMessageHandlers, which is at
   * its statement limit.
   */
  private registerSessionControlHandlers() {
    const on = this.messenger.on.bind(this.messenger);
    on("abortAll", () => {
      this.abortAllInFlight();
    });
    on("llm/sessionBusy", (msg) => this.sessionIsBusy(msg.data.sessionId));
    on("history/deleteCompaction", (msg) => {
      historyManager.deleteConversationSummary(
        msg.data.sessionId,
        msg.data.index,
      );
    });
    on("nextEdit/cancel", async () => {
      this.nextEditProvider.cancel();
    });
  }

  /**
   * What a server's card can read about it: its output and its history. A
   * method of their own, since registerMessageHandlers is at its statement
   * limit.
   */
  private registerMcpPanelHandlers() {
    const on = this.messenger.on.bind(this.messenger);
    on("mcp/getLog", async (msg) => {
      return stdioLogFor(
        MCPManagerSingleton.getInstance().getConnection(msg.data.id),
      );
    });
    on("mcp/getEvents", async (msg) => {
      const view = MCPManagerSingleton.getInstance()
        .getConnection(msg.data.id)
        ?.getEventView();
      return view ?? { text: "", truncated: false, lines: 0 };
    });
  }

  /** Other tools' folder files are looked for in the first open folder */
  private async mcpImportSources() {
    const [dir] = await this.ide.getWorkspaceDirs();
    return discoverImportSources({
      ...currentSettingsEnv(),
      cwd: dir ? localPathOrUriToPath(dir) : undefined,
    });
  }

  private registerMessageHandlers(ideSettingsPromise: Promise<IdeSettings>) {
    const on = this.messenger.on.bind(this.messenger);

    // Note, VsCode's in-process messenger doesn't do anything with this
    // It will only show for jetbrains
    this.messenger.onError((message, err) => {
      // just to prevent duplicate error messages in jetbrains (same logic in webview protocol)
      if (
        ["llm/streamChat", "chatDescriber/describe"].includes(
          message.messageType,
        )
      ) {
        return;
      } else {
        void this.ide.showToast("error", err.message);
      }
    });

    on("abort", (msg) => {
      this.abortById(msg.data ?? msg.messageId);
    });

    on("ping", (msg) => {
      if (msg.data !== "ping") {
        throw new Error("ping message incorrect");
      }
      return "pong";
    });

    // History
    on("history/list", async (msg) => {
      const sessions = historyManager.list(msg.data);
      const limit = msg.data?.limit ?? 100;
      return historyManager.withFileSizes(sessions.slice(0, limit));
    });

    on("history/delete", (msg) => {
      // Refused (throws) while another window or terminal has it open
      historyManager.delete(msg.data.id, { force: msg.data.force });
      webContentStore.deleteSession(msg.data.id);
      // A deleted session's web grants and blocks go with it (WB45)
      forgetWebGrants(msg.data.id);
    });

    on("history/load", (msg) => {
      // Not marked as open: a window also reads sessions it does not show, and
      // names the ones it does with history/open
      const result = historyManager.loadWithStatus(msg.data.id, {
        markOpen: false,
      });
      if (result.damaged) {
        // The file was moved aside, not replaced: say where it is, once.
        const notice = damagedSessionNotice(result.damaged);
        console.warn(notice);
        void this.ide.showToast("warning", notice);
      }
      if (result.newerFormat) {
        const notice = newerSessionNotice(result.newerFormat);
        console.warn(notice);
        void this.ide.showToast("warning", notice);
      }
      return result.session;
    });

    on("history/save", (msg) => {
      return historyManager.save(msg.data);
    });

    on("history/saveDelta", (msg) => {
      return historyManager.saveDelta(msg.data);
    });

    on("history/share", async (msg) => {
      const session = historyManager.load(msg.data.id);
      const outputDir = msg.data.outputDir;
      const history = session.history.map((msg) => msg.message);
      await shareSession(this.ide, history, outputDir);
    });

    on("history/clear", (msg) => {
      webContentStore.clearAll();
      historyManager.clearAll();
    });

    on("devdata/log", async (msg) => {
      void DataLogger.getInstance().logDevData(msg.data);
    });

    on("config/addModel", async (msg) => {
      const model = msg.data.model;
      const { config } = await this.configHandler.loadConfig();
      const allModels = Object.values(config?.modelsByRole ?? {}).flat();
      const existing = allModels.find(
        (m) => m.providerName === model.provider && m.model === model.model,
      );
      if (existing) {
        void this.ide.showToast(
          "warning",
          "Model already exists in config. Update the API key in the config file.",
        );
        await this.configHandler.openConfigProfile();
        return;
      }
      addModel(model, msg.data.role);
      void this.configHandler.reloadConfig(
        "Model added (config/addModel message)",
      );
    });

    on("config/deleteModel", (msg) => {
      deleteModel(msg.data.title);
      void this.configHandler.reloadConfig(
        "Model removed (config/deleteModel message)",
      );
    });

    on("config/setModeModels", async (msg) => {
      const saved = saveModeModels(msg.data);
      if (!saved) {
        void this.ide.showToast(
          "warning",
          "Per-mode models can only be saved to a local YAML config, and the selected config is not one.",
        );
        return { saved: false };
      }
      await this.configHandler.reloadConfig(
        "Mode models changed (config/setModeModels message)",
      );
      return { saved: true };
    });

    on("config/setRulesByMode", async (msg) => {
      const saved = saveRulesByMode(msg.data);
      if (!saved) {
        void this.ide.showToast(
          "warning",
          "Per-mode rule switches can only be saved to a local YAML config, and the selected config is not one.",
        );
        return { saved: false };
      }
      await this.configHandler.reloadConfig(
        "Rules by mode changed (config/setRulesByMode message)",
      );
      return { saved: true };
    });

    on("checkpoints/judgeFile", ({ data: { uri } }) =>
      judgeCheckpointFile(uri),
    );

    on("tools/suggestAllowRule", async ({ data: { toolName, parsedArgs } }) => {
      const { config } = await this.configHandler.loadConfig();
      const tool = config?.tools.find((t) => t.function.name === toolName);
      const isMcp =
        !!tool?.uri?.startsWith("mcp:") && !!tool.originalFunctionName;
      const suggestion = suggestAllowRule({
        toolName,
        parsedArgs,
        readonly: tool?.readonly,
        mcp:
          isMcp && tool
            ? { serverName: tool.group, toolName: tool.originalFunctionName! }
            : undefined,
      });
      return withLoosensCheck(suggestion, tool, parsedArgs);
    });

    on("config/newPromptFile", async (msg) => {
      const { config } = await this.configHandler.loadConfig();
      await createNewPromptFileV2(this.ide, config?.experimental?.promptPath);
      await this.configHandler.reloadConfig(
        "Prompt file created (config/newPromptFile message)",
      );
    });

    on("config/newAssistantFile", async (msg) => {
      await createNewAssistantFile(this.ide, undefined);
      await this.configHandler.refreshAll(
        "Assistant file created (config/newAssistantFile message)",
      );
    });

    this.registerProfileAndProviderHandlers();

    on("config/addLocalWorkspaceBlock", async (msg) => {
      await createNewWorkspaceBlockFile(
        this.ide,
        msg.data.blockType,
        msg.data.baseFilename,
      );
      walkDirCache.invalidate();
      await this.configHandler.reloadConfig(
        "Local block created (config/addLocalWorkspaceBlock message)",
      );
    });

    on("config/addGlobalRule", async (msg) => {
      try {
        await createNewGlobalRuleFile(this.ide, msg.data?.baseFilename);
        walkDirCache.invalidate();
        await this.configHandler.reloadConfig(
          "Global rule created (config/addGlobalRule message)",
        );
      } catch (error) {
        throw error;
      }
    });

    on("config/deleteRule", async (msg) => {
      try {
        const filepath = msg.data.filepath;
        if (
          !isColocatedRulesFile(filepath) &&
          !isContinueConfigRelatedUri(filepath)
        ) {
          throw new Error("Only rule files can be deleted");
        }
        const fileExists = await this.ide.fileExists(filepath);
        if (fileExists) {
          await this.ide.removeFile(filepath);
          walkDirCache.invalidate();
          await this.configHandler.reloadConfig(
            "Rule file deleted (config/deleteRule message)",
          );
        }
      } catch (error) {
        console.error("Failed to delete rule file:", error);
        throw error;
      }
    });

    on("config/openProfile", async (msg) => {
      await this.configHandler.openConfigProfile(msg.data.profileId);
    });

    on("config/openSecretLocation", async (msg) => {
      await openSecretLocation({
        ide: this.ide,
        secretName: msg.data.secretName,
        target: msg.data.target,
        continueDir: getContinueGlobalPath(),
        configUri: this.configHandler.currentProfile?.profileDescription.uri,
      });
    });

    on("config/getProviderSetup", async () => {
      const secureStorageAvailable = await isSecureStorageAvailable(this.ide);
      const remembered = this.globalContext.get("preferredKeyStorage");
      const { connections, editable, ...where } = readProviderConnections({
        providers: getGlobalProvidersPath(),
        models: getGlobalModelsPath(),
      });
      return {
        connections: annotateAwsProfileKinds(
          await annotateKeyStorage(connections, {
            ide: this.ide,
            continueDir: getContinueGlobalPath(),
            secureStorageAvailable,
          }),
        ),
        secureStorageAvailable,
        preferredKeyStorage:
          remembered === "env" || !secureStorageAvailable
            ? ("env" as const)
            : ("secure" as const),
        editable,
        ...where,
      };
    });

    on("config/saveProviderModels", async (msg) => {
      let req = msg.data;
      const invalid = validateSaveRequest(req);
      if (invalid) {
        return { saved: false, error: invalid };
      }

      let envShadowedSecret: string | undefined;
      const key = req.key;
      if (key && key.storage !== "inline" && key.storage !== "envVar") {
        if (key.value) {
          // The value is stored first; if that fails, config.yaml is untouched.
          const stored = await storeSecret({
            ide: this.ide,
            name: key.secretName!,
            value: key.value,
            storage: key.storage,
            continueDir: getContinueGlobalPath(),
          });
          if (!stored.stored) {
            return { saved: false, error: stored.error };
          }
          if (stored.envShadowed) envShadowedSecret = key.secretName;
        }
        this.globalContext.update("preferredKeyStorage", key.storage);
      }

      // Bedrock's access keys are on the models. Stored first, like the key.
      if (requestHasCredentials(req)) {
        const moved = await moveCredentialsToSecrets({
          req,
          ide: this.ide,
          storage:
            this.globalContext.get("preferredKeyStorage") !== "env" &&
            (await isSecureStorageAvailable(this.ide))
              ? "secure"
              : "env",
          continueDir: getContinueGlobalPath(),
        });
        if (moved.error) {
          return { saved: false, error: moved.error };
        }
        req = moved.req as typeof req;
        envShadowedSecret ??= moved.envShadowedSecret;
      }

      // The value goes no further than the secret store, unless the user
      // chose to keep it in config.yaml.
      const toSave =
        key && key.storage !== "inline"
          ? {
              ...req,
              key: { storage: key.storage, secretName: key.secretName },
            }
          : req;
      let added: string[] | undefined;
      try {
        // A setup that names an account becomes an account, catalog models
        // and `from:` entries; one without keeps writing models inline
        added = toSave.account
          ? saveAccountSetup({
              ...toSave,
              accountName: toSave.account.name,
            })?.added
          : saveProviderModelsNamed(toSave);
      } catch (e) {
        if (e instanceof ProviderSetupError) {
          return { saved: false, error: e.message };
        }
        throw e;
      }
      if (!added) {
        void this.ide.showToast(
          "warning",
          "Models can only be saved to a local YAML config, and the selected config is not one.",
        );
        return {
          saved: false,
          error: "The selected config is not a local YAML file",
        };
      }
      // "Use for": the first added model becomes the pick for the roles the
      // person ticked. Set before the reload, which resolves picks by name.
      const profileId =
        this.configHandler.currentProfile?.profileDescription.id;
      if (profileId && added[0]) {
        for (const role of toSave.selectFor ?? []) {
          this.globalContext.updateSelectedModel(profileId, role, added[0]);
        }
      }
      await this.configHandler.reloadConfig(
        "Provider models changed (config/saveProviderModels message)",
      );
      return {
        saved: true,
        ...(envShadowedSecret ? { envShadowedSecret } : {}),
      };
    });

    on("config/previewMcpImport", async () => {
      return previewImport(
        await this.mcpImportSources(),
        existingMcpServerNames(readGlobalConfigYaml()),
      );
    });

    on("config/importMcpServers", async (msg) => {
      const result = await importMcpServers(msg.data, {
        ide: this.ide,
        continueDir: getContinueGlobalPath(),
        sources: await this.mcpImportSources(),
        readConfig: readGlobalConfigYaml,
        editConfig: (cb) => {
          if (!fs.existsSync(getConfigYamlPath())) return false;
          editConfigFile((c) => c, cb, "main");
          return true;
        },
      });
      if (result.imported.length > 0) {
        if (result.secretsStored.length > 0) {
          this.globalContext.update("preferredKeyStorage", msg.data.storage);
        }
        await this.configHandler.reloadConfig(
          "MCP servers imported (config/importMcpServers message)",
        );
      }
      return result;
    });

    on("config/setSecret", async (msg) => {
      const { secretName, value, storage } = msg.data;
      const result = await storeSecret({
        ide: this.ide,
        name: secretName,
        value,
        storage,
        continueDir: getContinueGlobalPath(),
      });
      if (result.stored) {
        this.globalContext.update("preferredKeyStorage", storage);
        await this.configHandler.reloadConfig(
          "Secret stored (config/setSecret message)",
        );
      }
      return result;
    });

    on("config/moveKeyToSecureStorage", async (msg) => {
      const result = await moveEnvSecretToSecureStorage({
        ide: this.ide,
        name: msg.data.secretName,
        continueDir: getContinueGlobalPath(),
      });
      if (result.moved) {
        this.globalContext.update("preferredKeyStorage", "secure");
        await this.configHandler.reloadConfig(
          "Key moved to secure storage (config/moveKeyToSecureStorage message)",
        );
      }
      return result;
    });

    on("config/removeEnvSecret", async (msg) => {
      const result = await removeEnvSecret({
        ide: this.ide,
        name: msg.data.secretName,
        continueDir: getContinueGlobalPath(),
      });
      if (result.removed) {
        await this.configHandler.reloadConfig(
          "Secret removed from .env (config/removeEnvSecret message)",
        );
      }
      return result;
    });

    on("config/ideSettingsUpdate", async (msg) => {
      DataLogger.getInstance().ideSettingsPromise = Promise.resolve(msg.data);
      await this.configHandler.updateIdeSettings(msg.data);
    });

    on("config/refreshProfiles", async (msg) => {
      // User force reloading will retrigger colocated rules
      const codebaseRulesCache = CodebaseRulesCache.getInstance();
      await codebaseRulesCache.refresh(this.ide);

      const { selectProfileId, reason } = msg.data ?? {};
      await this.configHandler.refreshAll(reason);
      if (selectProfileId) {
        await this.configHandler.setSelectedProfileId(selectProfileId);
      }
    });

    on("config/updateSharedConfig", async (msg) => {
      const newSharedConfig = this.globalContext.updateSharedConfig(msg.data);
      await this.configHandler.reloadConfig(
        "Shared config update (config/updateSharedConfig message)",
      );
      return newSharedConfig;
    });

    on("config/updateSelectedModel", async (msg) => {
      const newSelectedModels = this.globalContext.updateSelectedModel(
        msg.data.profileId,
        msg.data.role,
        msg.data.title,
      );
      await this.configHandler.reloadConfig(
        "Selected model update (config/updateSelectedModel message)",
      );
      return newSelectedModels;
    });

    on("mcp/reloadServer", async (msg) => {
      await MCPManagerSingleton.getInstance().refreshConnection(msg.data.id);
    });
    on("mcp/setServerEnabled", async (msg) => {
      const { id, enabled } = msg.data;
      await MCPManagerSingleton.getInstance().setEnabled(id, enabled);
    });
    on("mcp/approveTools", async (msg) => {
      const { id, tools } = msg.data;
      const connection = MCPManagerSingleton.getInstance().getConnection(id);
      return connection ? await connection.approveTools(tools) : [];
    });
    on("mcp/getPrompt", async (msg) => {
      const { serverName, promptName, args } = msg.data;
      const prompt = await MCPManagerSingleton.getInstance().getPrompt(
        serverName,
        promptName,
        args,
      );
      const stringifiedPrompt = stringifyMcpPrompt(prompt);
      return {
        prompt: stringifiedPrompt,
        description: prompt.description,
      };
    });
    on("mcp/startAuthentication", async (msg) => {
      const manager = MCPManagerSingleton.getInstance();
      const connection = manager.getConnection(msg.data.serverId);
      const oauthSettings = (
        connection?.options as { oauth?: McpOauthSettings } | undefined
      )?.oauth;
      const oauthScope = connection
        ? (
            await import("./context/mcp/workspaceMcpPolicy")
          ).oauthScopeForMcpServer(
            connection.options,
            await this.ide.getWorkspaceDirs().catch(() => []),
          ).scope
        : undefined;
      manager.setStatus(msg.data.serverId, "authenticating");
      // The page's copy of the address has any key in it hidden: the
      // connection's own address is the one to sign in to.
      const connectionUrl = (
        connection?.options as { url?: string } | undefined
      )?.url;
      try {
        const status = await performAuth(
          msg.data.serverId,
          connectionUrl ?? msg.data.serverUrl,
          this.ide,
          // same proxy / CA settings as the connection itself
          {
            ...oauthOptionsFromSettings(oauthSettings),
            fetchFn: connection?.getFetch() as any,
            oauthScope,
          },
        );
        if (status === "AUTHORIZED") {
          // Already signed in (for example the token was still valid)
          await manager.refreshConnection(msg.data.serverId);
        }
      } catch (e) {
        // Port busy, discovery failed, ...: show the cause and let the user retry
        manager.setStatus(msg.data.serverId, "error");
        await this.ide.showToast(
          "error",
          `Sign-in to ${msg.data.serverId} failed: ${e instanceof Error ? e.message : String(e)}`,
        );
      }
    });
    on("mcp/removeAuthentication", async (msg) => {
      const connection = MCPManagerSingleton.getInstance().getConnection(
        msg.data.serverId,
      );
      const oauthScope = connection
        ? (
            await import("./context/mcp/workspaceMcpPolicy")
          ).oauthScopeForMcpServer(
            connection.options,
            await this.ide.getWorkspaceDirs().catch(() => []),
          ).scope
        : undefined;
      const connectionUrl = (
        connection?.options as { url?: string } | undefined
      )?.url;
      await removeMCPAuth(
        connectionUrl ?? msg.data.serverUrl,
        this.ide,
        oauthScope,
      );
      await MCPManagerSingleton.getInstance().refreshConnection(
        msg.data.serverId,
      );
    });

    // Context providers
    on("context/addDocs", async (msg) => {
      void this.docsService.indexAndAdd(msg.data);
    });

    on("context/removeDocs", async (msg) => {
      await this.docsService.delete(msg.data.startUrl);
    });

    on("context/indexDocs", async (msg) => {
      await this.docsService.syncDocsWithPrompt(msg.data.reIndex);
    });

    on("context/loadSubmenuItems", async (msg) => {
      const { config } = await this.configHandler.loadConfig();
      if (!config) {
        return [];
      }

      try {
        const items = await config.contextProviders
          ?.find((provider) => provider.description.title === msg.data.title)
          ?.loadSubmenuItems({
            config,
            ide: this.ide,
            fetch: (url, init) =>
              fetchwithRequestOptions(url, init, config.requestOptions),
          });
        return items || [];
      } catch (e) {
        Logger.error(e);
        return [];
      }
    });

    on("context/getContextItems", this.getContextItems.bind(this));

    on("context/getSymbolsForFiles", async (msg) => {
      const { uris } = msg.data;
      return await getSymbolsForManyFiles(uris, this.ide);
    });

    on("config/getSerializedProfileInfo", async (msg) => {
      return {
        result: await this.configHandler.getSerializedConfig(),
        profileId:
          this.configHandler.currentProfile?.profileDescription.id ?? null,
        profiles: this.configHandler.profileDescriptions,
      };
    });

    on("llm/streamChat", (msg) => {
      const abortController = this.addMessageAbortController(
        msg.messageId,
        msg.data.sessionId,
        msg.data.blocksBusy !== false,
      );
      return this.messageAbortControllers.releaseWhenDone(
        msg.messageId,
        abortController,
        llmStreamChat(
          this.configHandler,
          abortController,
          msg,
          this.ide,
          this.messenger,
        ),
      );
    });

    on("llm/complete", async (msg) => {
      const { config } = await this.configHandler.loadConfig();
      const model = config?.selectedModelByRole.chat;
      if (!model) {
        throw new Error("No chat model selected");
      }
      const abortController = this.addMessageAbortController(
        msg.messageId,
        undefined,
        false,
      );

      try {
        return await withLocalRequestGate(
          model.apiBase,
          abortController.signal,
          () =>
            model.complete(
              msg.data.prompt,
              abortController.signal,
              msg.data.completionOptions,
            ),
        );
      } finally {
        this.messageAbortControllers.release(msg.messageId, abortController);
      }
    });
    on("llm/listModels", this.handleListModels.bind(this));

    // Bedrock add-model form: discover available models / test a connection
    // with the not-yet-saved settings.
    on("bedrock/listModels", async (msg) => {
      try {
        const { endpoint, ...params } = msg.data;
        if (endpoint === "mantle") {
          const unavailable = mantleRegionError(params.region);
          if (unavailable) return { ok: false as const, error: unavailable };
          const mantle = new BedrockMantle({ ...params, model: "" });
          return {
            ok: true as const,
            models: await mantle.listAvailableModels(),
          };
        }
        // "Test connection" is the user asking for a fresh answer, so the
        // hour-long catalog cache is bypassed and refilled here. The quota
        // check runs alongside (five seconds at most, never fails the test)
        // and the region's AWS Price List is refreshed in the background.
        const bedrock = new Bedrock({ ...params, model: "" });
        const [models, quotas] = await Promise.all([
          bedrock.listAvailableModels({ refresh: true }),
          bedrock.checkQuotas("test-connection"),
        ]);
        void (async () =>
          ensureBedrockPriceList(bedrock.region, "test-connection", {
            requestOptions: (await this.configHandler.loadConfig()).config
              ?.requestOptions,
            // Costs keep the selected model's region
            activate: this.bedrockMetadata?.selected?.region === bedrock.region,
          }))().catch(() => {});
        const marked = withQuotaWarnings(models, quotas, (id, name) =>
          quotas.quotas
            ? zeroQuotaWarning(quotas.quotas, id, quotas.region, name)
            : undefined,
        );
        return { ok: true as const, ...marked };
      } catch (e) {
        return {
          ok: false as const,
          error: e instanceof Error ? e.message : String(e),
        };
      }
    });
    // Does the account list the global profile of this configured Bedrock
    // model? Reads the catalog through its hour-long cache (control plane, no
    // inference), so asking per model costs one listing an hour at most.
    on("bedrock/globalProfile", async (msg) => {
      try {
        const { config } = await this.configHandler.loadConfig();
        const model = config?.modelsByRole.chat.find(
          (m) => m.title === msg.data.title,
        );
        if (!(model instanceof Bedrock)) return "unknown" as const;
        if (globalProfileStatus([], model.model) === "unknown") {
          return "unknown" as const;
        }
        return globalProfileStatus(
          await model.listAvailableModels(),
          model.model,
        );
      } catch {
        return "unknown" as const;
      }
    });
    this.registerToolDialectHandlers(on);

    on("llm/compileChat", async (msg) => {
      const { messages, options } = msg.data;
      const model = (await this.configHandler.loadConfigForRequest()).config
        ?.selectedModelByRole.chat;

      if (!model) {
        throw new Error("No chat model selected");
      }

      return model.compileChatMessages(messages, options);
    });

    // Provide messenger to utils so they can interact with GUI + state
    TTS.messenger = this.messenger;
    ChatDescriber.messenger = this.messenger;

    on("tts/kill", async () => {
      void TTS.kill();
    });

    on("chatDescriber/describe", async (msg) => {
      const currentModel = (await this.configHandler.loadConfig()).config
        ?.selectedModelByRole.chat;

      if (!currentModel) {
        throw new Error("No chat model selected");
      }

      return await withLocalRequestGate(currentModel.apiBase, undefined, () =>
        ChatDescriber.describe(currentModel, {}, msg.data.text),
      );
    });

    // Autocomplete
    on("autocomplete/complete", async (msg) => {
      const outcome =
        await this.completionProvider.provideInlineCompletionItems(
          msg.data,
          undefined,
        );
      return outcome ? [outcome.completion] : [];
    });
    on("autocomplete/accept", async (msg) => {
      this.completionProvider.accept(msg.data.completionId);
    });
    on("autocomplete/cancel", async (msg) => {
      this.completionProvider.cancel();
    });

    // Next Edit
    on("nextEdit/predict", async (msg) => {
      const outcome = await this.nextEditProvider.provideInlineCompletionItems(
        msg.data.input,
        undefined,
        {
          withChain: msg.data.options?.withChain ?? false,
          usingFullFileDiff: msg.data.options?.usingFullFileDiff ?? true,
        },
      );
      return outcome;
      // ? [outcome.completion, outcome.originalEditableRange]
    });
    on("nextEdit/accept", async (msg) => {
      console.log("nextEdit/accept");
      this.nextEditProvider.accept(msg.data.completionId);
    });
    on("nextEdit/reject", async (msg) => {
      console.log("nextEdit/reject");
      this.nextEditProvider.reject(msg.data.completionId);
    });
    on("nextEdit/startChain", async (msg) => {
      console.log("nextEdit/startChain");
      NextEditProvider.getInstance().startChain();
      return;
    });

    on("nextEdit/deleteChain", async (msg) => {
      console.log("nextEdit/deleteChain");
      await NextEditProvider.getInstance().deleteChain();
      return;
    });

    on("nextEdit/isChainAlive", async (msg) => {
      console.log("nextEdit/isChainAlive");
      return NextEditProvider.getInstance().chainExists();
    });

    on("nextEdit/queue/getProcessedCount", async (msg) => {
      console.log("nextEdit/queue/getProcessedCount");
      const queue = PrefetchQueue.getInstance();
      console.log(queue.processedCount);
      return queue.processedCount;
    });

    on("nextEdit/queue/dequeueProcessed", async (msg) => {
      console.log("nextEdit/queue/dequeueProcessed");
      const queue = PrefetchQueue.getInstance();
      return queue.dequeueProcessed() || null;
    });

    // NOTE: This is not used unless prefetch is used.
    // At this point this is not used because I opted to rely on the model to return multiple diffs than to use prefetching.
    on("nextEdit/queue/processOne", async (msg) => {
      console.log("nextEdit/queue/processOne");
      const { ctx, recentlyVisitedRanges, recentlyEditedRanges } = msg.data;
      const queue = PrefetchQueue.getInstance();

      await queue.process({
        ...ctx,
        recentlyVisitedRanges,
        recentlyEditedRanges,
      });
      return;
    });

    on("nextEdit/queue/clear", async (msg) => {
      console.log("nextEdit/queue/clear");
      const queue = PrefetchQueue.getInstance();
      queue.clear();
      return;
    });

    on("nextEdit/queue/abort", async (msg) => {
      console.log("nextEdit/queue/abort");
      const queue = PrefetchQueue.getInstance();
      queue.abort();
      return;
    });

    on("streamDiffLines", async (msg) => {
      const { config } = await this.configHandler.loadConfig();
      if (!config) {
        throw new Error("Failed to load config");
      }

      const { data } = msg;

      // Title can be an edit, chat, or apply model
      // Fall back to chat
      const llm =
        config.modelsByRole.edit.find((m) => m.title === data.modelTitle) ??
        config.modelsByRole.apply.find((m) => m.title === data.modelTitle) ??
        config.modelsByRole.chat.find((m) => m.title === data.modelTitle) ??
        config.selectedModelByRole.chat;

      if (!llm) {
        throw new Error("No model selected");
      }

      const abortManager = ApplyAbortManager.getInstance();
      const abortController = abortManager.get(
        data.fileUri ?? "current-file-stream",
      ); // not super important since currently cancelling apply will cancel all streams it's one file at a time

      return streamDiffLines(
        data,
        llm,
        abortController,
        undefined,
        data.includeRulesInSystemMessage ? config.rules : undefined,
      );
    });

    on("getDiffLines", (msg) => {
      return myersDiff(msg.data.oldContent, msg.data.newContent);
    });

    on("cancelApply", async (msg) => {
      const abortManager = ApplyAbortManager.getInstance();
      abortManager.clear(); // for now abort all streams
    });

    on("onboarding/complete", this.handleCompleteOnboarding.bind(this));

    on("addAutocompleteModel", this.handleAddAutocompleteModel.bind(this));

    on("stats/getTokensPerDay", async (msg) => {
      const rows = await DevDataSqliteDb.getTokensPerDay();
      return rows;
    });
    on("stats/getTokensPerModel", async (msg) => {
      const rows = await DevDataSqliteDb.getTokensPerModel();
      return rows;
    });

    on("index/forceReIndex", async ({ data }) => {
      const { config } = await this.configHandler.loadConfig();
      if (!config || config.disableIndexing) {
        return; // TODO silent in case of commands?
      }
      walkDirCache.invalidate();
      if (data?.shouldClearIndexes) {
        await this.codeBaseIndexer.clearIndexes();
      }
      const dirs = data?.dirs ?? (await this.ide.getWorkspaceDirs());
      await this.codeBaseIndexer.refreshCodebaseIndex(dirs);
    });
    on("index/setPaused", (msg) => {
      this.globalContext.update("indexingPaused", msg.data);
      // Update using the new setter instead of token
      this.codeBaseIndexer.paused = msg.data;
    });
    on("index/indexingProgressBarInitialized", async (msg) => {
      // Triggered when progress bar is initialized.
      // If a non-default state has been stored, update the indexing display to that state
      const currentState = this.codeBaseIndexer.currentIndexingState;

      if (currentState.status !== "loading") {
        void this.messenger.request("indexProgress", currentState);
      }
    });

    // File changes - TODO - remove remaining logic for these from IDEs where possible
    on("files/changed", this.handleFilesChanged.bind(this));
    const refreshIfNotIgnored = async (uris: string[]) => {
      const toRefresh: string[] = [];
      for (const uri of uris) {
        const ignore = await shouldIgnore(uri, this.ide);
        if (!ignore) {
          toRefresh.push(uri);
        }
      }
      if (toRefresh.length > 0) {
        this.messenger.send("refreshSubmenuItems", {
          providers: ["file"],
        });
        const { config } = await this.configHandler.loadConfig();
        if (config && !config.disableIndexing) {
          await this.codeBaseIndexer.refreshCodebaseIndexFiles(toRefresh);
        }
      }
    };

    on("files/created", async ({ data }) => {
      if (!data?.uris?.length) {
        return;
      }

      walkDirCache.invalidate();
      void refreshIfNotIgnored(data.uris);

      const colocatedRulesUris = data.uris.filter(isColocatedRulesFile);
      const nonColocatedRuleUris = data.uris.filter(
        (uri) => !isColocatedRulesFile(uri),
      );
      if (colocatedRulesUris) {
        const rulesCache = CodebaseRulesCache.getInstance();
        void Promise.all(
          colocatedRulesUris.map((uri) => rulesCache.update(this.ide, uri)),
        ).then(() => {
          void this.configHandler.reloadConfig("Codebase rule file created");
        });
      }

      // If it's a local config being created, we want to reload all configs so it shows up in the list
      if (nonColocatedRuleUris.some(isContinueAgentConfigFile)) {
        await this.configHandler.refreshAll("Local config file created");
      } else if (nonColocatedRuleUris.some(isContinueConfigRelatedUri)) {
        await this.configHandler.reloadConfig(
          ".continuous config-related file created",
        );
      }
    });

    on("files/deleted", async ({ data }) => {
      if (!data?.uris?.length) {
        return;
      }

      walkDirCache.invalidate();
      void refreshIfNotIgnored(data.uris);

      const colocatedRulesUris = data.uris.filter(isColocatedRulesFile);
      const nonColocatedRuleUris = data.uris.filter(
        (uri) => !isColocatedRulesFile(uri),
      );

      if (colocatedRulesUris) {
        const rulesCache = CodebaseRulesCache.getInstance();
        void Promise.all(
          colocatedRulesUris.map((uri) => rulesCache.remove(uri)),
        ).then(() => {
          void this.configHandler.reloadConfig("Codebase rule file deleted");
        });
      }

      // If it's a local config being deleted, we want to reload all configs so it disappears from the list
      if (nonColocatedRuleUris.some(isContinueAgentConfigFile)) {
        await this.configHandler.refreshAll("Local config file deleted");
      } else if (nonColocatedRuleUris.some(isContinueConfigRelatedUri)) {
        await this.configHandler.reloadConfig(
          ".continuous config-related file deleted",
        );
      }
    });

    on("files/closed", async ({ data }) => {
      console.debug("deleteChain called from files/closed");
      await NextEditProvider.getInstance().deleteChain();

      try {
        const fileUris = await this.ide.getOpenFiles();
        if (fileUris) {
          const filepaths = fileUris.map((uri) => uri.toString());

          if (!prevFilepaths.filepaths.length) {
            prevFilepaths.filepaths = filepaths;
          }

          // If there is a removal, including if the number of tabs is the same (which can happen with temp tabs)
          if (filepaths.length <= prevFilepaths.filepaths.length) {
            // Remove files from cache that are no longer open (i.e. in the cache but not in the list of opened tabs)
            for (const [key, _] of openedFilesLruCache.entriesDescending()) {
              if (!filepaths.includes(key)) {
                openedFilesLruCache.delete(key);
              }
            }
          }
          prevFilepaths.filepaths = filepaths;
        }
      } catch (e) {
        Logger.error(
          `didChangeVisibleTextEditors: failed to update openedFilesLruCache`,
        );
      }

      if (data.uris) {
        this.messenger.send("didCloseFiles", {
          uris: data.uris,
        });
      }
    });

    on("files/opened", async ({ data: { uris } }) => {
      if (uris) {
        for (const filepath of uris) {
          try {
            const ignore = await shouldIgnore(filepath, this.ide);
            if (!ignore) {
              // Set the active file as most recently used (need to force recency update by deleting and re-adding)
              if (openedFilesLruCache.has(filepath)) {
                openedFilesLruCache.delete(filepath);
              }
              openedFilesLruCache.set(filepath, filepath);
            }
          } catch (e) {
            Logger.error(
              `files/opened: failed to update openedFiles cache for ${filepath}`,
            );
          }
        }
      }
    });

    on("files/smallEdit", async ({ data }) => {
      const EDIT_AGGREGATION_OPTIONS = {
        deltaT: 1.0,
        deltaL: 5,
        maxEdits: 500,
        maxDuration: 120.0,
        contextSize: 5,
      };

      EditAggregator.getInstance(
        EDIT_AGGREGATION_OPTIONS,
        (
          beforeAfterdiff: BeforeAfterDiff,
          cursorPosBeforeEdit: Position,
          cursorPosAfterPrevEdit: Position,
        ) => {
          void processSmallEdit(
            beforeAfterdiff,
            cursorPosBeforeEdit,
            cursorPosAfterPrevEdit,
            data.configHandler,
            data.getDefsFromLspFunction,
            this.ide,
          );
        },
      );

      const workspaceDir =
        data.actions.length > 0 ? data.actions[0].workspaceDir : undefined;

      // Store the latest context data
      const instance = EditAggregator.getInstance();
      (instance as any).latestContextData = {
        configHandler: data.configHandler,
        getDefsFromLspFunction: data.getDefsFromLspFunction,
        recentlyEditedRanges: data.recentlyEditedRanges,
        recentlyVisitedRanges: data.recentlyVisitedRanges,
        workspaceDir: workspaceDir,
      };

      // queueMicrotask prevents blocking the UI thread during typing
      queueMicrotask(() => {
        void EditAggregator.getInstance().processEdits(data.actions);
      });
    });

    // Docs, etc. indexing
    on("indexing/reindex", async (msg) => {
      if (msg.data.type === "docs") {
        void this.docsService.reindexDoc(msg.data.id);
      }
    });
    on("indexing/abort", async (msg) => {
      if (msg.data.type === "docs") {
        this.docsService.abort(msg.data.id);
      }
    });
    on("indexing/setPaused", async (msg) => {
      if (msg.data.type === "docs") {
      }
    });
    on("docs/initStatuses", async (msg) => {
      void this.docsService.initStatuses();
    });
    on("docs/getDetails", async (msg) => {
      return await this.docsService.getDetails(msg.data.startUrl);
    });
    on("docs/getIndexedPages", async (msg) => {
      const pages = await this.docsService.getIndexedPages(msg.data.startUrl);
      return Array.from(pages);
    });

    on("didChangeSelectedProfile", async (msg) => {
      if (msg.data.id) {
        await this.configHandler.setSelectedProfileId(msg.data.id);
      }
    });

    on("auth/getAuthUrl", async (_msg) => {
      return { url: "" };
    });

    on(
      "tools/call",
      async ({
        data: {
          toolCall,
          workspaceDirs,
          allowOutsideWorkspace,
          allowSecretFiles,
          runawayAction,
          sessionId,
        },
        messageId,
      }) => {
        // The chat's stop button aborts this message id
        const abortController = this.addMessageAbortController(
          messageId,
          sessionId,
        );
        // And "end it" on a running call aborts it by the call's id
        const callAbort = this.toolCallAborts.add(toolCall.id, sessionId);
        callAbort.signal.addEventListener("abort", () =>
          abortController.abort(),
        );
        try {
          return await this.handleToolCall(
            toolCall,
            workspaceDirs,
            allowOutsideWorkspace,
            runawayAction,
            sessionId,
            allowSecretFiles,
            abortController.signal,
          );
        } finally {
          this.messageAbortControllers.release(messageId, abortController);
          this.toolCallAborts.release(toolCall.id, callAbort);
        }
      },
    );

    this.registerPolicyHandlers();

    on(
      "tools/evaluatePolicy",
      async ({
        data: {
          toolName,
          basePolicy,
          parsedArgs,
          processedArgs,
          approval,
          callId,
          sessionId,
          agent,
          history,
          withheld,
          planMode,
        },
      }) => {
        // Withheld while the prompt cache is warm (C88): refused whatever the
        // rules say, and written to the audit trail with the reason
        if (withheld) {
          const refused = {
            policy: "disabled" as const,
            source: "tool-setting" as const,
            reason: withheld,
          };
          recordPolicyDecision(
            getAuditTrail(),
            {
              session: sessionId,
              callId,
              toolName,
              parsedArgs,
              approval,
              agent,
            },
            basePolicy,
            refused,
          );
          recordedDecisions.record(callId, toolName, parsedArgs, "deny");
          return refused;
        }
        const { config } = await this.configHandler.loadConfigForToolCheck();
        if (!config) {
          throw new Error("Config not loaded");
        }

        // A tool the gui answers (send_message) is not in the config's list,
        // but the person's levels and rules still decide it
        const tool = toolForPolicy(config.tools, toolName);
        // The folder lets git be vouched as read-only after its config is checked
        const dirs = await this.ide.getWorkspaceDirs();
        // The shell that will read a terminal command: the one started here,
        // or unknown when it goes to a remote window's terminal
        const shell = executionShell((await this.ide.getIdeInfo()).remoteName);
        const result = evaluateToolPolicyWithRules({
          tool,
          toolName,
          basePolicy,
          parsedArgs,
          processedArgs,
          permissions: config.toolPermissions,
          // Each rule named after the file it came from, in the reasons
          ...(config.toolPermissions
            ? {
                permissionSources: ruleSourcesOfLoadedConfig(
                  config.toolPermissions,
                ),
              }
            : {}),
          approval,
          // The Web area's facts (WB45): web.enabled, this session's grants
          // and blocks, and the URLs the person wrote (when history is sent)
          web: webCallContext({
            config: getWebConfig(),
            grants: webGrantsFor(sessionId),
            userMessages: history?.userMessages,
            hostAllow: readUserHostAllow(),
          }),
          trustedDomains: readUserTrustedDomains(),
          envNames: readUserEnvNames(),
          largeChangeLines: readUserLargeChangeLines(),
          // Plan mode's hold is the engine's, so the audit trail records it
          ...(planMode ? { planMode: true } : {}),
          ...(dirs[0]
            ? { cwd: terminalCwdForPolicy(toolName, parsedArgs, dirs) }
            : {}),
          ...deputyWorkspace(
            withAdditionalFolders(dirs, readUserAdditionalFolders()),
          ),
          shell: shell.kind,
          // The tainted-session rule's fact (nothing when the rule is off)
          // and B92's secret read (whatever the rule says)
          ...taintInput(sessionId, callId),
        });
        // Core keeps the Questions level it was last told, for what is asked
        // outside a tool call (an MCP server's elicitation)
        setQuestionsLevel(approval?.levels?.questions);
        recordPolicyDecision(
          getAuditTrail(),
          {
            session: sessionId,
            callId,
            toolName,
            parsedArgs,
            approval,
            agent,
            shell,
          },
          basePolicy,
          result,
        );
        // What this call is approved against (mcpCallApprovals.ts)
        if (result.policy !== "disabled") {
          noteCheckedTool(callId, tool, sessionId);
        }
        // What a later loop/runCheck for this call is held to
        recordedDecisions.record(
          callId,
          toolName,
          parsedArgs,
          auditPolicyOf(clampPolicy(basePolicy, result)),
        );
        // Shadow mode (off unless the person's config turns it on): beside the decision, never in it
        void this.shadowIde.afterPolicy(
          { session: sessionId, callId, toolName, parsedArgs, history, agent },
          basePolicy,
          result,
          () => ({
            reviewer: config.selectedModelByRole.reviewer,
            environment: { workspaceDirs: dirs, os: process.platform },
            reasoning: reasoningOptionsForEffort(
              config.modeModels?.reviewer?.reasoningEffort,
            ),
          }),
        );
        // A refused call sent again, or rewritten a little and sent again: the
        // refusal the model reads says so and tells it not to send that call again
        if (
          result.policy === "disabled" &&
          sessionId &&
          builtinRuleOn(approval, "steer-repeated-calls")
        ) {
          const repeatNote = refusalSteer(
            recordRefusal(sessionId, toolName, parsedArgs, callId),
          );
          if (repeatNote) return { ...result, repeatNote };
        }
        return result;
      },
    );

    this.registerAutoReviewHandlers();

    on(
      "tools/preprocessArgs",
      async ({
        data: { toolName, args, workspaceDirs, allowOutsideWorkspace },
      }) => {
        const { config } = await this.configHandler.loadConfigForToolCheck();
        if (!config) {
          throw new Error("Config not loaded");
        }

        const tool = config?.tools.find((t) => t.function.name === toolName);
        if (!tool) {
          // Answered, not thrown: a wrong name is not a failure of the
          // arguments, and the caller says so with this text
          return {
            preprocessedArgs: undefined,
            errorReason: ContinueErrorReason.ToolNotFound,
            errorMessage: unknownToolResult(
              toolName,
              config.tools.map((t) => t.function.name),
              args,
            ),
          };
        }

        // Some models send an array, boolean or number as a string. Read here,
        // and handed back so the checks and the tool see the same value.
        const read = readArgsForTool(args, tool.function.parameters);
        const repaired =
          read.repairs.length > 0
            ? { args: read.args, argRepairs: read.repairs }
            : {};

        try {
          const preprocessedArgs = await tool.preprocessArgs?.(read.args, {
            ide: workspaceDirs?.length
              ? ideInWorkspace(this.ide, workspaceDirs)
              : this.ide,
            ...(allowOutsideWorkspace ? { allowOutsideWorkspace } : {}),
          });
          return {
            preprocessedArgs,
            ...repaired,
          };
        } catch (e) {
          let errorReason =
            e instanceof ContinueError ? e.reason : ContinueErrorReason.Unknown;
          let errorMessage =
            e instanceof Error
              ? e.message
              : `Error preprocessing tool call args for ${toolName}\n${JSON.stringify(args)}`;
          return {
            preprocessedArgs: undefined,
            errorReason,
            errorMessage,
            ...repaired,
          };
        }
      },
    );

    on("isItemTooBig", async ({ data: { item } }) => {
      return this.isItemTooBig(item);
    });

    this.registerLoopWorktreeHandlers();

    // Process state handlers
    on("process/markAsBackgrounded", async ({ data: { toolCallId } }) => {
      // Resolves the waiting runTerminalCommand call; the process keeps running
      markProcessAsBackgrounded(toolCallId);
      const record = findCommand(toolCallId);
      if (record) markBackground(record);
    });

    on(
      "process/isBackgrounded",
      async ({ data: { toolCallId }, messageId }) => {
        const isBackgrounded = isProcessBackgrounded(toolCallId);
        return isBackgrounded; // Return true to indicate the message was handled successfully
      },
    );

    on("process/killTerminalProcess", async ({ data: { toolCallId } }) => {
      await killTerminalProcess(toolCallId);
    });
  }

  /**
   * `workspaceDirs`: run the call in another checkout (a Loop worker's
   * worktree): the tool sees those folders as the workspace, and the exact
   * edit tools, otherwise applied through the client's diff review, run here.
   */
  private async handleToolCall(
    toolCall: ToolCall,
    workspaceDirs?: string[],
    allowOutsideWorkspace?: boolean,
    runawayAction?: "stop" | "keep-running",
    sessionId?: string,
    allowSecretFiles?: boolean,
    abortSignal?: AbortSignal,
  ) {
    const { config } = await this.configHandler.loadConfigForToolCheck();
    if (!config) {
      throw new Error("Config not loaded");
    }

    const tool = config.tools.find(
      (t) => t.function.name === toolCall.function.name,
    );

    if (!tool) {
      throw new Error(
        unknownToolResult(
          toolCall.function.name,
          config.tools.map((t) => t.function.name),
          toolCall.function.arguments,
        ),
      );
    }

    if (!config.selectedModelByRole.chat) {
      throw new Error("No chat model selected");
    }

    // Define a callback for streaming output updates
    const onPartialOutput = (params: {
      toolCallId: string;
      contextItems: ContextItem[];
    }) => {
      this.messenger.send("toolCallPartialOutput", params);
    };

    const inWorkspace = workspaceDirs?.length ? workspaceDirs : undefined;
    const trail = getAuditTrail();
    // A call that reaches here was allowed, or asked and was approved
    trail.answer(toolCall.id, true);
    void this.shadowIde.answered(toolCall.id, true);
    const startedAt = Date.now();
    let result;
    try {
      result = await callTool(tool, toolCall, {
        config,
        ide: inWorkspace ? ideInWorkspace(this.ide, inWorkspace) : this.ide,
        workspaceDirs: inWorkspace,
        ...(allowOutsideWorkspace ? { allowOutsideWorkspace } : {}),
        ...(allowSecretFiles ? { allowSecretFiles } : {}),
        llm: config.selectedModelByRole.chat,
        // The model picks the URL of fetch_url_content, and the search
        // endpoint is a third-party site: the global request headers go only
        // to the configured model endpoints, not to those hosts. Other tools
        // (HTTP tools) keep the global options.
        fetch:
          tool.function.name === BuiltInToolNames.FetchUrlContent ||
          tool.function.name === BuiltInToolNames.SearchWeb
            ? modelToolFetch(config)
            : (url, init) =>
                fetchwithRequestOptions(url, init, config.requestOptions),
        tool,
        toolCallId: toolCall.id,
        ...(abortSignal ? { abortSignal } : {}),
        onPartialOutput,
        codeBaseIndexer: this.codeBaseIndexer,
        ...(runawayAction ? { runawayAction } : {}),
        // Only the caller's: a subagent's call is decided under its parent's
        // session but has a store of its own
        ...(sessionId ? { sessionId } : {}),
      });
    } catch (e) {
      trail.outcome({
        callId: toolCall.id,
        tool: toolCall.function.name,
        ran: true,
        exit: 1,
        durMs: Date.now() - startedAt,
        error: e instanceof Error ? e.message : String(e),
      });
      throw e;
    }
    // A terminal command that ran and exited non-zero returns an ordinary
    // result, so how it ended is read from the command's record: its exit
    // code, or the signal that ended it and whether that was the time limit
    const end = result.errorMessage
      ? undefined
      : terminalEndOf(result.contextItems);
    trail.outcome({
      callId: toolCall.id,
      tool: toolCall.function.name,
      ran: true,
      durMs: Date.now() - startedAt,
      ...(result.errorMessage
        ? { exit: 1, error: result.errorMessage }
        : end
          ? {
              // A command ended by a signal has no exit code: none is recorded
              ...(end.exit !== undefined ? { exit: end.exit } : {}),
              ...(end.signal ? { signal: end.signal } : {}),
              ...(end.timedOut ? { timedOut: true as const } : {}),
              ...(end.error ? { error: end.error } : {}),
            }
          : {}),
      output: result.contextItems?.map((c) => c.content).join("\n") ?? "",
    });
    // The same call, with the same result, again and again: the result says so
    // and tells the model not to send that call again. It is in the tool result,
    // which is what the model reads (a note on the card alone would reach only
    // the person).
    if (sessionId && !builtinSwitchOff("steer-repeated-calls")) {
      const text = [
        ...(result.contextItems ?? []).map((c) => c.content),
        result.errorMessage ?? "",
      ].join("\n");
      let args: unknown = undefined;
      try {
        args = JSON.parse(toolCall.function.arguments || "{}");
      } catch {
        args = toolCall.function.arguments;
      }
      const count = recordResult(
        sessionId,
        toolCall.function.name,
        args,
        text,
        toolCall.id,
      );
      const note = resultSteer(count, toolCall.function.name);
      if (note) {
        result = {
          ...result,
          contextItems: [
            ...(result.contextItems ?? []),
            {
              name: "Repeated call",
              description: `The same call, ${count} times in a row`,
              content: note,
              hidden: false,
            },
          ],
        };
      }
    }
    // One stuck note on this result, unless the repeat guard already wrote
    // one for the same repeat-call. Old notes are stripped before detecting.
    const repeated = (result.contextItems ?? []).some(
      (item) => item.name === "Repeated call",
    );
    if (sessionId && !repeated) {
      try {
        const text = [
          ...(result.contextItems ?? []).map((c) => c.content),
          result.errorMessage ?? "",
        ].join("\n");
        const note = stuckNoteForIdeCall(
          sessionId,
          historyManager.load(sessionId).history,
          toolCall,
          text,
          !!result.errorMessage,
          trail.enabled ? trail.dir : undefined,
        );
        if (note) {
          result = appendStuckNoteToResult(result, note);
        }
      } catch {
        // a stuck note must not fail the tool call
      }
    }
    return result;
  }

  private async isItemTooBig(item: ContextItemWithId) {
    const { config } = await this.configHandler.loadConfig();
    if (!config) {
      return false;
    }

    const llm = config?.selectedModelByRole.chat;
    if (!llm) {
      throw new Error("No chat model selected");
    }

    const tokens = countTokens(item.content, llm.model);

    // The room chat keeps, not the whole maxTokens: that may exceed the window
    const room =
      llm.contextLength -
      countingSafetyBuffer(llm.contextLength) -
      outputReserve(llm.contextLength, llm.completionOptions?.maxTokens);
    if (tokens > room) {
      return true;
    }

    return false;
  }

  /** Local configs plus the providers files: where plaintext keys can be. */
  private async getKeyScanFiles(): Promise<ConfigFileContent[]> {
    const files = await this.configHandler.getLocalConfigFiles();
    const globalProviders = getGlobalProvidersPath();
    if (fs.existsSync(globalProviders)) {
      files.push({
        uri: localPathToUri(globalProviders),
        label: "providers.yaml",
        content: fs.readFileSync(globalProviders, "utf8"),
      });
    }
    files.push(...(await readWorkspaceProvidersFiles(this.ide)));
    return files;
  }

  private plaintextKeysOffered = new Set<string>();
  private offeringPlaintextKeys = false;

  /**
   * The selected model has no known context window (128,000 would be
   * assumed): ask its own server once what it lists, keep the answer for this
   * session, and reload the config so the model comes back with it. A local
   * server is also asked for `/props`, whose `n_ctx` is the window one
   * conversation gets there (llama.cpp, Basalt); it wins over the list. Only
   * the model's own endpoint is asked, with its own key; nothing is asked
   * with model information updates off. Never throws.
   */
  private async learnUnknownWindow(llm: ILLM | undefined): Promise<void> {
    try {
      const model = llm as
        | (BaseLLM & { openaiAdapter?: { list(): Promise<unknown[]> } })
        | undefined;
      if (!model?.openaiAdapter || model.contextLengthSource !== "unknown") {
        return;
      }
      if (readModelCatalogSettings().policy === "off") return;
      if (!firstAttempt(model.limitsKey)) return;
      const local = !!model.apiBase && isLocalApiBase(model.apiBase);
      const [listed, props] = await Promise.all([
        model.openaiAdapter
          .list()
          .then((data) => limitsFromModelsBody({ data }, model.model))
          .catch(() => undefined),
        local && model.apiBase
          ? serverCapabilities(
              model.apiBase,
              model.apiKey,
              fetch,
              3000,
              model.requestOptions,
            )
          : Promise.resolve(undefined),
      ]);
      const facts = usableLearnedFacts(
        props?.contextLength
          ? {
              ...listed,
              contextLength: props.contextLength,
              kind: "loaded",
              field: "default_generation_settings.n_ctx",
            }
          : listed,
      );
      if (!facts) return;
      // The reload that shows it follows from this (reloadConfigWhenLearned)
      rememberLearned(model.limitsKey, facts);
    } catch {
      // advisory: the default window stays
    }
  }

  private serverFactsAskedAt = new Map<string, number>();

  /**
   * The selected model is on a local OpenAI-compatible server: ask its status
   * endpoints what it runs (serverFactsStore.ts), in the background, even
   * when the config sets a window, so the two can be compared. A change
   * reloads the config (reloadConfigWhenLearned). Asked at most once a
   * minute per model, so the reload that follows does not ask again; nothing
   * is asked with model information updates off. Never throws.
   */
  private async refreshLocalServerFacts(llm: ILLM | undefined): Promise<void> {
    try {
      const model = llm as BaseLLM | undefined;
      if (!model?.apiBase || !isLocalApiBase(model.apiBase)) return;
      if (
        !(model.constructor as typeof BaseLLM).openAICompatible &&
        !model.isLocalOllama()
      ) {
        return;
      }
      if (readModelCatalogSettings().policy === "off") return;
      const key = `${model.apiBase}\n${model.model}`;
      const last = this.serverFactsAskedAt.get(key) ?? 0;
      if (Date.now() - last < 60_000) return;
      this.serverFactsAskedAt.set(key, Date.now());
      await refreshServerFacts({
        apiBase: model.apiBase,
        apiKey: model.apiKey,
        model: model.model,
        requestOptions: model.requestOptions,
      });
    } catch {
      // advisory: the facts last seen stay
    }
  }

  /**
   * After a config loads, offer once per session to move API keys written as
   * plain text into secure storage. Only offered when the editor has secure
   * storage; ~/.continuous/.env would still be plain text.
   */

  /**
   * A refreshed answer from the selected model's provider: the window and
   * output cap the person did not set follow it, a deprecation or shutdown
   * date reaches the model chip's notice, and the chip asks again.
   */
  private applyModelFacts(
    target: RefreshTarget,
    facts: ProviderModelFacts,
  ): void {
    const llm = this.selectedChatModel;
    const current = refreshTargetOf(llm);
    if (llm && current && targetKey(current) === targetKey(target)) {
      (llm as Partial<BaseLLM>).applyProviderModelFacts?.(facts);
    }
    if (facts.retiresAt || (facts.lifecycle && facts.lifecycle !== "active")) {
      recordLive(
        target.model,
        {
          lifecycle: facts.lifecycle,
          deprecatedAt: facts.deprecatedAt,
          retiresAt: facts.retiresAt,
        },
        new Date().toISOString().slice(0, 10),
      );
    }
    this.messenger.send("model/infoUpdated", {
      provider: target.provider,
      model: target.model,
    });
  }

  private async offerToMovePlaintextKeys(): Promise<void> {
    if (this.offeringPlaintextKeys) return;
    if (this.globalContext.get("skipPlaintextKeyOffer")) return;
    this.offeringPlaintextKeys = true;
    try {
      const keys = findPlaintextKeys(await this.getKeyScanFiles()).filter(
        (k) => !this.plaintextKeysOffered.has(k.id),
      );
      if (keys.length === 0) return;
      if (!(await isSecureStorageAvailable(this.ide))) return;
      for (const k of keys) this.plaintextKeysOffered.add(k.id);

      const files = [...new Set(keys.map((k) => k.fileLabel))].join(", ");
      const move = "Move to secure storage";
      const never = "Don't ask again";
      const choice = await this.ide.showToast(
        "warning",
        `${keys.length === 1 ? "An API key is" : `${keys.length} API keys are`} written in plain text in ${files}. Move ${keys.length === 1 ? "it" : "them"} to the editor's secure storage? The config will refer to ${keys.length === 1 ? "it" : "them"} with \${{ secrets.NAME }}.`,
        move,
        "Not now",
        never,
      );
      if (choice === never) {
        this.globalContext.update("skipPlaintextKeyOffer", true);
        return;
      }
      if (choice !== move) return;
      const result = await movePlaintextKeys(
        this.ide,
        keys.map((k) => k.id),
        { storage: "secure", continueDir: getContinueGlobalPath() },
      );
      if (result.failed.length > 0) {
        void this.ide.showToast(
          "error",
          `${result.moved.length} key(s) moved; ${result.failed.length} could not be: ${result.failed[0].error}`,
        );
      } else {
        void this.ide.showToast(
          "info",
          `${result.moved.length === 1 ? "The key is" : `${result.moved.length} keys are`} now in secure storage.`,
        );
      }
      if (result.moved.length > 0) {
        await this.configHandler.reloadConfig("Plaintext keys moved");
      }
    } catch (e) {
      console.warn("Could not check for plaintext API keys", e);
    } finally {
      this.offeringPlaintextKeys = false;
    }
  }

  private handleAddAutocompleteModel(
    msg: Message<{
      model: ModelDescription;
    }>,
  ) {
    const model = msg.data.model;
    editConfigFile(
      (config) => {
        return {
          ...config,
          tabAutocompleteModel: model,
        };
      },
      (config) => ({
        ...config,
        models: [
          ...(config.models ?? []),
          {
            name: model.title,
            provider: model.provider,
            model: model.model,
            apiKey: model.apiKey,
            roles: ["autocomplete"],
            apiBase: model.apiBase,
          },
        ],
      }),
    );
    void this.configHandler.reloadConfig("Autocomplete model added");
  }

  private async handleFilesChanged({
    data,
  }: Message<{
    uris?: string[];
  }>): Promise<void> {
    if (data?.uris?.length) {
      const diffCache = GitDiffCache.getInstance(getDiffFn(this.ide));
      diffCache.invalidate();
      walkDirCache.invalidate(); // safe approach for now - TODO - only invalidate on relevant changes
      const currentProfileUri =
        this.configHandler.currentProfile?.profileDescription.uri ?? "";
      for (const uri of data.uris) {
        if (URI.equal(uri, currentProfileUri)) {
          // Trigger a toast notification to provide UI feedback that config has been updated
          const showToast =
            this.globalContext.get("showConfigUpdateToast") ?? true;
          if (showToast) {
            const selection = await this.ide.showToast(
              "info",
              "Config updated",
              "Don't show again",
            );
            if (selection === "Don't show again") {
              this.globalContext.update("showConfigUpdateToast", false);
            }
          }
          await this.configHandler.reloadConfig(
            "Current profile config file updated",
          );
          continue;
        }
        // Accounts and the model catalog are read by every config
        if (/[\\/]\.continue[\\/](providers|models)\.yaml$/.test(uri)) {
          await this.configHandler.reloadConfig(
            "providers.yaml or models.yaml updated",
          );
          continue;
        }
        if (isColocatedRulesFile(uri)) {
          try {
            const codebaseRulesCache = CodebaseRulesCache.getInstance();
            void codebaseRulesCache.update(this.ide, uri).then(() => {
              void this.configHandler.reloadConfig("Codebase rule update");
            });
          } catch (e) {
            Logger.error(`Failed to update codebase rule: ${e}`);
          }
        } else if (isContinueConfigRelatedUri(uri)) {
          await this.configHandler.reloadConfig(
            "Local config-related file updated",
          );
        } else if (isIgnoreFile(uri) || uri.endsWith(".gitignore")) {
          // Reindex the workspaces
          this.invoke("index/forceReIndex", {
            shouldClearIndexes: true,
          });
        } else {
          const { config } = await this.configHandler.loadConfig();
          if (config && !config.disableIndexing) {
            // Reindex the file
            const ignore = await shouldIgnore(uri, this.ide);
            if (!ignore) {
              await this.codeBaseIndexer.refreshCodebaseIndexFiles([uri]);
            }
          }
        }
      }
    }
  }

  private async handleListModels(msg: Message<{ title: string }>) {
    const { config } = await this.configHandler.loadConfig();
    if (!config) {
      return [];
    }

    const model =
      config.modelsByRole.chat.find(
        (model) => model.title === msg.data.title,
      ) ??
      config.modelsByRole.chat.find((model) =>
        model.title?.startsWith(msg.data.title),
      );

    try {
      if (model) {
        return await model.listModels();
      } else {
        if (msg.data.title === "Ollama") {
          const models = await new Ollama({ model: "" }).listModels();
          return models;
        } else if (msg.data.title === "Lemonade") {
          const models = await new Lemonade({ model: "" }).listModels();
          return models;
        } else {
          return undefined;
        }
      }
    } catch (e) {
      console.debug(`Error listing Ollama models: ${e}`);
      return undefined;
    }
  }

  private async handleCompleteOnboarding(
    msg: Message<CompleteOnboardingPayload>,
  ) {
    const { mode, local } = msg.data;

    let editConfigYamlCallback: (config: ConfigYaml) => ConfigYaml;

    switch (mode) {
      case OnboardingModes.LOCAL:
        editConfigYamlCallback = (config) => setupLocalConfig(config, local);
        break;

      default:
        Logger.error(`Invalid mode: ${mode}`);
        editConfigYamlCallback = (config) => config;
    }

    editConfigFile((c) => c, editConfigYamlCallback, "main");

    void this.configHandler.reloadConfig("Onboarding completed");
  }

  private getContextItems = async (
    msg: Message<{
      name: string;
      query: string;
      fullInput: string;
      selectedCode: RangeInFile[];
      isInAgentMode: boolean;
    }>,
  ) => {
    const { config } = await this.configHandler.loadConfig();
    if (!config) {
      return [];
    }

    const { name, query, fullInput, selectedCode } = msg.data;

    const llm = (await this.configHandler.loadConfig()).config
      ?.selectedModelByRole.chat;

    if (!llm) {
      throw new Error("No chat model selected");
    }

    const provider = config.contextProviders?.find(
      (provider) => provider.description.title === name,
    );
    if (!provider) {
      return [];
    }

    try {
      const items = await provider.getContextItems(query, {
        config,
        llm,
        embeddingsProvider: config.selectedModelByRole.embed,
        fullInput,
        ide: this.ide,
        selectedCode,
        reranker: config.selectedModelByRole.rerank,
        fetch: (url, init) =>
          // Important note: context providers fetch uses global request options not LLM request options
          // Because LLM calls are handled separately
          fetchwithRequestOptions(url, init, config.requestOptions),
        isInAgentMode: msg.data.isInAgentMode,
      });

      return items.map((item) => {
        const id: ContextItemId = {
          providerTitle: provider.description.title,
          itemId: uuidv4(),
        };

        return { ...item, id };
      });
    } catch (e) {
      let knownError = false;

      if (e instanceof Error) {
        // After removing transformers JS embeddings provider from jetbrains
        // Should no longer see this error
        // if (e.message.toLowerCase().includes("embeddings provider")) {
        //   knownError = true;
        //   const toastOption = "See Docs";
        //   void this.ide
        //     .showToast(
        //       "error",
        //       `Set up an embeddings model to use @${name}`,
        //       toastOption,
        //     )
        //     .then((userSelection) => {
        //       if (userSelection === toastOption) {
        //         void this.ide.openUrl(
        //           "https://b1tninja.github.io/continuous/customize/model-roles/embeddings",
        //         );
        //       }
        //     });
        // }
      }
      if (!knownError) {
        void this.ide.showToast(
          "error",
          `Error getting context items from ${name}: ${e}`,
        );
      }
      return [];
    }
  };
}

/** The settings file the IDE and the CLI share. */
function policyFilePath(): string {
  return path.join(getContinueGlobalPath(), "permissions.yaml");
}

/** The refresh target for a selected model: Anthropic and OpenAI only. */
function refreshTargetOf(llm: ILLM | undefined): RefreshTarget | undefined {
  if (!llm?.model) return undefined;
  const provider = llm.providerName;
  if (provider !== "anthropic" && provider !== "openai") return undefined;
  return {
    provider,
    apiBase: llm.apiBase,
    apiKey: llm.apiKey,
    model: llm.model,
    requestOptions: llm.requestOptions,
  };
}
