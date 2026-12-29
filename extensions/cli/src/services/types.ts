// Modified in the "Continue非公式日本語版" fork (© Schwarzemona) - see FORK_CHANGES.md
import {
  AgentFile,
  AssistantUnrolled,
  ModelConfig,
  parseAgentFileRules,
  parseAgentFileTools,
} from "@continuedev/config-yaml";
import { BaseLlmApi } from "@continuedev/openai-adapters";
import { AssistantConfig } from "@continuedev/sdk";
import { DefaultApiInterface } from "@continuedev/sdk/dist/api/dist/index.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import type { ReasoningEffort } from "core/index.js";

import type { AuthConfig } from "../auth/workos.js";
import { BaseCommandOptions } from "../commands/BaseCommandOptions.js";
import { PermissionMode } from "../permissions/types.js";

import { type MCPService } from "./MCPService.js";

/**
 * Service lifecycle states
 */
export type ServiceState = "idle" | "loading" | "ready" | "error";

/**
 * Generic service result with state tracking
 */
export interface ServiceResult<T> {
  value: T | null;
  state: ServiceState;
  error: Error | null;
  lastUpdated?: Date;
}

/**
 * Service event types for the EventEmitter
 */
export interface ServiceEvents {
  [key: `${string}:loading`]: [];
  [key: `${string}:ready`]: [any];
  [key: `${string}:error`]: [Error];
  [key: `${string}:changed`]: [any];
}

/**
 * Core service types
 */
export interface AuthServiceState {
  authConfig: AuthConfig;
  isAuthenticated: boolean;
  organizationId?: string;
}

export interface ConfigServiceState {
  config: AssistantUnrolled | null;
  configPath?: string;
}

/** CLI で選択可能な推論強度。"none" は thinking の明示オフ(GUI(core)の推論OFFと同じ)を表す */
export type CliReasoningEffort = ReasoningEffort | "none";

export interface ModelServiceState {
  llmApi: BaseLlmApi | null;
  model: ModelConfig | null;
  assistant: AssistantUnrolled | null;
  authConfig: AuthConfig;
  /** セッション中の推論強度上書き(null なら設定ファイルの既定に従う) */
  reasoningEffort: CliReasoningEffort;
}

export type MCPServerStatus = "idle" | "connecting" | "connected" | "error";
export type MCPTool = Awaited<ReturnType<Client["listTools"]>>["tools"][number];
export type MCPPrompt = Awaited<
  ReturnType<Client["listPrompts"]>
>["prompts"][number];
export type MCPServerConfig = NonNullable<
  NonNullable<AssistantConfig["mcpServers"]>[number]
>;

export interface MCPConnectionInfo {
  config: MCPServerConfig;
  status: MCPServerStatus;
  tools: MCPTool[];
  prompts: MCPPrompt[];
  error?: string;
  warnings: string[];
}

export interface MCPServiceState {
  mcpService: MCPService | null;
  connections: Array<MCPConnectionInfo>;
  tools: MCPTool[];
  prompts: MCPPrompt[];
}

export interface ApiClientServiceState {
  apiClient: DefaultApiInterface | null;
}

export interface StorageSyncServiceState {
  isEnabled: boolean;
  storageId?: string;
  lastUploadAt?: number;
  lastError?: string | null;
}

export interface AgentFileServiceState {
  agentFile: AgentFile | null;
  slug: string | null;
  agentFileModel: ModelConfig | null;
  parsedTools: ReturnType<typeof parseAgentFileTools> | null;
  parsedRules: ReturnType<typeof parseAgentFileRules> | null;
}

export interface ArtifactUploadServiceState {
  uploadsInProgress: number;
  lastError: string | null;
}

export type { ChatHistoryState } from "./ChatHistoryService.js";
export type { FileIndexServiceState } from "./FileIndexService.js";
export type { GitAiIntegrationServiceState } from "./GitAiIntegrationService.js";

/**
 * Service names as constants to prevent typos
 */
export const SERVICE_NAMES = {
  AUTH: "auth",
  CONFIG: "config",
  MODEL: "model",
  MCP: "mcp",
  API_CLIENT: "apiClient",
  TOOL_PERMISSIONS: "toolPermissions",
  FILE_INDEX: "fileIndex",
  RESOURCE_MONITORING: "resourceMonitoring",
  SYSTEM_MESSAGE: "systemMessage",
  CHAT_HISTORY: "chatHistory",
  STORAGE_SYNC: "storageSync",
  AGENT_FILE: "agentFile",
  ARTIFACT_UPLOAD: "artifactUpload",
  GIT_AI_INTEGRATION: "gitAiIntegration",
  QUIZ: "quiz",
  HOOKS: "hooks",
} as const;

/**
 * Service initialization options
 */
export interface ServiceInitOptions {
  options?: BaseCommandOptions; // Command-line options
  headless?: boolean;
  skipOnboarding?: boolean; // Skip onboarding check even in TUI mode
  toolPermissionOverrides?: {
    allow?: string[];
    ask?: string[];
    exclude?: string[];
    mode?: PermissionMode;
  };
}

/**
 * Service initialization result
 */
export interface ServiceInitResult {
  wasOnboarded?: boolean;
}
