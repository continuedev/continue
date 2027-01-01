import fs from "fs";
import path from "path";

import {
  AssistantUnrolled,
  ConfigResult,
  ConfigValidationError,
  PackageIdentifier,
} from "@continuedev/config-yaml";

import {
  ContinueConfig,
  IDE,
  ILLMLogger,
  RuleWithSource,
  SerializedContinueConfig,
  SlashCommandDescWithSource,
  Tool,
} from "../../";
import { stringifyMcpPrompt } from "../../commands/slash/mcpSlashCommand";
import { convertRuleBlockToSlashCommand } from "../../commands/slash/ruleBlockSlashCommand";
import { MCPManagerSingleton } from "../../context/mcp/MCPManagerSingleton";
import { loadMcpPromptContents } from "../../context/mcp/promptContents";
import {
  inlineMcpServerNames,
  mcpToolIsReadOnly,
  type McpTrustContext,
} from "../../context/mcp/mcpTrust";
import MCPContextProvider from "../../context/providers/MCPContextProvider";
import { btwSlashCommand } from "../../promptFiles/btwPrompt";
import { initSlashCommand } from "../../promptFiles/initPrompt";
import { getConfigDependentToolDefinitions } from "../../tools";
import { encodeMCPToolUri } from "../../tools/callTool";
import { toolParts } from "../../context/mcp/mcpToolPins";
import { limitMcpTool } from "../../tools/mcpDescriptionLimits";
import { assignMcpToolNames, getMCPToolName } from "../../tools/mcpToolName";
import { readPolicyFile } from "../../tools/permissions/settingsFile";
import { GlobalContext } from "../../util/GlobalContext";
import {
  getConfigJsonPath,
  getConfigYamlPath,
  getContinueGlobalPath,
} from "../../util/paths";
import { localPathOrUriToPath } from "../../util/pathToUri";
import { IdeInfoService } from "../../util/IdeInfoService";
import { configRetirementWarnings } from "../../util/retirementStartup";
import { TTS } from "../../util/tts";
import { getWorkspaceContinueRuleDotFiles } from "../getWorkspaceContinueRuleDotFiles";
import { loadContinueConfigFromJson } from "../load";
import { fileIsInsideDir } from "../projectTrust";
import { CodebaseRulesCache } from "../markdown/loadCodebaseRules";
import { loadMarkdownRules } from "../markdown/loadMarkdownRules";
import { migrateJsonSharedConfig } from "../migrateSharedConfig";
import { rectifySelectedModelsFromGlobalContext } from "../selectedModels";
import { loadContinueConfigFromYaml } from "../yaml/loadYaml";
import { withholdWebTools } from "../../tools/permissions/webPolicy";
import { getWebConfig } from "../../util/webConfig";
import { mcpServerConfigErrors, mcpServerNoticeError } from "./mcpConfigErrors";

async function loadRules(ide: IDE) {
  const rules: RuleWithSource[] = [];
  const errors = [];

  // Add rules from .continuerules files
  const { rules: yamlRules, errors: continueRulesErrors } =
    await getWorkspaceContinueRuleDotFiles(ide);
  rules.unshift(...yamlRules);
  errors.push(...continueRulesErrors);

  // Add rules from markdown files in .continuous/rules
  const { rules: markdownRules, errors: markdownRulesErrors } =
    await loadMarkdownRules(ide);
  rules.unshift(...markdownRules);
  errors.push(...markdownRulesErrors);

  // Add colocated rules from CodebaseRulesCache
  const codebaseRulesCache = CodebaseRulesCache.getInstance();
  rules.unshift(...codebaseRulesCache.rules);
  errors.push(...codebaseRulesCache.errors);

  return { rules, errors };
}

/**
 * The servers the person vouches for (see `mcpServerIsTrusted`): their own
 * permissions.yaml and config.yaml, never a folder or a hub assistant.
 */
