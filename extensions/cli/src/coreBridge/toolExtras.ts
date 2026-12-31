// File name: toolExtras.ts
// © 2026 Schwarzemona All rights reserved.
/**
 * core のツール実装（`ToolImpl`）を CLI の `Tool.run` から呼ぶための足場。
 *
 * core 側は `extras: ToolExtras`（ide / llm / fetch / tool / config）を必要とするが、
 * CLI は core の `ConfigHandler` を起動していないため、必要最小限の extras をここで組み立てる。
 */
import type {
  ContextItem,
  ContinueConfig,
  ILLM,
  RuleWithSource,
  Tool as CoreTool,
  ToolExtras,
} from "core/index.js";
import type { ReadTokenLimitModel } from "core/tools/implementations/readFileLimit.js";

import {
  parseEnvNumber,
  truncateOutputFromEnd,
} from "../util/truncateOutput.js";

import { CliIde, getCliIde } from "./cliIde.js";
import { getCliChatModelInfo } from "./chatModel.js";

/** core のツール実装関数の形（`core/tools/implementations` の ToolImpl と同じ） */
export type CoreToolImpl = (
  args: Record<string, unknown>,
  extras: ToolExtras,
) => Promise<ContextItem[]>;

export const DEFAULT_CORE_TOOL_MAX_OUTPUT_CHARS = 20_000;

export function getCoreToolMaxOutputChars(): number {
  return parseEnvNumber(
    process.env.CONTINUE_CLI_CORE_TOOL_MAX_OUTPUT_LENGTH,
    DEFAULT_CORE_TOOL_MAX_OUTPUT_CHARS,
  );
}

export interface CoreToolExtrasParams {
  /** core のツール定義。表示名やポリシー判定に使われる */
  tool: CoreTool;
  toolCallId?: string;
  ide?: CliIde;
  /**
   * core の「読み込みが大きすぎる」判定（contextLength/32 トークン）に使う最小情報。
   * 未指定なら `getCliChatModelInfo()` が ModelService から取得し、取得できなければ判定は省略される。
   */
  tokenLimitModel?: ReadTokenLimitModel | null;
  /** core の partial output を CLI のチャット履歴へ書き戻すための回调 */
  onPartialOutput?: ToolExtras["onPartialOutput"];
  /**
   * core の `request_rule` 実装が `extras.config.rules` から名前検索するルール一覧。
   * 未指定なら空配列（既存のツール実装は rules を参照しない）。
   */
  rules?: RuleWithSource[];
}

/**
 * core が読む config の必要分だけを埋める。
 * 現時点でツール実装が参照するのは `selectedModelByRole.chat` / `rules` / `search` のみ。
 * chat には `ILLM` ではなく token 制限に必要な `title` / `contextLength` だけを入れる
 * （core 側も `ReadTokenLimitModel` 以上の要求はしない）。
 */
export function createCliToolConfig(
  tokenLimitModel: ReadTokenLimitModel | null,
  rules: RuleWithSource[] = [],
): ContinueConfig {
  return {
    selectedModelByRole: {
      chat: tokenLimitModel ?? undefined,
      embed: undefined,
      rerank: undefined,
    },
    rules,
  } as unknown as ContinueConfig;
}

/** codebase ツールなど、CLI 側に未接続の LLM を要求された場面で明示的に失敗させる */
function createUnavailableLlm(): ILLM {
  const fail = (): never => {
    throw new Error(
      "このツールは CLI で LLM 接続を必要とします。現在の CLI 設定では利用できません",
    );
  };
  return new Proxy({ title: "unavailable", contextLength: 0 } as ILLM, {
    get(target, prop) {
      if (prop in target && (prop === "title" || prop === "contextLength")) {
        return target[prop];
      }
      return fail;
    },
  });
}

export function createCoreToolExtras(params: CoreToolExtrasParams): ToolExtras {
  const tokenLimitModel = params.tokenLimitModel ?? getCliChatModelInfo();
  return {
    ide: params.ide ?? getCliIde(),
    // token 制限の情報とは別。本物の LLM 接続は CLI に無い為、参照すると明示失敗する
    llm: createUnavailableLlm(),
    fetch,
    tool: params.tool,
    toolCallId: params.toolCallId,
    onPartialOutput: params.onPartialOutput,
    config: createCliToolConfig(tokenLimitModel, params.rules),
  };
}

/**
 * core の `ContextItem[]` を CLI の文字列出力へ寄せる。
 * 1件のときは本文だけ、複数件のときは見出し（`name`）を付けて区切る。
 */
export function formatCoreContextItems(items: ContextItem[]): string {
  const sections = items.map((item) => {
    const header = item.name ? item.name : "";
    return header ? `[${header}]\n${item.content}` : item.content;
  });
  return sections.join("\n\n");
}

/** core 実装を実行し、CLI の出力上限を適用した文字列を返す */
export async function runCoreToolImpl(
  impl: CoreToolImpl,
  args: Record<string, unknown>,
  params: CoreToolExtrasParams,
): Promise<string> {
  const items = await impl(args, createCoreToolExtras(params));
  const combined = formatCoreContextItems(items);
  return truncateOutputFromEnd(
    combined,
    getCoreToolMaxOutputChars(),
    "tool output",
  ).output;
}
