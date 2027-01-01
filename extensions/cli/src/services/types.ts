import {
  AgentFile,
  AssistantUnrolled,
  ModelConfig,
  parseAgentFileRules,
  parseAgentFileTools,
} from "@continuedev/config-yaml";
import type { AssistantUnrolled as AssistantConfig } from "@continuedev/config-yaml";
import { BaseLlmApi } from "@continuedev/openai-adapters";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import type { McpHealthRecorder } from "core/context/mcp/mcpHealth.js";

import type { AuthConfig } from "../auth/workos.js";
import { BaseCommandOptions } from "../commands/BaseCommandOptions.js";
import { PermissionMode } from "../permissions/types.js";

import { type MCPService } from "./MCPService.js";
import type { ModelInUse } from "./modelInUse.js";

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
  authConfig: AuthConfig | null;
  isAuthenticated: boolean;
  organizationId?: string;
}

export interface ConfigServiceState {
  config: AssistantUnrolled | null;
  configPath?: string;
}

export interface ModelServiceState {
  llmApi: BaseLlmApi | null;
  model: ModelConfig | null;
  assistant: AssistantUnrolled | null;
  authConfig: AuthConfig | null;
  /** The model and effort the next request goes to, and why (ROADMAP M7). */
  inUse?: ModelInUse;
}

export type MCPServerStatus =
  | "idle"
  | "connecting"
  | "connected"
  | "error"
  /** Connecting again after it was connected (a restart, a config reload) */
  | "reconnecting";
export type MCPTool = Awaited<
  ReturnType<Client["listTools"]>
>["tools"][number] & {
  /** Set when the service flattens a server's tools, for permission checks. */
  serverName?: string;
};
export type MCPPrompt = Awaited<
  ReturnType<Client["listPrompts"]>
>["prompts"][number];
export type MCPServerConfig = NonNullable<
  NonNullable<AssistantConfig["mcpServers"]>[number]
>;

/** What one server did since `cn` started: counts and times, never arguments or results */
export type MCPServerHealth = ReturnType<McpHealthRecorder["snapshot"]>;

export interface MCPConnectionInfo {
  config: MCPServerConfig;
  status: MCPServerStatus;
  tools: MCPTool[];
  prompts: MCPPrompt[];
  error?: string;
  warnings: string[];
  /** Tools the person has not approved (TR4); the model is not offered them */
  pendingTools?: Map<string, unknown>;
  /**
   * Counts and times since `cn` started (core/context/mcp/mcpHealth.ts);
   * `toolsHeldUntil` is set while a server that is not connected still has
   * its last tool list offered (mcpReconnectHold.ts).
   */
  health?: MCPServerHealth;
}

export interface MCPServiceState {
  mcpService: MCPService | null;
  connections: Array<MCPConnectionInfo>;
  tools: MCPTool[];
  prompts: MCPPrompt[];
}

export enum UpdateStatus {
  IDLE = "idle",
  CHECKING = "checking",
  UPDATING = "updating",
  UPDATED = "updated",
  ERROR = "error",
}

export interface UpdateServiceState {
  autoUpdate: boolean;
  isAutoUpdate: boolean;
  status: UpdateStatus;
  message: string;
  error?: Error | null;
  isUpdateAvailable: boolean;
  latestVersion: string | null;
  currentVersion: string;
}

export interface AgentFileServiceState {
  agentFile: AgentFile | null;
  slug: string | null;
  agentFileModel: ModelConfig | null;
  parsedTools: ReturnType<typeof parseAgentFileTools> | null;
  parsedRules: ReturnType<typeof parseAgentFileRules> | null;
}

export type {
  BackgroundJob,
  BackgroundJobStatus,
} from "./BackgroundJobService.js";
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
  TOOL_PERMISSIONS: "toolPermissions",
  FILE_INDEX: "fileIndex",
  RESOURCE_MONITORING: "resourceMonitoring",
  SYSTEM_MESSAGE: "systemMessage",
  CHAT_HISTORY: "chatHistory",
  UPDATE: "update",
  AGENT_FILE: "agentFile",
  GIT_AI_INTEGRATION: "gitAiIntegration",
  BACKGROUND_JOBS: "backgroundJobs",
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
    /** See InitializeToolServiceOverrides.interactiveDefaults */
    interactiveDefaults?: boolean;
  };
}

/**
 * Service initialization result
 */
export interface ServiceInitResult {
  wasOnboarded?: boolean;
}
