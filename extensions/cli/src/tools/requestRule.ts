// File name: requestRule.ts
// © 2026 Schwarzemona All rights reserved.
/**
 * CLI の `RequestRule` は core の `request_rule` 定義・実装を使う。
 *
 * core の定義は `rules` を受け取る `GetTool` で、利用可能なルール一覧を
 * description に埋め込む。CLI 側のルールは `AssistantUnrolled.rules`
 * （`string | RuleObject`）なので、名前付きの `RuleObject` だけを
 * core の `RuleWithSource` へ変換して渡す。名前の無い文字列ルールは
 * 名前で要求できないため対象外とする。
 *
 * 対象となるのは core の判定と同じく `alwaysApply === false` かつ
 * globs の無いルールのみ。該当ルールが 1 件も無ければツール自体を
 * 公開しない（`requestRuleTool()` が `undefined` を返す）。
 */
import type { RuleObject } from "@continuedev/config-yaml";
import type { RuleWithSource } from "core/index.js";
import { requestRuleTool as getCoreRequestRuleTool } from "core/tools/definitions/requestRule.js";
import { requestRuleImpl } from "core/tools/implementations/requestRule.js";

import {
  createCoreToolExtras,
  formatCoreContextItems,
} from "../coreBridge/toolExtras.js";
import { t } from "../i18n.js";
import { serviceContainer } from "../services/ServiceContainer.js";
import type { ConfigServiceState } from "../services/types.js";
import { SERVICE_NAMES } from "../services/types.js";
import { loadMarkdownRulesWithMetadata } from "../systemMessage.js";
import { logger } from "../util/logger.js";

import { Tool, ToolParametersSchema } from "./types.js";

const REQUEST_RULE_PARAMETERS: ToolParametersSchema = {
  type: "object",
  required: ["name"],
  properties: {
    name: {
      type: "string",
      description: "ルール名。利用可能なルールの名前と一致する必要があります。",
    },
  },
};

export const REQUEST_RULE_TOOL_META: Tool = {
  name: "RequestRule",
  displayName: "RequestRule",
  // 一覧付きの本体は requestRuleTool() で core の request_rule 定義から生成する。
  // ここは config 未初期化時の表示用なので、core 定義の先頭文に揃える。
  description:
    "ルールの内容を返します。ルールが当てはまるタイミングには、そのルールを必ず取得します。",
  readonly: true,
  isBuiltIn: true,
  parameters: REQUEST_RULE_PARAMETERS,
  run: async () => "",
};

/** CLI の `string | RuleObject` を core の `RuleWithSource[]` へ変換する。 */
export function toRuleWithSource(
  rules: readonly (string | RuleObject | null)[],
): RuleWithSource[] {
  const converted: RuleWithSource[] = [];
  for (const rule of rules) {
    if (!rule || typeof rule === "string" || !rule.name) {
      continue;
    }
    converted.push({
      name: rule.name,
      rule: rule.rule,
      description: rule.description,
      globs: rule.globs,
      regex: rule.regex,
      alwaysApply: rule.alwaysApply,
      invokable: rule.invokable,
      sourceFile: rule.sourceFile,
      source: "rules-block",
    });
  }
  return converted;
}

/** core の `request_rule` が一覧・取得対象とするルールか。 */
export function isRequestableRule(rule: RuleWithSource): boolean {
  return rule.alwaysApply === false && !rule.globs;
}

/** 現在の CLI 設定から core 形式のルール一覧を取得する。 */
export function getCliRules(): RuleWithSource[] {
  if (serviceContainer.isReady(SERVICE_NAMES.CONFIG)) {
    const state = serviceContainer.getSync<ConfigServiceState>(
      SERVICE_NAMES.CONFIG,
    ).value;
    if (state?.config?.rules) {
      return toRuleWithSource(state.config.rules);
    }
  }
  // ConfigService 未初期化時は、.continue/rules/ だけを直接読む。
  return toRuleWithSource(loadMarkdownRulesWithMetadata());
}

export async function buildRequestRuleTool(
  rules: RuleWithSource[],
): Promise<Tool> {
  const coreRequestRuleTool = await getCoreRequestRuleTool({ rules });

  return {
    ...REQUEST_RULE_TOOL_META,
    description: coreRequestRuleTool.function.description,

    preprocess: async (args: Record<string, unknown>) => {
      const name = typeof args.name === "string" ? args.name : "";
      return {
        args: { ...args, name },
        preview: [
          {
            type: "text",
            content: t(`Requesting rule: ${name}`, `ルールを取得中: ${name}`),
          },
        ],
      };
    },

    run: async (
      args: Record<string, unknown>,
      context?: { toolCallId: string },
    ) => {
      const name = typeof args.name === "string" ? args.name : "";
      logger.debug(t("requestRule args", "requestRule 引数"), {
        args,
        context,
      });
      const items = await requestRuleImpl(
        { name },
        createCoreToolExtras({
          tool: coreRequestRuleTool,
          toolCallId: context?.toolCallId,
          rules,
        }),
      );
      return formatCoreContextItems(items);
    },
  };
}

/**
 * 要求可能なルールがある場合のみツール本体を返す。
 * 無い場合は `undefined` で、呼び出し側が登録をスキップする。
 */
export async function requestRuleTool(): Promise<Tool | undefined> {
  const rules = getCliRules();
  if (!rules.some(isRequestableRule)) {
    return undefined;
  }
  return buildRequestRuleTool(rules);
}
