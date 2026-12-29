// Modified in the "Continue非公式日本語版" fork (© Schwarzemona) - see FORK_CHANGES.md
import * as z from "zod";
import { completionOptionsSchema } from "@continuedev/config-yaml";

export const ClientCertificateOptionsSchema = z.object({
  cert: z.string(),
  key: z.string(),
  passphrase: z.string().optional(),
});

export const RequestOptionsSchema = z.object({
  timeout: z.number().optional(),
  verifySsl: z.boolean().optional(),
  caBundlePath: z.union([z.string(), z.array(z.string())]).optional(),
  proxy: z.string().optional(),
  headers: z.record(z.string(), z.string()).optional(),
  extraBodyProperties: z.record(z.string(), z.unknown()).optional(),
  noProxy: z.array(z.string()).optional(),
  clientCertificate: z.lazy(() => ClientCertificateOptionsSchema).optional(),
});

// Base config objects
export const BaseConfig = z.object({
  provider: z.string(),
  requestOptions: RequestOptionsSchema.optional(),
  env: z.record(z.string(), z.unknown()).optional(),
});

export const BasePlusConfig = BaseConfig.extend({
  apiBase: z.string().optional(),
  apiKey: z.string().optional(),
  /**
   * モデル設定の completionOptions。
   * プロバイダアダプタがサンプラー等の既定値として使用する(例: LlamaCppApi の minP/topK/mirostat)。
   */
  completionOptions: completionOptionsSchema.optional(),
});

// OpenAIおよびOpenAI互換（llama.cpp）
export const OpenAIConfigSchema = BasePlusConfig.extend({
  useResponsesApi: z.boolean().optional(),
  provider: z.union([z.literal("openai"), z.literal("llama.cpp")]),
});
export type OpenAIConfig = z.infer<typeof OpenAIConfigSchema>;

export const GeminiConfigSchema = OpenAIConfigSchema.extend({
  provider: z.literal("gemini"),
  apiKey: z.string(),
});
export type GeminiConfig = z.infer<typeof GeminiConfigSchema>;

export const AnthropicConfigSchema = OpenAIConfigSchema.extend({
  provider: z.literal("anthropic"),
  apiKey: z.string(),
});
export type AnthropicConfig = z.infer<typeof AnthropicConfigSchema>;

export const MockConfigSchema = BasePlusConfig.extend({
  provider: z.literal("mock"),
});
export type MockConfig = z.infer<typeof MockConfigSchema>;

// Discriminated union
export const LLMConfigSchema = z.discriminatedUnion("provider", [
  OpenAIConfigSchema,
  GeminiConfigSchema,
  AnthropicConfigSchema,
  MockConfigSchema,
]);
export type LLMConfig = z.infer<typeof LLMConfigSchema>;
