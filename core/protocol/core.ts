import {
  BlockType,
  ConfigResult,
  DevDataLogEvent,
  ModelRole,
  ToolDialectSetting,
} from "@continuedev/config-yaml";
import { ToolPolicy } from "@continuedev/terminal-security";

import {
  AutocompleteInput,
  RecentlyEditedRange,
} from "../autocomplete/util/types";
import type { ElicitationResponse } from "../context/mcp/mcpElicitation";
import type { McpShownState } from "../context/mcp/MCPManagerSingleton";
import type {
  McpImportPreview,
  McpImportRequest,
  McpImportResult,
} from "../config/importClineMcp";
import type {
  McpWizardAnalyzeResponse,
  McpWizardGetDraftResponse,
  McpWizardListResponse,
  McpWizardMoveRequest,
  McpWizardMoveResponse,
  McpWizardParseRequest,
  McpWizardParseResponse,
  McpWizardProbeRequest,
  McpWizardProbeResponse,
  McpWizardRemoveRequest,
  McpWizardRemoveResponse,
  McpWizardSaveRequest,
  McpWizardSaveResponse,
  McpWizardScopesResponse,
  McpWizardTarget,
  McpWizardUpdateRequest,
} from "../config/mcpWizard/protocolHandlers";
import type {
  McpEnvPassthroughResponse,
  McpEnvPassthroughSaveRequest,
  McpEnvPassthroughSaveResponse,
} from "../config/mcpWizard/envPassthrough";
import type { McpTemplateSummary } from "../config/mcpWizard/templates";
import type { McpServerDraft } from "../config/mcpWizard/types";
import type {
  ModelBlockInfo,
  ModelEditPreview,
  ModelEditSaveResult,
} from "../config/modelEdit/modelBlockEdit";
import type { ModelPatchOp } from "../config/modelEdit/modelEditFields";
import { ProfileDescription } from "../config/ProfileLifecycleManager";
import type {
  MovePlaintextKeysResult,
  PlaintextKey,
  ProviderInstancesInfo,
  SaveProviderInstanceRequest,
  SaveProviderInstanceResult,
} from "../config/providers/types";
import type { IoSnapshot } from "../llm/ioRecord.js";
import type {
  SessionHistoryRange,
  SessionLookup,
  TrashSessionResult,
} from "../util/history.js";
import type { SessionSearchResult } from "../util/sessionSearch.js";
import type { TrashedSession } from "../util/sessionTrash.js";
import type {
  ProviderSetupInfo,
  SaveProviderModelsRequest,
  SaveProviderModelsResult,
} from "../config/providerSetup";
import { SharedConfigSchema } from "../config/sharedConfig";
import type { ModeModelsInput } from "../config/yaml/saveModeModels";
import type { RulesByModeInput } from "../config/yaml/saveRulesByMode";
import type { CommunityPrice } from "../llm/communityCatalog";
import type { DetectedLocalServer } from "../llm/localServers";
import type { PrewarmResult } from "../llm/localPrewarm";
import type { CatalogModel } from "../llm/openRouterCatalog";
import type { SubagentLoadResult } from "../subagents/loadSubagents";
import type { ApprovalSettings } from "../tools/permissions/approval";
import type {
  AutoReviewReply,
  AutoReviewRequest,
} from "../tools/permissions/auto/handler";
import type { DecisionSource as ToolDecisionSource } from "../tools/permissions/decide";
import type { RuleEditRequest } from "../tools/permissions/ruleEditorHandlers";
import { GlobalContextModelSelections } from "../util/GlobalContext";
import type {
  TerminalEnvironmentMode,
  TerminalEnvironmentStatus,
} from "../util/terminalEnvironment";
import type {
  WebSpotlightSave,
  WebSpotlightStatus,
} from "../util/userWebSettings";
import type { ApplyPatchResult, WorktreeInfo } from "../util/worktree";
import type { AuditListProtocol } from "./audit";

import {
  BaseSessionMetadata,
  BrowserSerializedContinueConfig,
  ChatMessage,
  CompiledMessagesResult,
  CompleteOnboardingPayload,
  ContextItem,
  ContextItemWithId,
  ContextSubmenuItem,
  DiffLine,
  DocsIndexingDetails,
  EnvironmentOff,
  ExperimentalModelRoles,
  FileSymbolMap,
  IdeSettings,
  LLMFullCompletionOptions,
  McpUiState,
  MessageOption,
  ModelDescription,
  PromptLog,
  RangeInFile,
  RangeInFileWithNextEditInfo,
  SerializedContinueConfig,
  Session,
  SessionDelta,
  SessionSaveResult,
  SessionEnvironment,
  SessionBackground,
  SessionStatus,
  SiteIndexingConfig,
  SlashCommandDescWithSource,
  StreamDiffLinesPayload,
  ToolArgRepair,
  ToolCall,
} from "../";
import { AutocompleteCodeSnippet } from "../autocomplete/snippets/types";
import { GetLspDefinitionsFunction } from "../autocomplete/types";
import { ConfigHandler } from "../config/ConfigHandler";
import { ProcessedItem } from "../nextEdit/NextEditPrefetchQueue";
import { NextEditOutcome } from "../nextEdit/types";
import { ContinueErrorReason } from "../util/errors";
import type { EndedCommand } from "../util/backgroundNotice";
import type { CommandSummary } from "../util/commandSummary";
import type { TurnContextAnswer } from "../util/environmentTurn";
import type { ProbeStatus } from "../util/measuredFacts";
import type { RetirementNotice } from "../util/modelRetirement";
import type { OpenAICompatTestResult } from "../util/openaiCompatTest";

export enum OnboardingModes {
  API_KEY = "API Key",
  LOCAL = "Local",
}

export interface ListHistoryOptions {
  offset?: number;
  limit?: number;
  workspaceDirectory?: string;
  /** Leave out sessions the person archived (the terminal agent's picker). */
  excludeArchived?: boolean;
  /** Leave out sessions started by another session (those with a `parent`). */
  excludeChildren?: boolean;
}

/** Connection settings the add-model form sends to try out Bedrock before saving. */
export interface BedrockConnectionParams {
  /** "mantle" targets the OpenAI-compatible bedrock-mantle endpoint; default is bedrock-runtime. */
  endpoint?: "mantle";
  mantlePathPrefix?: string;
  maxTokensParam?: string;
  region?: string;
  apiKey?: string;
  apiBase?: string;
  profile?: string;
  accessKeyId?: string;
  secretAccessKey?: string;
  sessionToken?: string;
  crossRegionInference?: string;
  serviceTier?: string;
  latency?: string;
  guardrailIdentifier?: string;
  guardrailVersion?: string;
}

