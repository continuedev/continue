import { MediaType, ModelProvider } from "../types.js";

// https://notebooks.amd.com/tokenlab
export const AmdTokenLab: ModelProvider = {
  models: [
    {
      model: "DeepSeek-V4.1-Flash",
      displayName: "DeepSeek V4.1 Flash",
      contextLength: 1048576,
      maxCompletionTokens: 384000,
      description:
        "DeepSeek's V4.1 Flash reasoning model with a 1M token context window and image input.",
      mediaTypes: [MediaType.Text, MediaType.Image],
      recommendedFor: ["chat"],
    },
    {
      model: "DeepSeek-V4-Flash",
      displayName: "DeepSeek V4 Flash",
      contextLength: 1048576,
      maxCompletionTokens: 384000,
      description:
        "DeepSeek's V4 Flash reasoning model with a 1M token context window.",
      recommendedFor: ["chat"],
    },
    {
      model: "Gemma-4-31B-IT",
      displayName: "Gemma 4 31B IT",
      contextLength: 262144,
      maxCompletionTokens: 32768,
      description: "Google's Gemma 4 31B instruction-tuned model.",
      mediaTypes: [MediaType.Text, MediaType.Image],
      recommendedFor: ["chat"],
    },
    {
      model: "Qwen3.8-27B",
      displayName: "Qwen3.8 27B",
      contextLength: 262144,
      maxCompletionTokens: 32768,
      description: "Qwen's 27B reasoning model with image input.",
      mediaTypes: [MediaType.Text, MediaType.Image],
      recommendedFor: ["chat"],
    },
    {
      model: "MiniCPM-V-4.7-35B-A3B",
      displayName: "MiniCPM-V 4.7 35B A3B",
      contextLength: 262144,
      maxCompletionTokens: 262144,
      description: "OpenBMB's MiniCPM-V 4.7 mixture-of-experts vision model.",
      mediaTypes: [MediaType.Text, MediaType.Image],
      recommendedFor: ["chat"],
    },
    {
      model: "MiniCPM5-2B",
      displayName: "MiniCPM5 2B",
      contextLength: 131072,
      maxCompletionTokens: 131072,
      description: "OpenBMB's small MiniCPM5 2B text model.",
      recommendedFor: ["chat"],
    },
    {
      model: "MiniCPM-V-4.7-1B",
      displayName: "MiniCPM-V 4.7 1B",
      contextLength: 200000,
      maxCompletionTokens: 200000,
      description: "OpenBMB's compact MiniCPM-V 4.7 1B vision model.",
      mediaTypes: [MediaType.Text, MediaType.Image],
      recommendedFor: ["chat"],
    },
  ],
  id: "amd-tokenlab",
  displayName: "AMD Token Lab",
};
