// File name: LlamaCpp.ts
// © 2026 Schwarzemona All rights reserved.
import type { ChatCompletionCreateParams } from "openai/resources/index";
import { OpenAIApi } from "./OpenAI.js";

/** 推論オフを表す CLI 側の指定値(core の慣習と揃える) */
export const NO_REASONING_EFFORT = "none";

type ChatCompletionCreateParamsWithTemplateKwargs =
  ChatCompletionCreateParams & {
    reasoning_effort?: string | null;
    /** llama-serverが受理する OpenAI 仕様外のサンプラーパラメータ */
    min_p?: number;
    top_k?: number;
    mirostat?: number;
    chat_template_kwargs?: {
      enable_thinking: boolean;
      reasoning_effort?: string;
    };
  };

/**
 * llama.cpp 専用アダプター。
 *
 * llama-server の OpenAI 互換エンドポイントでは、thinking 対応 chat template
 * (Qwen3/gemma 等)の thinking の既定値がモデルごとに異なるため、
 * reasoning_effort の値に応じて llama.cpp 固有拡張の
 * `chat_template_kwargs.enable_thinking` を送信する
 * (core/llm/llms/LlamaCpp.ts と同じ慣習)。
 * - reasoning_effort 未設定 → chat_template_kwargs は送らない(サーバー既定に従う)
 * - reasoning_effort = "none" → enable_thinking: false を送信し、reasoning_effort 自体は送らない
 *   (GUI(core)の推論OFFと同じ、強制無効化)
 * - それ以外の強度 → enable_thinking: true + chat_template_kwargs.reasoning_effort を送信
 *
 * さらに config.completionOptions の minP/topK/mirostat を
 * llama.cpp 固有拡張の min_p/top_k/mirostat として body に注入する
 * (core/llm/llms/LlamaCpp.ts と同じ慣習)。未設定の項目は送らない。
 */
export class LlamaCppApi extends OpenAIApi {
  modifyChatBody<T extends ChatCompletionCreateParams>(body: T): T {
    body = super.modifyChatBody(body);

    const withSamplers = body as ChatCompletionCreateParamsWithTemplateKwargs;

    const { minP, topK, mirostat } = this.config.completionOptions ?? {};
    if (minP !== undefined) {
      withSamplers.min_p = minP;
    }
    if (topK !== undefined) {
      withSamplers.top_k = topK;
    }
    if (mirostat !== undefined) {
      withSamplers.mirostat = mirostat;
    }

    const effort = withSamplers.reasoning_effort;
    if (effort === undefined || effort === null) {
      return body;
    }

    if (effort === NO_REASONING_EFFORT) {
      delete withSamplers.reasoning_effort;
      withSamplers.chat_template_kwargs = { enable_thinking: false };
    } else {
      withSamplers.chat_template_kwargs = {
        enable_thinking: true,
        reasoning_effort: effort,
      };
    }

    return body;
  }
}