export interface BedrockModelOptionInfo {
  id: string;
  name: string;
  provider: string;
  kind: "on-demand" | "inference-profile" | "application-profile";
  baseModelId?: string;
  legacy?: boolean;
  /** Anthropic model on an account that has not filled out the use-case form. */
  needsAnthropicUseCase?: boolean;
  /**
   * The account's access to the model (GetFoundationModelAvailability):
   * absent when not checked, "needs-access" when the agreement is missing
   * (a legacy model the account has not used lately shows the same), and
   * "pending" while an access request is open.
   */
  access?: "available" | "needs-access" | "pending";
  /**
   * Set when the account's applied tokens- or requests-per-minute quota for
   * this model on its route is 0 (Service Quotas): the warning to show
   * before the first request, with the Service Quotas console link.
   */
  quotaWarning?: string;
}

/** The optional Service Quotas check that runs with Test connection. */
export interface BedrockQuotaCheckInfo {
  /** `ok`: quotas known; `skipped`: not checked (see `note`); `off`: model information updates are off */
  status: "ok" | "skipped" | "off";
  /** One quiet line, e.g. "Quota check skipped: this profile lacks servicequotas:ListServiceQuotas" */
  note?: string;
  docsUrl?: string;
  fetchedAt?: string;
  /** How many listed models have a 0 quota on their route */
  zeroQuotaModels?: number;
}

export type BedrockListModelsResult =
  | {
      ok: true;
      models: BedrockModelOptionInfo[];
      quota?: BedrockQuotaCheckInfo;
    }
  | { ok: false; error: string };

/**
 * Whether the account lists the `global.` inference profile of a configured
 * Bedrock model that uses a regional ID. "unknown" when nothing could be
 * checked (not a Bedrock model, no regional prefix, or the listing failed).
 */
export type BedrockGlobalProfileStatus = "present" | "absent" | "unknown";

export type BedrockTestModelResult =
  | { ok: true; modelId: string; latencyMs: number; reply: string }
  | { ok: false; error: string };

/** The wizard's tool-call probe: what the model did with a made-up tool. */
export type BedrockProbeToolCallsResult =
  | {
      ok: true;
      label: string;
      kind: "native" | "text" | "none" | "unknown";
      /** What the model-family preset says about this model, when it has one. */
      preset?: string;
      /** Provider facts line (information only). */
      facts?: string;
    }
  | { ok: false; error: string };

export type ProfileFileResult =
  { ok: true; profileId?: string } | { ok: false; error: string };

