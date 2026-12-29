// Modified in the "Continue非公式日本語版" fork (© Schwarzemona) - see FORK_CHANGES.md
import fs from "fs";

import type {
  AssistantUnrolled,
  ConfigResult,
  ConfigValidationError,
  PackageIdentifier,
} from "@continuedev/config-yaml";

import type {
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
import MCPContextProvider from "../../context/providers/MCPContextProvider";
import { initSlashCommand } from "../../promptFiles/initPrompt";
import { getConfigDependentToolDefinitions } from "../../tools";
import { encodeMCPToolUri } from "../../tools/callTool";
import { getMCPToolName } from "../../tools/mcpToolName";
import { getErrorMessage } from "../../util/errors";
import { GlobalContext } from "../../util/GlobalContext";
import { getConfigJsonPath, getConfigYamlPath } from "../../util/paths";
import { localPathOrUriToPath } from "../../util/pathToUri";
import { TTS } from "../../util/tts";
import { getWorkspaceContinueRuleDotFiles } from "../getWorkspaceContinueRuleDotFiles";
import { loadContinueConfigFromJson } from "../load";
import { CodebaseRulesCache } from "../markdown/loadCodebaseRules";
import { loadMarkdownRules } from "../markdown/loadMarkdownRules";
import { migrateJsonSharedConfig } from "../migrateSharedConfig";
import { rectifySelectedModelsFromGlobalContext } from "../selectedModels";
import { loadContinueConfigFromYaml } from "../yaml/loadYaml";

/**
 * 同一ファイルが複数の登録経路から二度並ばないよう保証する。
 * 配列の先頭側（優先度が高い側）を残すため、requestRule 等の name 検索と同じ順序になる。
 */
export function uniqueRulesBySourceFile(
  rules: RuleWithSource[],
): RuleWithSource[] {
  const seenSourceFiles = new Set<string>();
  return rules.filter((rule) => {
    if (!rule.sourceFile) {
      return true;
    }
    if (seenSourceFiles.has(rule.sourceFile)) {
      return false;
    }
    seenSourceFiles.add(rule.sourceFile);
    return true;
  });
}

export async function loadRules(ide: IDE) {
  const rules: RuleWithSource[] = [];
  const errors = [];

  // Add rules from .continuerules files
  const { rules: yamlRules, errors: continueRulesErrors } =
    await getWorkspaceContinueRuleDotFiles(ide);
  rules.unshift(...yamlRules);
  errors.push(...continueRulesErrors);

  // Add rules from markdown files in .continue/rules
  const { rules: markdownRules, errors: markdownRulesErrors } =
    await loadMarkdownRules(ide);
  rules.unshift(...markdownRules);
  errors.push(...markdownRulesErrors);

  // Add colocated rules from CodebaseRulesCache
  const codebaseRulesCache = CodebaseRulesCache.getInstance();
  // 起動直後は refresh 途中の空配列を読みうる。進行中なら待ってから読むことで、
  // tools 説明欄の並びが 1 回だけ変わってプロンプトキャッシュが失効するのを防ぐ。
  await codebaseRulesCache.waitForPendingRefresh();
  rules.unshift(...codebaseRulesCache.rules);
  errors.push(...codebaseRulesCache.errors);

  return { rules: uniqueRulesBySourceFile(rules), errors };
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
  let configLoadInterrupted: boolean;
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
          message: `Error converting invokable rule ${rule.name} to slash command: ${getErrorMessage(e)}`,
          fatal: false,
        });
      }
    }
  }

  newConfig.slashCommands.push(initSlashCommand);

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

  // Add things from MCP servers
  const mcpManager = MCPManagerSingleton.getInstance();
  const mcpServerStatuses = mcpManager.getStatuses();

  const serializableStatuses = mcpServerStatuses.map((server) => {
    const { client: _client, ...rest } = server;
    return rest;
  });
  newConfig.mcpServerStatuses = serializableStatuses;

  for (const server of mcpServerStatuses) {
    server.errors.forEach((error) => {
      // MCP errors will also show as config loading errors
      errors.push({
        fatal: false,
        message: error,
      });
    });
    if (server.status === "connected") {
      const serverTools: Tool[] = server.tools.map((tool) => ({
        displayTitle: server.name + " " + tool.name,
        function: {
          description: tool.description,
          name: getMCPToolName(server, tool),
          parameters: tool.inputSchema,
        },
        faviconUrl: server.faviconUrl,
        readonly: false,
        type: "function" as const,
        uri: encodeMCPToolUri(server.id, tool.name),
        group: server.name,
        originalFunctionName: tool.name,
        mcpMeta: tool._meta,
      }));
      newConfig.tools.push(...serverTools);

      // Fetch MCP prompt content during config load
      const serverSlashCommands: SlashCommandDescWithSource[] =
        await Promise.all(
          server.prompts.map(async (prompt) => {
            let promptContent: string | undefined;

            try {
              // Fetch the actual prompt content from the MCP server
              const mcpPromptResponse = await mcpManager.getPrompt(
                server.name,
                prompt.name,
                {}, // Empty args for now - TODO: handle prompt arguments
              );
              promptContent = stringifyMcpPrompt(mcpPromptResponse);
            } catch (error) {
              console.warn(
                `Failed to fetch MCP prompt content for ${prompt.name} from server ${server.name}:`,
                error,
              );
              // Keep promptContent as undefined so the UI can show a fallback
            }

            return {
              name: prompt.name,
              description: prompt.description ?? "MCP Prompt",
              source: "mcp-prompt",
              isLegacy: false,
              prompt: promptContent, // Store the actual prompt content
              mcpServerName: server.name, // Used in client to retrieve prompt
              mcpArgs: prompt.arguments,
            };
          }),
        );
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
      subagentModelNames: (newConfig.modelsByRole?.subagent ?? []).map(
        (model) => model.title ?? model.model,
      ),
    })),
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
      errors.push({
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
      errors.push({
        fatal: false,
        message: `Duplicate (${count}) rules named "${ruleName}" detected. This may cause unexpected behavior`,
      });
    }
  });

  await TTS.setup();

  return {
    config: newConfig,
    errors,
    configLoadInterrupted: false,
    configName,
  };
}
