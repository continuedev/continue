// File name: coreTool.ts
// © 2026 Schwarzemona All rights reserved.
/**
 * core のツール定義と実装を、CLI の `Tool` 形式へ橋渡しするファクトリ。
 *
 * - 名前は CLI 側で PascalCase に揃える（core の snake_case 名は policy 設定や
 *   `BUILT_IN_TOOL_NAMES` と衝突するため、CLI 公開名にはしない）
 * - 出力は `ContextItem[]` を平坦化して文字列化し、CLI の出力上限を適用する
 * - 承認判定は CLI 側の `permissions/defaultPolicies.ts`（ツール名基準）に委ねる
 */
import type { ToolPolicy } from "@continuedev/terminal-security";
import type { Tool as CoreTool, ToolExtras } from "core/index.js";

import type { Tool, ToolParametersSchema } from "../tools/types.js";

import type { CliIde } from "./cliIde.js";
import { type CoreToolImpl, runCoreToolImpl } from "./toolExtras.js";

export interface CoreBackedToolOptions {
  /** core のツール定義。パラメータ定義とコア側 policy の情報源 */
  coreTool: CoreTool;
  /** core の実装関数 */
  impl: CoreToolImpl;
  /** CLI で公開する名前（PascalCase） */
  name: string;
  /**
   * LLM へ送る説明の上書き（日本語リテラル、ADR 023 に従う）。
   * 省略時は core 定義の `function.description` をそのまま使う（単一の源泉）。
   */
  description?: string;
  /** 省略時は core 定義のパラメータをそのまま使う */
  parameters?: ToolParametersSchema;
  /** 実行前に表示するプレビュー文言 */
  preview?: (args: Record<string, unknown>) => string;
  /** テストや別ワークスペース操作用に IDE 実装を差し替える */
  ide?: CliIde;
  /** CLI の公開パラメータから core 実装が期待する引数へ寄せる */
  mapArgs?: (args: Record<string, unknown>) => Record<string, unknown>;
  /** core の partial output を CLI の表示/履歴へ反映する */
  onPartialOutput?: ToolExtras["onPartialOutput"];
}

export function createCoreBackedTool(options: CoreBackedToolOptions): Tool {
  const { coreTool, impl, name, description, ide, mapArgs, onPartialOutput } =
    options;
  const coreEvaluateToolCallPolicy = coreTool.evaluateToolCallPolicy;

  return {
    name,
    displayName: name,
    // core 組み込み定義は description を持つが、型上は optional のため空文字で受ける
    description: description ?? coreTool.function.description ?? "",
    parameters:
      options.parameters ??
      (coreTool.function.parameters as unknown as ToolParametersSchema),
    readonly: coreTool.readonly,
    isBuiltIn: true,
    evaluateToolCallPolicy: coreEvaluateToolCallPolicy
      ? (basePolicy: ToolPolicy, parsedArgs: Record<string, unknown>) =>
          coreEvaluateToolCallPolicy(basePolicy, parsedArgs)
      : undefined,
    preprocess: async (args: Record<string, unknown>) => ({
      args,
      preview: options.preview
        ? [{ type: "text" as const, content: options.preview(args) }]
        : [],
    }),
    run: (args: Record<string, unknown>, context) =>
      runCoreToolImpl(impl, mapArgs ? mapArgs(args) : args, {
        tool: coreTool,
        toolCallId: context?.toolCallId,
        ide,
        onPartialOutput,
      }),
  };
}
