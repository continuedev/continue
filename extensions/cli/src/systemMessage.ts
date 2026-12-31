// Modified in the "Continue非公式日本語版" fork (© Schwarzemona) - see FORK_CHANGES.md
import * as fs from "fs";
import * as path from "path";

import { parseMarkdownRule, RuleObject } from "@continuedev/config-yaml";
import type { ChatHistoryItem, RuleWithSource } from "core/index.js";
import { shouldApplyRule } from "core/llm/rules/getSystemMessageWithRules.js";
import { extractPathsFromCodeBlocks } from "core/llm/util/extractPathsFromCodeBlocks.js";

import { env } from "./env.js";
import { processRule } from "./hubLoader.js";
import { PermissionMode } from "./permissions/types.js";
import { serviceContainer } from "./services/ServiceContainer.js";
import { ConfigServiceState, SERVICE_NAMES } from "./services/types.js";

const baseSystemMessage = `assistantはContinue CLIである。`;

function isAlwaysApplyRule(rule: RuleObject): boolean {
  return (
    rule.alwaysApply === true ||
    (rule.alwaysApply === undefined &&
      !rule.globs &&
      !rule.regex &&
      !rule.invokable)
  );
}

async function getConfigYamlRules(): Promise<string[]> {
  const configState = await serviceContainer.get<ConfigServiceState>(
    SERVICE_NAMES.CONFIG,
  );
  if (configState.config?.rules) {
    // Extract only rules that should always be applied to the system message.
    const rules = configState.config.rules;
    return rules
      .filter(
        (rule) => typeof rule === "string" || (rule && isAlwaysApplyRule(rule)),
      )
      .map((rule) => {
        return typeof rule === "string" ? rule : rule?.rule;
      })
      .filter((rule): rule is string => !!rule);
  }

  return [];
}

async function getAllConfigRuleObjects(): Promise<RuleObject[]> {
  const configState = await serviceContainer.get<ConfigServiceState>(
    SERVICE_NAMES.CONFIG,
  );
  if (!configState.config?.rules) {
    return [];
  }
  return configState.config.rules.filter(
    (rule): rule is RuleObject =>
      typeof rule === "object" &&
      rule !== null &&
      typeof rule.rule === "string",
  );
}

function getMessageText(content: unknown): string {
  if (typeof content === "string") {
    return content;
  }
  if (Array.isArray(content)) {
    return content
      .filter(
        (part): part is { type: "text"; text: string } =>
          typeof part === "object" &&
          part !== null &&
          (part as { type?: unknown }).type === "text" &&
          typeof (part as { text?: unknown }).text === "string",
      )
      .map((part) => part.text)
      .join("\n");
  }
  return "";
}

/**
 * 最新のユーザー発言に現れたファイルパス（コードブロック）と
 * 履歴の contextItems から、core の `shouldApplyRule` で判定して
 * 自動適用すべき globs / regex 付きルールの本文を返す。
 *
 * core と同じく `alwaysApply: false` かつ globs・regex の無いルールは
 * 自動適用されず（`RequestRule` ツール専用）、`invokable` ルールは
 * スラッシュコマンド側の責務のため対象外とする。
 */
