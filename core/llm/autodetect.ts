// Modified in the "Continue非公式日本語版" fork (© Schwarzemona) - see FORK_CHANGES.md
import type {
  ModelCapability,
  ModelDescription,
  TemplateType,
} from "../index.js";

import { chatmlTemplateMessages } from "./templates/chat.js";
import { gptEditPrompt } from "./templates/edit/gpt.js";

const PROVIDER_HANDLES_TEMPLATING: string[] = [
  "openai",
  "anthropic",
  "gemini",
  // llama-server がチャットテンプレートを処理する
  "llama.cpp",
];

function modelSupportsImages(
  provider: string,
  model: string,
  title: string | undefined,
  capabilities: ModelCapability | undefined,
): boolean {
  if (capabilities?.uploadImage !== undefined) {
    return capabilities.uploadImage;
  }
  return true;
}

function modelSupportsReasoning(
  model: ModelDescription | null | undefined,
): boolean {
  if (!model) {
    return false;
  }
  if (model.completionOptions?.reasoning !== undefined) {
    // Reasoning support is forced at the config level. Model might not necessarily support it though!
    return model.completionOptions.reasoning;
  }
  return true;
}

const PARALLEL_PROVIDERS: string[] = ["anthropic", "gemini"];

function llmCanGenerateInParallel(provider: string, model: string): boolean {
  if (provider === "openai") {
    return model.includes("gpt");
  }

  return PARALLEL_PROVIDERS.includes(provider);
}

// テンプレート不要（またはプロバイダ側がテンプレートを処理する）モデル
const NO_TEMPLATE_MODEL_PATTERN = /^(?:o\d|.*(?:gpt|gemini))/;

function isProviderHandlesTemplatingOrNoTemplateTypeRequired(
  modelName: string,
): boolean {
  return NO_TEMPLATE_MODEL_PATTERN.test(modelName);
}

function autodetectTemplateType(model: string): TemplateType | undefined {
  const lower = model.toLowerCase();

  // 利用側 (index.ts の renderPromptTemplate / countTokens.ts) が区別するのは
  // 「undefined = テンプレート不要」「"none" = 整形不要」「その他 = ChatML」の3クラスのみ
  if (isProviderHandlesTemplatingOrNoTemplateTypeRequired(lower)) {
    return undefined;
  }

  // Claude は Messages APIで送信され整形不要
  if (lower.includes("claude")) {
    return "none";
  }

  // このフォークではチャットテンプレートを ChatML に統一しているため、残りは全て chatml
  return "chatml";
}

function autodetectTemplateFunction(
  _model: string,
  provider: string,
  explicitTemplate?: TemplateType,
) {
  if (
    explicitTemplate === undefined &&
    PROVIDER_HANDLES_TEMPLATING.includes(provider)
  ) {
    return null;
  }

  // 設定で明示的に "none" が指定されている場合はテンプレートを適用しない
  if (explicitTemplate === "none") {
    return null;
  }

  // モデルによらずチャットテンプレートは ChatML に統一する
  return chatmlTemplateMessages;
}

function autodetectPromptTemplates() {
  // モデルによらず編集テンプレートは一律に統一する
  return { edit: gptEditPrompt };
}

export {
  autodetectPromptTemplates,
  autodetectTemplateFunction,
  autodetectTemplateType,
  llmCanGenerateInParallel,
  modelSupportsImages,
  modelSupportsReasoning,
};
