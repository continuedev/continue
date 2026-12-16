import { ModelProvider } from "../types.js";

export const Fluence: ModelProvider = {
  id: "fluence",
  displayName: "Fluence",
  models: [
    {
      model: "anthropic/claude-sonnet-4.6",
      displayName: "Claude Sonnet 4.6 (Fluence)",
      contextLength: 1_000_000,
      maxCompletionTokens: 128_000,
      description:
        "Anthropic's Claude Sonnet 4.6 accessed through Fluence's unified OpenAI-compatible API.",
      recommendedFor: ["chat"],
    },
    {
      model: "anthropic/claude-opus-4.6",
      displayName: "Claude Opus 4.6 (Fluence)",
      contextLength: 1_000_000,
      maxCompletionTokens: 128_000,
      description:
        "Anthropic's Claude Opus 4.6 for complex reasoning and agentic coding via Fluence.",
      recommendedFor: ["chat"],
    },
    {
      model: "openai/gpt-5.4",
      displayName: "GPT-5.4 (Fluence)",
      contextLength: 1_050_000,
      maxCompletionTokens: 128_000,
      description: "OpenAI's flagship GPT-5.4 model via Fluence.",
      recommendedFor: ["chat"],
    },
    {
      model: "google/gemini-3.1-pro-preview",
      displayName: "Gemini 3.1 Pro Preview (Fluence)",
      contextLength: 1_048_576,
      maxCompletionTokens: 65_536,
      description:
        "Google's Gemini 3.1 Pro Preview with 1M+ context window via Fluence.",
      recommendedFor: ["chat"],
    },
    {
      model: "deepseek/deepseek-v3.2",
      displayName: "DeepSeek V3.2 (Fluence)",
      contextLength: 163_840,
      maxCompletionTokens: 65_536,
      description:
        "DeepSeek V3.2 open-weight reasoning and coding model via Fluence.",
      recommendedFor: ["chat"],
    },
    {
      model: "qwen/qwen3-coder",
      displayName: "Qwen3 Coder 480B (Fluence)",
      contextLength: 262_144,
      maxCompletionTokens: 65_536,
      description:
        "Qwen3 Coder 480B A35B specialized coding model via Fluence.",
      recommendedFor: ["chat"],
    },
  ],
};