export type ToCoreFromIdeOrWebviewProtocol = AuditListProtocol & {
  // Special
  ping: [string, string];
  abort: [undefined, void];
  abortAll: [undefined, void];
  cancelApply: [undefined, void];
  "llm/sessionBusy": [{ sessionId: string }, boolean];

  // History
  "history/list": [ListHistoryOptions, BaseSessionMetadata[]];
  /** Refused while another window or terminal has it open, unless `force`. */
  "history/delete": [{ id: string; force?: boolean }, void];
  "history/load": [{ id: string }, Session];
  /**
   * Opens a session for the chat. A large session with a compaction
   * checkpoint comes back from that checkpoint; earlier turns are stubs
   * until `history/loadRange` fills them. `rev` is what the next save
   * continues from.
   */
  "history/loadOpen": [
    { id: string },
    { session: Session; rev: string | null; from: number },
  ];
  /**
   * Items `[from, to)` of a session. `history/load` still returns the whole
   * session; this is the range a later load can use for a sealed prefix.
   */
  "history/loadRange": [
    { id: string; from: number; to: number },
    SessionHistoryRange,
  ];
  "history/save": [Session, SessionSaveResult | void];
  "history/saveDelta": [SessionDelta, SessionSaveResult];
  "history/deleteCompaction": [{ sessionId: string; index: number }, void];
  /**
   * The session's environment (the snapshot and its three texts), gathered
   * once for a new session; a saved one is sent back to freeze the terminal
   * executor at its shell again (core/util/environmentSession.ts).
   */
  "environment/session": [
    { saved?: SessionEnvironment },
    SessionEnvironment | EnvironmentOff,
  ];
  /**
   * The per-turn context for a message the person typed: the editor's state
   * and the commands still running, rendered for the session's level
   * (core/util/environmentEditor.ts). `attached`: the URIs of files whose
   * contents the message carries.
   */
  "environment/turnContext": [
    { environment: SessionEnvironment; attached?: string[] },
    TurnContextAnswer,
  ];
  /** The session's commands as list rows. */
  "commands/list": [{ sessionId: string }, CommandSummary[]];
  /**
   * The background commands among `toolCallIds` that ended and the agent has
   * not been told of, and which of the ids core still has a record for (one it
   * has not was running when the session closed).
   */
  "commands/endNotices": [
    { sessionId: string; toolCallIds: string[] },
    { ended: EndedCommand[]; known: string[] },
  ];
  /** Stops a running command, as stop_command does; `by` is the person. */
  "commands/stop": [{ sessionId: string; id: string }, { stopped: boolean }];
  /** The last lines of a command's output, plain and scrubbed, and its file. */
  "commands/output": [
    { sessionId: string; id: string; lines?: number },
    { lines: string[]; moreLines: number; path?: string } | undefined,
  ];
  "history/share": [{ id: string; outputDir?: string }, void];
  "history/clear": [undefined, void];
  /** Delete now: to the trash, restorable for 7 days (NI10). */
  "history/trash": [{ id: string; force?: boolean }, TrashSessionResult];
  "history/restore": [{ id: string }, BaseSessionMetadata];
  /**
   * Archive or unarchive: hides the session from lists; the file is kept.
   * `at`: when it was archived, for an archive made earlier (the webview's
   * own archive list, moved to core once); now when absent.
   */
  "history/archive": [
    { id: string; archived: boolean; at?: number },
    BaseSessionMetadata,
  ];
  /**
   * This window has the session open (it shows it, or runs it in the
   * background) until `history/close`: a cleanup or a trash in another
   * window or terminal leaves it alone, however long ago it was saved.
   */
  "history/open": [{ id: string }, void];
  /** This window no longer has the session open (it left it). */
  "history/close": [{ id: string }, void];
  /**
   * A window started or reloaded: it holds open only the sessions in `keep`,
   * and sessions an earlier webview of this process left open are closed.
   */
  "history/closeOthers": [{ keep: string[] }, void];
  /** Pin or unpin: pinned sessions are listed first; the file is kept as is. */
  "history/pin": [{ id: string; pinned: boolean }, BaseSessionMetadata];
  /** Rename in core: the title is normalized and the session file updated. */
  "history/rename": [{ id: string; title: string }, BaseSessionMetadata];
  /**
   * A live session's status, as the window that runs it derives it
   * (multi-session MS1). Stored in the session file and its sessions.json
   * entry through the same path as a save; nothing else of the session
   * changes. A session kept as one `.json` gets it in its list entry only, and
   * in the file with its next save. Answers the list entry, or undefined when no session with that
   * id is listed (not saved yet, deleted, or in the trash): nothing is then
   * written, and the session is not brought back. Core keeps what it was given
   * and writes it with the session's first save. `background` sets the mark of a
   * session that has something under way off screen, and `null` removes it: with
   * `backgroundUpTo`, only a mark whose `since` is not later. With `onlyLeftOver` the
   * status corrects one left behind by a window that is gone: it is written
   * only over a status that says the session goes on, and not while another
   * window or terminal agent has the session open.
   */
  "history/setRunFields": [
    {
      id: string;
      fields: {
        status?: SessionStatus;
        statusAt?: number;
        background?: SessionBackground | null;
      };
      onlyLeftOver?: boolean;
      backgroundUpTo?: number;
    },
    BaseSessionMetadata | undefined,
  ];
  /**
   * The list entries of the sessions named, or of those with a `background` mark
   * of the workspace named, each with whether another window or terminal agent has
   * it open. A session that is not listed (never saved,
   * deleted, in the trash) is left out of the answer.
   */
  "history/lookup": [
    { ids: string[] } | { background: string },
    SessionLookup[],
  ];
  "history/listTrash": [undefined, TrashedSession[]];
  /** "Delete permanently" in the trash. */
  "history/deleteFromTrash": [{ id: string }, void];
  "history/emptyTrash": [undefined, void];
  /** Message-text search over the newest sessions (bounded). */
  "history/search": [
    { query: string; maxSessions?: number; maxResults?: number },
    SessionSearchResult,
  ];
  "devdata/log": [DevDataLogEvent, void];
  /**
   * The I/O record since the app started (llm/ioRecord.ts): counts and
   * durations per model, from memory. A view asks while it is open.
   */
  "ioMonitor/record": [undefined, IoSnapshot];
  "config/addOpenAiKey": [string, void];
  "config/addModel": [
    {
      model: SerializedContinueConfig["models"][number];
      role?: keyof ExperimentalModelRoles;
    },
    void,
  ];
  "config/addLocalWorkspaceBlock": [
    { blockType: BlockType; baseFilename?: string },
    void,
  ];
  "config/addGlobalRule": [undefined | { baseFilename?: string }, void];
  "config/deleteRule": [{ filepath: string }, void];
  "config/newPromptFile": [undefined, void];
  "config/newAssistantFile": [undefined, void];
  /** Create a config (or a copy of `copyFrom`) and select it. */
  "config/createProfile": [
    {
      name: string;
      location: "global" | "workspace";
      copyFrom?: string;
    },
    ProfileFileResult,
  ];
  /** Rename a config; its id changes unless it is the main config. */
  "config/renameProfile": [
    { profileId: string; name: string },
    ProfileFileResult,
  ];
  /** Delete a config file; the main config cannot be deleted. */
  "config/deleteProfile": [{ profileId: string }, ProfileFileResult];
  "config/ideSettingsUpdate": [IdeSettings, void];
  "config/getSerializedProfileInfo": [
    undefined,
    {
      result: ConfigResult<BrowserSerializedContinueConfig>;
      profileId: string | null;
      profiles: ProfileDescription[];
    },
  ];
  "config/deleteModel": [{ title: string }, void];
  /**
   * Write `modeModels` in the global config.yaml (comments kept). Returns
   * whether a config.yaml was edited; false means there was none to edit.
   */
  "config/setModeModels": [ModeModelsInput, { saved: boolean }];
  /**
   * Set `toolDialect` on the model with this title in the local config.yaml
   * (the leak notice's one-click action). `saved` is false when there is no
   * such entry to edit.
   */
  "config/setToolDialect": [
    {
      title: string;
      toolDialect: ToolDialectSetting;
      /**
       * Ask in the IDE's own dialog first (the page cannot answer it). When
       * the answer is no, nothing is written and `declined` is true.
       */
      confirm?: string;
    },
    { saved: boolean; declined?: boolean },
  ];
  /**
   * The config.yaml entry of the model with this title, for the model
   * configuration dialog. Plain credential values are masked; secret
   * references are returned as names.
   */
  "config/getModelBlock": [{ title: string }, ModelBlockInfo];
  /** Check a change to that entry and return the YAML diff it would make. */
  "config/previewModelEdit": [
    { title: string; ops: ModelPatchOp[] },
    ModelEditPreview,
  ];
  /**
   * Write the change, if the file still matches the preview's `baseHash`.
   * Comments, key order and keys the dialog does not manage are kept.
   */
  "config/saveModelEdit": [
    { title: string; ops: ModelPatchOp[]; baseHash: string },
    ModelEditSaveResult,
  ];
  /**
   * The effective policy for the environment commands inherit, where it comes
   * from, and the NAMES (never values) of the variables in this process.
   */
  "config/getTerminalEnvironment": [
    undefined,
    TerminalEnvironmentStatus & {
      hostEnvNames: string[];
      credentialUrlNames: string[];
      /** The host's process.platform; a webview has no `process`. */
      platform?: NodeJS.Platform;
    },
  ];
  /**
   * Write `terminal.environment` / `passEnv` to the user's own config.yaml
   * (comments kept). `null` removes a field.
   */
  "config/setTerminalEnvironment": [
    { environment?: TerminalEnvironmentMode | null; passEnv?: string[] },
    { saved: boolean },
  ];
  /** `web.spotlight` as the settings page shows it: the value in force and where it comes from. */
  "config/getWebSpotlight": [undefined, WebSpotlightStatus];
  /** Write `web.spotlight` to the person's own config.yaml (comments kept). */
  "config/setWebSpotlight": [{ enabled: boolean }, WebSpotlightSave];
  /**
   * Switch rules on or off per mode in the global config.yaml (comments kept).
   * `null` removes a mode's entry. Returns false when there is no config.yaml.
   */
  "config/setRulesByMode": [RulesByModeInput, { saved: boolean }];
  /**
   * Change the person's own rules in the global config.yaml (comments kept,
   * only the core dialect written). Every answer is a named result; nothing is
   * written on a dry run, on a broken file, or when the file changed since
   * `baseHash`. `add` is also what "Always allow" sends.
   */
  "config/addToolRule": [
    RuleEditRequest,
    import("../tools/permissions/ruleEditor").ToolRuleEditResponse,
  ];
  "config/updateToolRule": [
    RuleEditRequest,
    import("../tools/permissions/ruleEditor").ToolRuleEditResponse,
  ];
  "config/removeToolRule": [
    RuleEditRequest,
    import("../tools/permissions/ruleEditor").ToolRuleEditResponse,
  ];
  /** Copy a rule from an assistant or workspace file into the person's own */
  "config/adoptToolRule": [
    RuleEditRequest,
    import("../tools/permissions/ruleEditor").ToolRuleEditResponse,
  ];
  /** Put back the file as it was before this session's last rule change, if it is unchanged since */
  "config/undoToolRule": [
    (
      | { source?: import("../tools/permissions/ruleAnalysis").ChangeSource }
      | undefined
    ),
    import("../tools/permissions/ruleEditor").UndoResponse,
  ];
  /**
   * Shadow reviewer (B16) as the Settings page shows it: the saved switch,
   * budget and timeout from the person's own config.yaml, and the spend and
   * review count from the shared spend ledger.
   */
  "audit/shadowSettings": [
    undefined,
    import("../tools/permissions/audit/shadowSettingsHandlers").ShadowSettingsView,
  ];
  /**
   * Change `audit.shadowReviewer` in the person's own config.yaml (comments
   * kept, only those keys written). Turning it on waits for the IDE's own
   * dialog. Budget: more than 0 and at most 100 dollars.
   */
  "audit/setShadowSettings": [
    import("../tools/permissions/audit/shadowConfig").ShadowChange,
    import("../tools/permissions/audit/shadowSettingsHandlers").ShadowSetResponse,
  ];
  /**
   * The narrowest allow rule for a pending tool call, or why there is none.
   * Nothing is written; "Always allow" then sends the rule to config/addToolRule.
   */
  "tools/suggestAllowRule": [
    { toolName: string; parsedArgs: Record<string, unknown> },
    (
      | {
          ok: true;
          rule: string;
          summary: string;
          /** The tool's own safety check would still ask; confirm before saving. */
          loosensCheck?: boolean;
        }
      | { ok: false; reason: string }
    ),
  ];
  /**
   * Whether a checkpoint would copy this file, judged where there is a file
   * system: the chat webview has none, so it cannot tell an 8.3 short name
   * that exists (MYLONG~1) from one that does not and asks here.
   */
  "checkpoints/judgeFile": [
    { uri: string },
    import("../util/checkpoints").CheckpointJudgement,
  ];
  "config/refreshProfiles": [
    (
      | undefined
      | {
          reason?: string;
          selectProfileId?: string;
        }
    ),
    void,
  ];
  "config/openProfile": [{ profileId: string | undefined }, void];
  "config/updateSharedConfig": [SharedConfigSchema, SharedConfigSchema];
  "config/updateSelectedModel": [
    {
      profileId: string;
      role: ModelRole;
      title: string | null;
    },
    GlobalContextModelSelections,
  ];
  /**
   * Take the user to where a secret that is missing on this machine must be
   * set: the .env file (created with an empty `NAME=` line), or the line of
   * the config that uses it.
   */
  /** Configured models grouped by provider connection. Never returns a key. */
  "config/getProviderSetup": [undefined, ProviderSetupInfo];
  /**
   * Add and remove models of one provider connection in config.yaml and, when
   * `key` is given, store the key where the user chose. The key value is
   * never written to config.yaml unless storage is "inline".
   */
  "config/saveProviderModels": [
    SaveProviderModelsRequest,
    SaveProviderModelsResult,
  ];
  /**
   * Find Cline and Roo Code MCP settings files and say what importing each
   * server would do. Lists secret names only, never values.
   */
  "config/previewMcpImport": [undefined, McpImportPreview];
  /**
   * Add the chosen servers from a detected Cline / Roo Code settings file to
   * config.yaml. Credentials become ${{ secrets.NAME }} references.
   */
  "config/importMcpServers": [McpImportRequest, McpImportResult];
  /** Store one secret (secure storage or ~/.continuous/.env) and reload. */
  "config/setSecret": [
    { secretName: string; value: string; storage: "secure" | "env" },
    {
      stored: boolean;
      error?: string;
      warning?: string;
      /** The name also has a plaintext copy in ~/.continuous/.env. */
      envShadowed?: boolean;
    },
  ];
  /**
   * Remove a secret's line from ~/.continuous/.env. Only sent after the user
   * agreed, and only honored when the value is in secure storage.
   */
  /**
   * Move a key from ~/.continuous/.env to secure storage, then remove the .env
   * line. The value is handled in core and never returned. config.yaml keeps
   * its `${{ secrets.NAME }}` reference.
   */
  "config/moveKeyToSecureStorage": [
    { secretName: string },
    { moved: boolean; envRemoved?: boolean; error?: string },
  ];
  "config/removeEnvSecret": [
    { secretName: string },
    { removed: boolean; error?: string },
  ];
  /** Provider instances (providers.yaml), with key state but no values. */
  "providers/list": [undefined, ProviderInstancesInfo];
  /** Add or edit an instance in ~/.continuous/providers.yaml. */
  "providers/save": [SaveProviderInstanceRequest, SaveProviderInstanceResult];
  /** Remove an instance from ~/.continuous/providers.yaml (its key is kept). */
  "providers/delete": [{ name: string }, { deleted: boolean; error?: string }];
  /**
   * Turn the selected config's models of one connection set up the old way
   * into a provider account, catalog models (models.yaml) and `from:`
   * entries. `converted` is how many models moved.
   */
  "config/convertConnectionToAccount": [
    {
      provider: string;
      connection: import("../config/providerSetup").ProviderConnectionKey;
      accountName?: string;
    },
    { account?: string; converted: number; error?: string },
  ];
  /**
   * Take one provider connection's models out of the selected config (and
   * their names out of modeModels). The account in providers.yaml, the
   * catalog models and stored keys are kept.
   */
  "config/removeProviderConnection": [
    import("../config/providerSetup").RemoveProviderConnectionRequest,
    import("../config/providerSetup").RemoveProviderConnectionResult,
  ];
  /** Add a model that uses a provider instance to the selected config. */
  "config/addConnectedModel": [
    { connection: string; model: string; name?: string; roles?: string[] },
    { saved: boolean; error?: string },
  ];
  /** API keys written as plain text in local configs and providers files. */
  "config/findPlaintextKeys": [
    undefined,
    { keys: PlaintextKey[]; secureStorageAvailable: boolean },
  ];
  /**
   * Store the chosen plaintext keys as secrets and replace each with a
   * `${{ secrets.NAME }}` reference. Values never leave core.
   */
  "config/movePlaintextKeys": [
    { ids: string[]; storage: "secure" | "env" },
    MovePlaintextKeysResult,
  ];
  "config/openSecretLocation": [
    { secretName: string; target: "env" | "configLine" },
    void,
  ];
  "context/getContextItems": [
    {
      name: string;
      query: string;
      fullInput: string;
      selectedCode: RangeInFile[];
      isInAgentMode: boolean;
    },
    ContextItemWithId[],
  ];

  "mcp/reloadServer": [
    {
      id: string;
    },
    void,
  ];
  "mcp/setServerEnabled": [{ id: string; enabled: boolean }, void];
  /** Approve MCP tools waiting for approval (TR4); returns the names pinned */
  "mcp/approveTools": [{ id: string; tools: string[] | "all" }, string[]];
  /**
   * The masked stderr a running local (stdio) server has written, for the
   * Logs panel. Empty for a remote or unknown server.
   */
  /**
   * Every server's state of now with its counts, scrubbed like the status
   * (mcpStatusForWebview.ts). The open Details of a server card asks for it.
   */
  "mcp/getStates": [undefined, McpShownState[]];
  "mcp/getLog": [
    { id: string },
    { text: string; truncated: boolean; lines: number },
  ];
  /**
   * What happened to a server over time (connected, did not start, stopped,
   * started again, its tools left the model's list), one line each, kept across
   * attempts. For the History panel; empty for an unknown server.
   */
  "mcp/getEvents": [
    { id: string },
    { text: string; truncated: boolean; lines: number },
  ];
  "mcp/getPrompt": [
    {
      serverName: string;
      promptName: string;
      args?: Record<string, string>;
    },
    {
      prompt: string;
      description: string | undefined;
    },
  ];
  "mcp/startAuthentication": [
    {
      serverId: string;
      serverUrl: string;
    },
    void,
  ];
  "mcp/removeAuthentication": [
    {
      serverId: string;
      serverUrl: string;
    },
    void,
  ];
  /*
    The MCP add dialog (MCPW4a, core/config/mcpWizard/protocolHandlers.ts).
    A secret value goes to core only inside a draft on mcp/probe and
    mcp/save, and no answer ever carries one: a credential from a paste
    comes back as a held marker, a saved one as its reference name.
  */
  /** The bundled templates (MCPW6), for the Start step's cards. */
  "mcp/listTemplates": [undefined, McpTemplateSummary[]];
  /** Read a README snippet, or open a template, as candidates to review. Runs nothing. */
  "mcp/parsePaste": [McpWizardParseRequest, McpWizardParseResponse];
  /** Launch safety (MCPW2) and the runtime line (MCPW10). Runs nothing. */
  "mcp/analyzeLaunch": [{ draft: McpServerDraft }, McpWizardAnalyzeResponse];
  /**
   * Test connection. Starts the command or connects only when `consent` is
   * exactly true, and never for a launch the analysis blocks.
   */
  "mcp/probe": [McpWizardProbeRequest, McpWizardProbeResponse];
  /** Servers a project folder holds, read from its files; nothing is run. */
  "mcp/detectFolder": [{ folder: string }, McpWizardParseResponse];
  /** Save to the person's own config.yaml (default) or "This project". */
  "mcp/save": [McpWizardSaveRequest, McpWizardSaveResponse];
  /** Saved servers in both scopes, names and references only. */
  "mcp/list": [undefined, McpWizardListResponse];
  /** Remove one saved server; its secrets are kept. */
  "mcp/remove": [McpWizardRemoveRequest, McpWizardRemoveResponse];
  /** Where a server can be saved (real paths), folder trust, and what the code does when a setting is left out. */
  "mcp/scopes": [undefined, McpWizardScopesResponse];
  /** The variables the person's own local servers are given (`mcpEnvPassthrough`), names only. */
  "mcp/getEnvPassthrough": [undefined, McpEnvPassthroughResponse];
  /** Write that list to config.yaml; `names: null` removes it. */
  "mcp/setEnvPassthrough": [
    McpEnvPassthroughSaveRequest,
    McpEnvPassthroughSaveResponse,
  ];
  /** One saved server as a draft to edit. A credential written in the file comes as a held marker. */
  "mcp/getDraft": [McpWizardTarget, McpWizardGetDraftResponse];
  /** Change one saved server in its own file; comments and other entries are kept. */
  "mcp/update": [McpWizardUpdateRequest, McpWizardSaveResponse];
  /**
   * Move or copy one saved server between "all my projects" and an open
   * folder. From a folder to all projects only when `consent` is exactly true.
   */
  "mcp/move": [McpWizardMoveRequest, McpWizardMoveResponse];
  "context/getSymbolsForFiles": [{ uris: string[] }, FileSymbolMap];
  "context/loadSubmenuItems": [{ title: string }, ContextSubmenuItem[]];
  "autocomplete/complete": [AutocompleteInput, string[]];
  "context/addDocs": [SiteIndexingConfig, void];
  "context/removeDocs": [Pick<SiteIndexingConfig, "startUrl">, void];
  "context/indexDocs": [{ reIndex: boolean }, void];
  "autocomplete/cancel": [undefined, void];
  "autocomplete/accept": [{ completionId: string }, void];
  "nextEdit/predict": [
    {
      input: AutocompleteInput;
      options?: {
        withChain?: boolean;
        usingFullFileDiff?: boolean;
      };
    },
    NextEditOutcome | undefined,
  ];
  "nextEdit/cancel": [undefined, void];
  "nextEdit/reject": [{ completionId: string }, void];
  "nextEdit/accept": [{ completionId: string }, void];
  "nextEdit/startChain": [undefined, void];
  "nextEdit/deleteChain": [undefined, void];
  "nextEdit/isChainAlive": [undefined, boolean];
  "nextEdit/queue/getProcessedCount": [undefined, number];
  "nextEdit/queue/dequeueProcessed": [undefined, ProcessedItem | null];
  "nextEdit/queue/processOne": [
    {
      ctx: {
        completionId: string;
        manuallyPassFileContents?: string;
        manuallyPassPrefix?: string;
        selectedCompletionInfo?: {
          text: string;
          range: Range;
        };
        isUntitledFile: boolean;
        recentlyVisitedRanges: AutocompleteCodeSnippet[];
        recentlyEditedRanges: RecentlyEditedRange[];
      };
      recentlyVisitedRanges: AutocompleteCodeSnippet[];
      recentlyEditedRanges: RecentlyEditedRange[];
    },
    void,
  ];
  "nextEdit/queue/clear": [undefined, void];
  "nextEdit/queue/abort": [undefined, void];
  "llm/complete": [
    {
      prompt: string;
      completionOptions: LLMFullCompletionOptions;
      title: string;
    },
    string,
  ];
  "llm/listModels": [{ title: string }, string[] | undefined];
  "bedrock/listModels": [BedrockConnectionParams, BedrockListModelsResult];
  "bedrock/globalProfile": [{ title: string }, BedrockGlobalProfileStatus];
  "bedrock/testModel": [
    BedrockConnectionParams & { model: string },
    BedrockTestModelResult,
  ];
  "openaiCompat/testConnection": [
    {
      provider: string;
      apiBase?: string;
      apiKey?: string;
      model?: string;
      /** The configured model id to check with `GET /models/{id}`. */
      checkModel?: string;
    },
    OpenAICompatTestResult,
  ];
  /**
   * The last local Test connection result for a model's endpoint, from the
   * measured-facts file (core/util/measuredFacts.ts). "unknown" when none.
   */
  "openaiCompat/probeStatus": [
    { provider: string; apiBase?: string; model: string },
    ProbeStatus,
  ];
  /**
   * The selected chat model's server had no room for the conversation at
   * `positions` (prompt and reply tokens, counted or estimated): remember it
   * (core/util/measuredCapacity.ts) and reload the config so the model comes
   * back with the lowered window. Answers the limit in force and the window
   * compaction now plans for; `{}` when nothing was recorded (no model, or a
   * model with no address). Never throws.
   */
  "llm/recordCapacityOverflow": [
    { title?: string; positions: number },
    { limit?: number; contextLength?: number },
  ];
  /** Accept the remembered capacity limit so compaction plans for it. True when there was one. */
  "llm/acceptCapacityLimit": [{ title?: string }, boolean];
  /** Forget the selected (or named) chat model's capacity limit. True when there was one. */
  "llm/clearCapacityLimit": [{ title?: string }, boolean];
  /**
   * The deprecation or retirement notice for a configured Anthropic model,
   * from the checked-in table and the lifecycle the user's own key last
   * returned (core/util/modelRetirement.ts). No network call.
   */
  "model/retirementNotice": [
    { provider: string; model: string },
    { notice?: RetirementNotice },
  ];
  "model/dismissRetirementNotice": [{ provider: string; model: string }, void];
  /**
   * The notices of several configured models at once (the picker, Settings >
   * Models): same sources as `model/retirementNotice`, not filtered by a
   * dismissal of the chip. No network call.
   */
  "model/retirementNotices": [
    { models: { provider: string; model: string }[] },
    {
      notices: { provider: string; model: string; notice: RetirementNotice }[];
    },
  ];
  "ollama/showHint": [
    { provider?: string; apiBase?: string; model: string },
    { serverParses?: boolean; toolsAdvertised?: boolean },
  ];
  "bedrock/probeToolCalls": [
    BedrockConnectionParams & { model: string },
    BedrockProbeToolCallsResult,
  ];
  "llm/streamChat": [
    {
      messages: ChatMessage[];
      completionOptions: LLMFullCompletionOptions;
      title: string;
      /** The chat this request belongs to, so Resume waits only for that session. */
      sessionId?: string;
      /**
       * When false, this request does not make the session busy for Send or
       * Resume. Used by `/btw`, which must not hold up the running turn.
       */
      blocksBusy?: boolean;
      messageOptions?: MessageOption;
      legacySlashCommandData?: {
        command: SlashCommandDescWithSource;
        input: string;
        contextItems: ContextItemWithId[];
        historyIndex: number;
        selectedCode: RangeInFile[];
      };
    },
    AsyncGenerator<ChatMessage, PromptLog>,
  ];
  streamDiffLines: [StreamDiffLinesPayload, AsyncGenerator<DiffLine>];
  getDiffLines: [{ oldContent: string; newContent: string }, DiffLine[]];
  "llm/compileChat": [
    { messages: ChatMessage[]; options: LLMFullCompletionOptions },
    CompiledMessagesResult,
  ];
  "chatDescriber/describe": [
    {
      text: string;
    },
    string | undefined,
  ];
  "conversation/compact": [
    {
      index: number;
      sessionId: string;
      /**
       * The conversation as the chat last sent it, so the summary request can
       * read a warm prompt cache. Sent only when that is worth doing.
       */
      prefix?: {
        messages: ChatMessage[];
        options: LLMFullCompletionOptions;
      };
      /**
       * A summary prepared in the background for exactly this span (planned
       * compaction): saved at `index` with no summary request.
       */
      summary?: string;
      /** Aborted by an "abort" message whose message id is `requestId`. */
      requestId?: string;
    },
    string | undefined,
  ];
  "stats/getTokensPerDay": [
    undefined,
    { day: string; promptTokens: number; generatedTokens: number }[],
  ];
  "stats/getTokensPerModel": [
    undefined,
    { model: string; promptTokens: number; generatedTokens: number }[],
  ];
  "tts/kill": [undefined, void];

  // Codebase indexing
  "index/setPaused": [boolean, void];
  "index/forceReIndex": [
    undefined | { dirs?: string[]; shouldClearIndexes?: boolean },
    void,
  ];
  "index/indexingProgressBarInitialized": [undefined, void];
  "onboarding/complete": [CompleteOnboardingPayload, void];

  // File changes
  "files/changed": [{ uris?: string[] }, void];
  "files/opened": [{ uris?: string[] }, void];
  "files/created": [{ uris?: string[] }, void];
  "files/deleted": [{ uris?: string[] }, void];
  "files/closed": [{ uris?: string[] }, void];
  "files/smallEdit": [
    {
      actions: RangeInFileWithNextEditInfo[];
      configHandler: ConfigHandler;
      getDefsFromLspFunction: GetLspDefinitionsFunction;
      recentlyEditedRanges: RecentlyEditedRange[];
      recentlyVisitedRanges: AutocompleteCodeSnippet[];
    },
    void,
  ];

  // Docs etc. Indexing. TODO move codebase to this
  "indexing/reindex": [{ type: string; id: string }, void];
  "indexing/abort": [{ type: string; id: string }, void];
  "indexing/setPaused": [{ type: string; id: string; paused: boolean }, void];
  "docs/getSuggestedDocs": [undefined, void];
  "docs/initStatuses": [undefined, void];
  "docs/getDetails": [{ startUrl: string }, DocsIndexingDetails];
  "docs/getIndexedPages": [{ startUrl: string }, string[]];
  addAutocompleteModel: [{ model: ModelDescription }, void];

  "auth/getAuthUrl": [{ useOnboarding: boolean }, { url: string }];
  /** Subagent definitions, read fresh from the agent folders on each call. */
  "subagents/list": [undefined, SubagentLoadResult];
  "tools/call": [
    {
      toolCall: ToolCall;
      /**
       * Run the call as if these folders (URIs) were the workspace: relative
       * paths resolve against them and a command runs in the first. For a
       * Loop worker's worktree; absolute paths stay as they are.
       */
      workspaceDirs?: string[];
      /**
       * The outside-paths check is off: the file tools may name a path
       * outside the workspace (tools/permissions/outsideEdits.ts). The decision
       * was made by tools/evaluatePolicy; this lets the tool resolve the path.
       */
      allowOutsideWorkspace?: boolean;
      /**
       * The protect-secrets check is off: the file tools may read and write
       * a file that looks like a secret (tools/permissions/outsideEdits.ts).
       */
      allowSecretFiles?: boolean;
      /**
       * What run_terminal_command does with output that looks like a
       * runaway, from the Tools policy level: "stop" (default) or
       * "keep-running" (Permissive and IDGAF).
       */
      runawayAction?: "stop" | "keep-running";
      /**
       * The session the call belongs to (a subagent's run: its own store id,
       * `subagentStoreId`), for the web content store. Without it the tool
       * has no session and nothing is stored.
       */
      sessionId?: string;
    },
    {
      contextItems: ContextItem[];
      errorMessage?: string;
      errorReason?: ContinueErrorReason;
      mcpUiState?: McpUiState;
    },
  ];
  /** The settings file shared with the CLI (plans/policy-areas.md, Settings). */
  "policy/load": [
    undefined,
    {
      settings: import("../tools/permissions/settingsFile").PolicyFileSettings;
      notices: string[];
      /** The person's own `largeChangeLines`; absent means the default */
      largeChangeLines?: number;
    },
  ];
  "policy/save": [
    import("../tools/permissions/settingsFile").PolicyFileUpdate,
    void,
  ];
  /**
   * The save, dry-run: the exact permissions.yaml text core's writer would
   * produce, line by line, and what the save's native dialog would ask about.
   * Nothing is written.
   */
  "policy/preview": [
    import("../tools/permissions/settingsFile").PolicyFileUpdate,
    import("../tools/permissions/policySave").PolicySavePreview,
  ];
  /**
   * Every permission rule in effect with its area, source and state, and the
   * levels. Read-only. `levels` are the session's, when the caller has them.
   */
  "policy/rules": [
    { levels?: import("../tools/permissions/policy").PolicyLevels } | undefined,
    import("../tools/permissions/effectiveRules").EffectiveRulesReport,
  ];
  /**
   * The audit figures for the Permissions page, read from the audit index
   * (never the trail): per-rule use, the most-asked list, unused hints.
   * Read-only; masked keys only.
   */
  "audit/overview": [
    (
      | import("../tools/permissions/audit/overviewHandler").AuditOverviewRequest
      | undefined
    ),
    import("../tools/permissions/audit/auditOverview").AuditOverview,
  ];
  /**
   * The fetch log (plans/research/web-fetch-deep-dive.md, section 7.8): one
   * record per web request this core made, newest first, with the final URL,
   * status, bytes, SHA-256 and the rule applied. No bodies. With a session,
   * only the requests made by that session's tool calls.
   */
  "web/fetchLog": [
    { session?: string } | undefined,
    import("../util/fetchRecord").FetchRecord[],
  ];
  /**
   * The session's turn is over (sent when the person's next message starts
   * one): its `no-store`, credentialed and non-public pages leave the web
   * content store (core/util/web/contentStore.ts).
   */
  "web/endTurn": [{ sessionId: string }, void];
  /**
   * The session is no longer open here (a new session or another one was
   * opened, or a subagent's run finished): its pages leave the store.
   */
  "web/closeSession": [{ sessionId: string }, void];
  /** Run one call through the real evaluator and explain it. Nothing runs. */
  "policy/test": [
    Omit<
      import("../tools/permissions/testToolCall").TestToolCallInput,
      "sources" | "cwd" | "shell"
    >,
    import("../tools/permissions/testToolCall").ToolCallTestResult,
  ];
  "tools/evaluatePolicy": [
    {
      toolName: string;
      basePolicy: ToolPolicy;
      parsedArgs: Record<string, unknown>;
      processedArgs?: Record<string, unknown>;
      /** Approval mode and switches; absent means Manual. */
      approval?: ApprovalSettings;
      /** The call and session, so the decision can be written to the audit trail */
      callId?: string;
      sessionId?: string;
      /** Which agent made the call (main, a subagent or a Loop worker), for the audit */
      agent?: import("../tools/permissions/audit/record").AuditAgent;
      /**
       * The tool is withheld while the prompt cache is warm (C88): the call is
       * refused with this reason, and the audit trail records it, without
       * asking the rules.
       */
      withheld?: string;
      /**
       * The conversation as the reviewer sees it. Offered only for a call that
       * may be shadow-reviewed (off unless the person's config turns it on).
       */
      history?: import("../tools/permissions/auto/prompt").ReviewHistory;
      /**
       * The turn is a Plan turn: a call that would run waits for the person
       * unless it only reads (source "plan-mode").
       */
      planMode?: boolean;
    },
    {
      policy: ToolPolicy;
      displayValue?: string;
      /** Set only when the user has toolPermissions rules. */
      source?: ToolDecisionSource;
      /** A sentence saying why, for the prompt or the refusal. */
      reason?: string;
      /** A refused call sent again: said to the model after the refusal. */
      repeatNote?: string;
      /** A command the parser vouched as only reading */
      readOnly?: string;
      /** The rule that decided, as written in config.yaml. */
      rule?: string;
      /** The protection that decided, when source is protected-path. */
      protection?: string;
      /** Set only in a tainted session or after a secret read: the call is a sink */
      taintSink?: import("../tools/permissions/taint/taintSinks").Sink;
      /**
       * The level ran the call past an ask or a refusal: what a lower level
       * would have decided. A heads-up window set for that level shows it.
       */
      idgafOverride?: import("../tools/permissions/evaluate").IdgafOverride;
    },
  ];
  /**
   * Auto approval (experimental): decide one call. Core re-runs the rules
   * first; only a call they leave open reaches the reviewer model.
   */
  "tools/autoReview": [AutoReviewRequest, AutoReviewReply];
  /** The person's answer to a call that asked, for the audit trail */
  "audit/answer": [{ callId: string; approved: boolean }, void];
  /**
   * How a call the decision timer held ended (tools/permissions/decisionTimer.ts):
   * the person's choice, or a window that ran out. Written as one more decision
   * row, by the person or by the system, so a default is never their choice.
   */
  "audit/timer": [
    {
      callId: string;
      resolved: {
        outcome: "default-applied" | "overridden" | "confirmed";
        final: "allow" | "refuse";
      };
      held: { proposed: "allow" | "refuse"; seconds: number };
    },
    void,
  ];
  /** The chat has put an MCP server's form on screen (core/context/mcp/mcpElicitationIde.ts) */
  "mcp/elicit/ack": [{ requestId: string }, void];
  /** The person's answer to that form; dismissing it is `cancel` */
  "mcp/elicit/answer": [
    { requestId: string; response: ElicitationResponse },
    void,
  ];
  /** A question answered for the person, where Questions is Delegate (core/util/autoAnswer.ts) */
  "audit/autoAnswer": [
    {
      callId: string;
      question: string;
      answer: string;
      source: string;
      basis?: "recommended" | "first" | "none";
    },
    void,
  ];
  /**
   * The webview's record of a slow tool check (stream end to tool start):
   * per-step milliseconds, the tool names, no argument values. Written to
   * core's log.
   */
  "tools/checkTiming": [
    {
      totalMs: number;
      steps: { step: string; ms: number }[];
      tools: string[];
      outcome: string;
    },
    void,
  ];
  "tools/preprocessArgs": [
    {
      toolName: string;
      args: Record<string, unknown>;
      /** As for tools/call: resolve paths against these folders */
      workspaceDirs?: string[];
      /** As for tools/call: the outside-paths check is off */
      allowOutsideWorkspace?: boolean;
    },
    {
      preprocessedArgs?: Record<string, unknown>;
      errorReason?: ContinueErrorReason;
      errorMessage?: string;
      /**
       * The arguments with strings read as the value the tool's schema
       * declares, and what was read; both absent when nothing was changed.
       */
      args?: Record<string, unknown>;
      argRepairs?: ToolArgRepair[];
    },
  ];
  "clipboardCache/add": [{ content: string }, void];
  isItemTooBig: [{ item: ContextItemWithId }, boolean];
  "process/markAsBackgrounded": [{ toolCallId: string }, void];
  "process/isBackgrounded": [{ toolCallId: string }, boolean];
  "process/killTerminalProcess": [{ toolCallId: string }, void];
  /**
   * Ends a running `tools/call` by the call's id: the tool's abort signal
   * fires. A tool that does not take the signal runs to its end.
   */
  "tools/cancel": [{ toolCallId: string }, void];
  "mdm/setLicenseKey": [{ licenseKey: string }, boolean];
  /**
   * The dated local copy of OpenRouter's public model list. `status` and
   * `cached` read the file only; `pull` is a request to openrouter.ai made
   * when the person asks (Pull now, Refresh now), refused when model
   * information updates are `off`. With `automatic` (the default) core also
   * refreshes the copy in the background when it is older than
   * `refreshHours`; `lastAttempt` is that refresher's last request.
   */
  "modelCatalog/status": [
    undefined,
    {
      policy: "automatic" | "ask" | "never" | "off";
      refreshHours: number;
      lastAttempt?: { at: string; error?: string };
      openrouter?: { fetchedAt: string; count: number };
      /** The community catalogue copy (models.dev), when there is one */
      community?: { fetchedAt: string; count: number };
    },
  ];
  "modelCatalog/cached": [
    undefined,
    { fetchedAt: string; models: CatalogModel[] } | null,
  ];
  /**
   * The trimmed community catalogue copy (models.dev prices), the last price
   * source; a file read, null when there is none or updates are `off`.
   */
  "modelCatalog/communityCached": [
    undefined,
    { fetchedAt: string; prices: CommunityPrice[] } | null,
  ];
  "modelCatalog/pull": [
    undefined,
    (
      | { ok: true; fetchedAt: string; models: CatalogModel[] }
      | { ok: false; error: string }
    ),
  ];
  "modelCatalog/setPolicy": [
    {
      policy?: "automatic" | "ask" | "never" | "off";
      refreshHours?: number;
    },
    { saved: boolean },
  ];
  "models/fetch": [
    { provider: string; apiKey?: string; apiBase?: string },
    {
      name: string;
      modelId?: string;
      description?: string;
      icon?: string;
      popular?: boolean;
      contextLength?: number;
      maxTokens?: number;
      supportsTools?: boolean;
      supportsImages?: boolean;
      reasoningEfforts?: string[];
      server?: string;
      createdAt?: string;
      deprecated?: boolean;
    }[],
  ];
  /** OpenAI-compatible servers answering on this machine's common ports. */
  "models/detectLocal": [undefined, DetectedLocalServer[]];
  /** The model catalog (models.yaml): each model and each variant. */
  "models/catalog": [
    undefined,
    import("../config/yaml/saveModelRoles").CatalogListEntry[],
  ];
  /** Set the roles of catalog references and config models in the selected config. */
  "config/setModelRoles": [
    { updates: import("../config/yaml/saveModelRoles").ModelRolesUpdate[] },
    { saved: boolean },
  ];
  /** Requests the server of this chat model serves at once, when it says. */
  "models/serverConcurrency": [{ title: string }, number | undefined];
  /**
   * Loop mode's parallel waves (core/util/worktree.ts): a worktree for one
   * item from the checkout at `repo` (a local path), its patch, the patch
   * applied to the checkout or refused, the worktree removed, and the files
   * uncommitted in the checkout (for `touchedSince`).
   */
  "loop/worktreeCreate": [
    { repo: string; slug: string; itemId: string },
    WorktreeInfo,
  ];
  "loop/worktreePatch": [{ path: string; baseline: string }, string];
  "loop/worktreeApply": [
    { repo: string; patch: string; touchedSince?: string[] },
    ApplyPatchResult,
  ];
  "loop/worktreeRemove": [{ repo: string; path: string; branch: string }, void];
  "loop/dirtyFiles": [{ repo: string }, string[]];
  /**
   * Runs a Loop item's check (TaskItem.check) through the command executor,
   * in the workspace's first folder, and writes its outcome to the audit
   * trail under `callId` (the id the decision was asked with).
   */
  "loop/runCheck": [
    { command: string; callId: string },
    import("../util/loopCheckRun").LoopCheckRun,
  ];
  /**
   * The summary "conversation/compact" would save at `index`, without saving
   * it: planned compaction prepares it while the person is idle. Aborted by
   * an "abort" message whose message id is `requestId`. Never throws: a
   * background request that fails or is aborted must not show an error, so
   * the failure comes back as `error`.
   */
  "conversation/summarize": [
    {
      index: number;
      sessionId: string;
      prefix?: {
        messages: ChatMessage[];
        options: LLMFullCompletionOptions;
      };
      requestId?: string;
    },
    { summary: string } | { error: string; aborted: boolean },
  ];
  /**
   * The compaction pre-warm (C106): `messages` and `options` are the request
   * the chat will send once the prepared summary is saved, built by
   * buildChatRequest on that session. Core compiles them as "llm/compileChat"
   * does and sends them to the selected chat model with `max_tokens: 1` (and
   * Strata's `strata_prefix` pin at the end of the summary). Aborted by an
   * "abort" message whose message id is `requestId`. Never throws.
   */
  "llm/prewarm": [
    {
      messages: ChatMessage[];
      options: LLMFullCompletionOptions;
      promptTokens: number;
      liveTokens?: number;
      requestId: string;
      sessionId?: string;
    },
    PrewarmResult,
  ];
  /**
   * The selected chat model's Strata `/metrics`, for the Compact now
   * estimate's speeds (one read-only GET). Undefined for any other server.
   */
  "llm/strataMetrics": [undefined, unknown];
};