async function getApplicableRuleTexts(
  chatHistory: readonly ChatHistoryItem[],
  alreadyIncluded: Set<string>,
): Promise<string[]> {
  const lastUserItem = [...chatHistory]
    .reverse()
    .find((item) => item.message.role === "user");
  if (!lastUserItem) {
    return [];
  }

  const filePaths = extractPathsFromCodeBlocks(
    getMessageText(lastUserItem.message.content),
  );
  const fileContents: Record<string, string> = {};
  for (const item of chatHistory) {
    for (const contextItem of item.contextItems ?? []) {
      if (contextItem.uri?.type === "file" && contextItem.uri.value) {
        if (!filePaths.includes(contextItem.uri.value)) {
          filePaths.push(contextItem.uri.value);
        }
        fileContents[contextItem.uri.value] = contextItem.content;
      }
    }
  }
  if (filePaths.length === 0) {
    return [];
  }

  // regex 判定用に、contextItems に無いパスはディスクから読む。
  for (const filePath of filePaths) {
    if (fileContents[filePath] !== undefined) {
      continue;
    }
    try {
      const resolved = path.isAbsolute(filePath)
        ? filePath
        : path.join(process.cwd(), filePath);
      if (fs.statSync(resolved).isFile()) {
        fileContents[filePath] = fs.readFileSync(resolved, "utf-8");
      }
    } catch {
      // 読めないパスは regex 判定から除外する（globs 判定は続行）
    }
  }

  const ruleObjects = [
    ...(await getAllConfigRuleObjects()),
    ...loadMarkdownRulesWithMetadata(),
  ];
  const seen = new Set<string>();
  const texts: string[] = [];
  for (const ruleObject of ruleObjects) {
    if (ruleObject.invokable || (!ruleObject.globs && !ruleObject.regex)) {
      continue;
    }
    if (seen.has(ruleObject.rule) || alreadyIncluded.has(ruleObject.rule)) {
      continue;
    }
    seen.add(ruleObject.rule);
    const rule: RuleWithSource = {
      name: ruleObject.name,
      rule: ruleObject.rule,
      description: ruleObject.description,
      globs: ruleObject.globs,
      regex: ruleObject.regex,
      alwaysApply: ruleObject.alwaysApply,
      invokable: ruleObject.invokable,
      sourceFile: ruleObject.sourceFile,
      source: "rules-block",
    };
    if (shouldApplyRule(rule, filePaths, {}, fileContents)) {
      texts.push(ruleObject.rule);
    }
  }
  return texts;
}

function getRuleNameFromPath(filePath: string): string {
  const segments = filePath.split(/[/\\]/);
  const lastTwoParts = segments.slice(-2);
  return lastTwoParts.filter(Boolean).join("/").replace(/\.md$/, "");
}

/**
 * Scan .continue/rules/ directories for markdown rule files and return the rules with metadata that should be always-applied
 */
export function loadMarkdownRulesWithMetadata(): RuleObject[] {
  const cwd = process.cwd();
  const rulesDirs = [
    path.join(cwd, ".continue", "rules"),
    path.join(env.continueHome, "rules"),
  ];

  const rules: RuleObject[] = [];

  for (const dir of rulesDirs) {
    if (!fs.existsSync(dir)) continue;

    let files: string[];
    try {
      files = fs.readdirSync(dir, { recursive: true }) as string[];
    } catch {
      continue;
    }

    for (const file of files) {
      if (!String(file).endsWith(".md")) continue;

      const filePath = path.join(dir, String(file));
      try {
        const stat = fs.statSync(filePath);
        if (!stat.isFile()) continue;
      } catch {
        continue;
      }

      try {
        const content = fs.readFileSync(filePath, "utf-8");
        const { frontmatter, markdown } = parseMarkdownRule(content);
        if (!markdown.trim()) continue;

        const isAlwaysApply =
          frontmatter.alwaysApply === true ||
          (frontmatter.alwaysApply === undefined &&
            !frontmatter.globs &&
            !frontmatter.regex &&
            !frontmatter.invokable);

        const ruleName = frontmatter.name || getRuleNameFromPath(String(file));
        rules.push({
          name: ruleName,
          rule: markdown,
          description: frontmatter.description,
          globs: frontmatter.globs,
          regex: frontmatter.regex,
          alwaysApply: isAlwaysApply,
          invokable: frontmatter.invokable === true,
          sourceFile: filePath,
        });
      } catch {
        // Skip files that can't be read or parsed
      }
    }
  }

  return rules;
}

