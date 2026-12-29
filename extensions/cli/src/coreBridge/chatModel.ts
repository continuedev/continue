// File name: chatModel.ts
// © 2026 Schwarzemona All rights reserved.
/**
 * core の読み取り token 制限（`throwIfFileExceedsReadTokenLimit`）に必要な最小モデル情報を
 * CLI 側から供給する。
 *
 * core 側は `ILLM` を型に持っていたが、判定で使うのは `title`（トークナイザ選択）と
 * `contextLength`（上限 = contextLength / 32）だけ。CLI は core の `ConfigHandler` を
 * 起動しないため、`ModelService` の `ModelConfig` から組み立てる。
 *
 * `services/index.js` は初期化処理込みの重いモジュールなので、同期的な状態取得だけを
 * `ServiceContainer` から行う（tools 層からの import 循環も避ける）。
 */
import type { ModelConfig } from "@continuedev/config-yaml";
import type { ReadTokenLimitModel } from "core/tools/implementations/readFileLimit.js";

import { serviceContainer } from "../services/ServiceContainer.js";
import type { ModelServiceState } from "../services/types.js";
import { SERVICE_NAMES } from "../services/types.js";
import { getModelContextLimit } from "../util/tokenizer.js";

/**
 * `ModelConfig` から token 制限用の情報を組み立てる。
 * `title` はトークナイザ選択に使うため、表示名ではなくモデルスラグを優先する。
 */
export function toReadTokenLimitModel(model: ModelConfig): ReadTokenLimitModel {
  const slug = (model as { model?: string }).model;
  const title =
    slug && slug.length > 0
      ? slug
      : ((model as { name?: string }).name ?? "unknown");
  return { title, contextLength: getModelContextLimit(model) };
}

/**
 * 現在のチャットモデルの token 制限用情報。
 * ModelService 未初期化（テスト実行時など）やモデル未選択時は null を返す。
 * null のとき core 側は token 制限の検査を省略する。
 */
export function getCliChatModelInfo(): ReadTokenLimitModel | null {
  if (!serviceContainer.isReady(SERVICE_NAMES.MODEL)) {
    return null;
  }
  const state = serviceContainer.getSync<ModelServiceState>(
    SERVICE_NAMES.MODEL,
  ).value;
  return state?.model ? toReadTokenLimitModel(state.model) : null;
}