function mcpTrustContext(
  workspaceDirs: string[],
  packageIdentifier: PackageIdentifier,
): McpTrustContext {
  const globalDir = getContinueGlobalPath();
  let trustedServers: string[] = [];
  try {
    trustedServers = Object.keys(
      readPolicyFile(path.join(globalDir, "permissions.yaml")).settings
        .mcpServers ?? {},
    );
  } catch {
    // no readable policy file: nothing is listed
  }
  let userConfigServers: Set<string> | undefined;
  try {
    if (
      packageIdentifier.uriType === "file" &&
      fileIsInsideDir(packageIdentifier.fileUri, globalDir)
    ) {
      userConfigServers = inlineMcpServerNames(
        packageIdentifier.content ??
          fs.readFileSync(
            localPathOrUriToPath(packageIdentifier.fileUri),
            "utf8",
          ),
      );
    }
  } catch {
    // an unreadable config vouches for nothing
  }
  return {
    workspaceDirs,
    trustedServers,
    userConfigServers,
    globalDir,
    isInside: (file, dir) => file.startsWith(dir) || fileIsInsideDir(file, dir),
  };
}

export default async function doLoadConfig(options: {
  ide: IDE;
  llmLogger: ILLMLogger;
  overrideConfigJson?: SerializedContinueConfig;
  overrideConfigYaml?: AssistantUnrolled;
  profileId: string;
  overrideConfigYamlByPath?: string;
  packageIdentifier: PackageIdentifier;
}): Promise<ConfigResult<ContinueConfig>> {
  const {
    ide,
    llmLogger,
    overrideConfigJson,
    overrideConfigYaml,
    profileId,
    overrideConfigYamlByPath,
    packageIdentifier,
  } = options;

  const ideInfo = await ide.getIdeInfo();
  const uniqueId = await ide.getUniqueId();
  const ideSettings = await ide.getIdeSettings();

  // Migrations for old config files
  // Removes
  const configJsonPath = getConfigJsonPath();
  if (fs.existsSync(configJsonPath)) {
    migrateJsonSharedConfig(configJsonPath, ide);
  }

  const configYamlPath = localPathOrUriToPath(
    overrideConfigYamlByPath || getConfigYamlPath(ideInfo.ideType),
  );

  let newConfig: ContinueConfig | undefined;
  let errors: ConfigValidationError[] | undefined;
  let configLoadInterrupted = false;
  let configName: string | undefined;

  const hasPreReadContent =
    packageIdentifier.uriType === "file" &&
    packageIdentifier.content !== undefined;

  if (
    overrideConfigYaml ||
    hasPreReadContent ||
    fs.existsSync(configYamlPath)
  ) {
    const result = await loadContinueConfigFromYaml({
      ide,
      ideSettings,
      ideInfo,
      uniqueId,
      llmLogger,
      overrideConfigYaml,
      packageIdentifier,
    });
    newConfig = result.config;
    errors = result.errors;
    configLoadInterrupted = result.configLoadInterrupted;
    configName = result.configName;
  } else {
    const result = await loadContinueConfigFromJson(
      ide,
      ideSettings,
      ideInfo,
      uniqueId,
      llmLogger,
      overrideConfigJson,
    );
    newConfig = result.config;
    errors = result.errors;
    configLoadInterrupted = result.configLoadInterrupted;
  }

  if (configLoadInterrupted || !newConfig) {
    return {
      errors,
      config: newConfig,
      configLoadInterrupted: true,
      configName,
    };
  }

  // TODO using config result but result with non-fatal errors is an antipattern?
  // Remove ability have undefined errors, just have an array
  errors = [...(errors ?? [])];

  // Load rules and always include the RulesContextProvider
  const { rules, errors: rulesErrors } = await loadRules(ide);
  errors.push(...rulesErrors);
  newConfig.rules.unshift(...rules);

  // Convert invokable rules to slash commands
  for (const rule of newConfig.rules) {
    if (rule.invokable) {
      try {
        const slashCommand = convertRuleBlockToSlashCommand(rule);
        (newConfig.slashCommands ??= []).push(slashCommand);
      } catch (e) {
        errors.push({
          message: `Error converting invokable rule ${rule.name} to slash command: ${e instanceof Error ? e.message : e}`,
          fatal: false,
        });
      }
    }
  }

  newConfig.slashCommands.push(initSlashCommand);
  newConfig.slashCommands.push(btwSlashCommand);

  // Show deprecation warnings for providers
  const globalContext = new GlobalContext();
  newConfig.contextProviders.forEach((provider) => {
    if (provider.deprecationMessage) {
      const providerTitle = provider.description.title;
      const shownWarnings =
        globalContext.get("shownDeprecatedProviderWarnings") ?? {};
      if (!shownWarnings[providerTitle]) {
        void ide.showToast("warning", provider.deprecationMessage);
        globalContext.update("shownDeprecatedProviderWarnings", {
          ...shownWarnings,
          [providerTitle]: true,
        });
      }
    }
  });

  // Rectify model selections for each role
  newConfig = rectifySelectedModelsFromGlobalContext(newConfig, profileId);

  // Config check: a configured model that is deprecated, retired or retiring
  // soon warns once per notice (not on every load), from the checked-in
  // table and the lifecycle the provider's own list last returned.
  for (const message of configRetirementWarnings(
    Object.values(newConfig.modelsByRole ?? {})
      .flat()
      .map((llm) => ({
        provider: llm?.providerName,
        model: llm?.model,
        title: llm?.title,
      })),
  )) {
    void ide.showToast("warning", message);
  }

  // Add things from MCP servers
  const mcpManager = MCPManagerSingleton.getInstance();
  const mcpServerStatuses = mcpManager.getStatuses();

  // The server list gets each server as it is now (reconnecting, stopped),
  // with its counts. The tools below are built from `mcpServerStatuses`,
  // which reads "connected" for a server inside its grace, so what the model
  // is offered does not depend on any of this.
  const shown = new Map(mcpManager.shownStates().map((s) => [s.id, s]));
  const serializableStatuses = mcpServerStatuses.map((server) => {
    const { client, held, ...rest } = server;
    const now = shown.get(rest.id);
    return now
      ? {
          ...rest,
          status: now.status,
          errors: now.errors,
          infos: now.infos,
          health: now.health,
          statusSince: now.statusSince,
        }
      : rest;
  });
  newConfig.mcpServerStatuses = serializableStatuses;

  const workspaceDirs = mcpServerStatuses.some((s) => s.status === "connected")
    ? await ide.getWorkspaceDirs()
    : [];
  const trustContext = mcpTrustContext(workspaceDirs, packageIdentifier);

  // One model-facing name per tool, never the same for two (see mcpToolName.ts)
  const connectedTools = mcpServerStatuses
    .filter((server) => server.status === "connected")
    .flatMap((server) =>
      server.tools.map((tool) => ({
        key: JSON.stringify([server.id, tool.name]),
        serverName: server.name,
        toolName: tool.name,
      })),
    );
  const mcpToolNames = new Map(
    assignMcpToolNames(connectedTools).map((name, i) => [
      connectedTools[i].key,
      name,
    ]),
  );

  // The text of the MCP prompts, for the slash commands: every server at
  // once, each bounded, and a held or slow server keeps its last text
  const promptText = await loadMcpPromptContents(
    mcpServerStatuses.filter((server) => server.status === "connected"),
    async (serverName, promptName) =>
      stringifyMcpPrompt(
        await mcpManager.getPrompt(serverName, promptName, {}),
      ),
    mcpManager.promptTextCache,
  );

  for (const server of mcpServerStatuses) {
    // MCP errors will also show as config loading errors, marked as about the
    // server so the alert leads to the MCP servers page
    errors.push(...mcpServerConfigErrors(server));
    if (server.status === "connected") {
      // A server reconnecting inside its grace reads as it was (offeredView)
      const connection = mcpManager.offeredMarks(server.id);
      const fromWorkspace = workspaceDirs.some((dir) =>
        server.sourceFile?.startsWith(dir),
      );
      const limitNotices: string[] = [];
      const serverTools: Tool[] = server.tools.map((tool) => {
        const readOnly = mcpToolIsReadOnly(tool, server, trustContext);
        // TR14: what the server says about the tool is cleaned and capped
        const limited = limitMcpTool(
          tool.name,
          tool.description,
          tool.inputSchema,
        );
        limitNotices.push(...limited.notices);
        return {
          displayTitle: server.name + " " + tool.name,
          function: {
            description: tool.description ? limited.description : undefined,
            name:
              mcpToolNames.get(JSON.stringify([server.id, tool.name])) ??
              getMCPToolName(server, tool),
            parameters: limited.parameters,
          },
          faviconUrl: server.faviconUrl,
          // A server's word that the tool only fetches context: it runs without
          // asking, in Plan mode too. Not from a server a repository brought.
          readonly: readOnly,
          ...(readOnly && {
            defaultToolPolicy: "allowedWithoutPermission" as const,
          }),
          type: "function" as const,
          uri: encodeMCPToolUri(server.id, tool.name),
          group: server.name,
          originalFunctionName: tool.name,
          mcpMeta: tool._meta,
          mcpDefinition: toolParts(tool),
          ...(fromWorkspace
            ? { mcpFromWorkspace: true }
            : trustContext.trustedServers?.includes(server.name)
              ? { mcpServerTrusted: true }
              : {}),
          ...(connection?.changedTools.get(tool.name) && {
            mcpDefinitionChange: connection.changedTools.get(tool.name),
          }),
          // Not offered until the person approves it (TR4, roleTools.ts)
          ...(connection?.pendingTools.get(tool.name) && {
            mcpPendingApproval: connection.pendingTools.get(tool.name),
          }),
        };
      });
      if (limitNotices.length > 0) {
        errors.push(mcpServerNoticeError(server.name, limitNotices));
      }
      newConfig.tools.push(...serverTools);

      // The prompt text was read for every server at once, bounded
      // (promptContents.ts), before this loop
      const serverSlashCommands: SlashCommandDescWithSource[] =
        server.prompts.map((prompt) => ({
          name: prompt.name,
          description: prompt.description ?? "MCP Prompt",
          source: "mcp-prompt",
          isLegacy: false,
          prompt: promptText(server.name, prompt.name), // Store the actual prompt content
          mcpServerName: server.name, // Used in client to retrieve prompt
          mcpArgs: prompt.arguments,
        }));
      newConfig.slashCommands.push(...serverSlashCommands);

      const submenuItems = server.resources
        .map((resource) => ({
          title: resource.name,
          description: resource.description ?? resource.name,
          id: resource.uri,
          icon: server.faviconUrl,
        }))
        .concat(
          server.resourceTemplates.map((template) => ({
            title: template.name,
            description: template.description ?? template.name,
            id: template.uriTemplate,
            icon: server.faviconUrl,
          })),
        );
      if (submenuItems.length > 0) {
        const serverContextProvider = new MCPContextProvider({
          submenuItems,
          mcpId: server.id,
          serverName: server.name,
        });
        newConfig.contextProviders.push(serverContextProvider);
      }
    }
  }

  newConfig.tools.push(
    ...(await getConfigDependentToolDefinitions({
      rules: newConfig.rules,
      enableExperimentalTools:
        newConfig.experimental?.enableExperimentalTools ?? false,
      isRemote: await ide.isWorkspaceRemote(),
      modelName: newConfig.selectedModelByRole.chat?.model,
      ide,
      toolSearch: newConfig.experimental?.toolSearch,
    })),
  );
  // web.enabled: false from any config turns every agent web tool off (WB45)
  newConfig.tools = withholdWebTools(
    newConfig.tools,
    getWebConfig().enabled === false,
  );

  // Detect duplicate tool names
  const counts: Record<string, number> = {};
  newConfig.tools.forEach((tool) => {
    if (counts[tool.function.name]) {
      counts[tool.function.name] = counts[tool.function.name] + 1;
    } else {
      counts[tool.function.name] = 1;
    }
  });

  Object.entries(counts).forEach(([toolName, count]) => {
    if (count > 1) {
      errors!.push({
        fatal: false,
        message: `Duplicate (${count}) tools named "${toolName}" detected. Permissions will conflict and usage may be unpredictable`,
      });
    }
  });

  const ruleCounts: Record<string, number> = {};
  newConfig.rules.forEach((rule) => {
    if (rule.name) {
      if (ruleCounts[rule.name]) {
        ruleCounts[rule.name] = ruleCounts[rule.name] + 1;
      } else {
        ruleCounts[rule.name] = 1;
      }
    }
  });

  Object.entries(ruleCounts).forEach(([ruleName, count]) => {
    if (count > 1) {
      errors!.push({
        fatal: false,
        message: `Duplicate (${count}) rules named "${ruleName}" detected. This may cause unexpected behavior`,
      });
    }
  });

  // VS Code has an IDE telemetry setting
  // Since it's a security concern we use OR behavior on false
  if (
    newConfig.allowAnonymousTelemetry !== false &&
    ideInfo.ideType === "vscode"
  ) {
    if ((await ide.isTelemetryEnabled()) === false) {
      newConfig.allowAnonymousTelemetry = false;
    }
  }

  // Setup IdeInfoService
  IdeInfoService.setup(uniqueId, ideInfo);

  // TODO: pass config to pre-load non-system TTS models
  await TTS.setup();

  return {
    config: newConfig,
    errors,
    configLoadInterrupted: false,
    configName,
  };
}