/**
 * Load and construct a comprehensive system message with base message and rules section
 * @param additionalRules - Additional rules from --rule flags
 * @param format - Output format for headless mode
 * @param headless - Whether running in headless mode
 * @param mode - Current permission mode
 * @param chatHistory - 履歴があれば、最新ユーザー発言のファイルパスに一致する globs / regex 付きルールを自動適用する
 * @returns The comprehensive system message with base message and rules section
 */
export async function constructSystemMessage(
  mode: PermissionMode,
  additionalRules?: string[],
  format?: "json",
  headless?: boolean,
  chatHistory?: readonly ChatHistoryItem[],
): Promise<string> {
  const agentFiles = ["AGENTS.md", "AGENT.md", "CLAUDE.md", "CODEX.md"];

  let agentContent = "";

  try {
    for (const fileName of agentFiles) {
      const filePath = path.join(process.cwd(), fileName);

      if (fs.existsSync(filePath)) {
        agentContent = fs.readFileSync(filePath, "utf-8");
        break; // Use the first found agent file
      }
    }
  } catch (error) {
    // If there's any error reading the file, continue without agent content
    console.warn("Warning: Could not read agent configuration file:", error);
  }

  // Process additional rules from --rule flags
  const processedRules: string[] = [];
  if (additionalRules && additionalRules.length > 0) {
    for (const ruleSpec of additionalRules) {
      try {
        const processedRule = await processRule(ruleSpec);
        processedRules.push(processedRule);
      } catch (error: any) {
        console.warn(
          `Warning: Failed to process rule "${ruleSpec}": ${error.message}`,
        );
      }
    }
  }

  const configYamlRules = await getConfigYamlRules();
  processedRules.push(...configYamlRules);

  // Load markdown rules from .continue/rules/ directories
  const markdownRules = loadMarkdownRulesWithMetadata();
  // Deduplicate against already-loaded rules
  const existingRulesSet = new Set(processedRules);
  for (const rule of markdownRules) {
    if (!rule.alwaysApply) continue;
    if (!existingRulesSet.has(rule.rule)) {
      processedRules.push(rule.rule);
      existingRulesSet.add(rule.rule);
    }
  }

  // 最新ユーザー発言のファイルパスに一致する globs / regex 付きルールを自動適用する
  if (chatHistory && chatHistory.length > 0) {
    for (const text of await getApplicableRuleTexts(
      chatHistory,
      existingRulesSet,
    )) {
      processedRules.push(text);
      existingRulesSet.add(text);
    }
  }

  // Construct the comprehensive system message
  let systemMessage = baseSystemMessage;

  // Add plan mode specific instructions if in plan mode
  if (mode === "plan") {
    systemMessage += `
<context name="計画モード">assistantは計画モード(Plan Mode)である。</context>`;
  }

  // In headless mode, add instructions to be concise and only provide final answers
  if (headless) {
    systemMessage += `
<context name="即時モード">assistantは即時モード(Headless Mode)である。userの質問への最終回答のみを提供する。明確に要求されない限り、説明・推論・追加のコメントは含めない。直接的かつ簡潔に回答する。</context>`;
  }

  // Add JSON formatting instructions if format is json
  if (format === "json") {
    systemMessage += `
<context name="JSONモード">assistantはJSONモードである。最終応答はJSON.parse()で解析可能な有効なJSONでなければならない。JSONにはユーザーの質問に回答するためのプロパティを含める。一般的な"response"や"answer"フィールドを含めない。JSONの前後にテキストを含めない。

応答形式の例:
{
  "property": "value"
}
</context>`;
  }

  // Add rules section if we have any rules or agent content
  if (agentContent || processedRules.length > 0) {
    systemMessage += '\n\n<context name="userルール">';

    if (agentContent) {
      systemMessage += `\n${agentContent}`;
    }

    // Add processed rules from --rule flags
    if (processedRules.length > 0) {
      const separator = agentContent ? "\n\n" : "\n";
      systemMessage += `${separator}${processedRules.join("\n\n")}`;
    }

    systemMessage += "\n</context>";
  }

  return systemMessage;
}
