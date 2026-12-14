import { ModelProvider } from "../types.js";

export const SinoGate: ModelProvider = {
  models: [
    {
      model: "deepseek-v4-1-flash-261017",
      displayName: "DeepSeek V4.1 Flash",
      contextLength: 1_000_000,
      maxCompletionTokens: 384_000,
      description:
        "Fast multimodal reasoning model with 1M context, thinking mode, vision, and tool calling.",
      regex: /deepseek-v4-1-flash/i,
      recommendedFor: ["chat"],
    },
    {
      model: "deepseek-v4-pro-ga-260813",
      displayName: "DeepSeek V4 Pro",
      contextLength: 1_000_000,
      maxCompletionTokens: 384_000,
      description:
        "Flagship reasoning model with 1M context window and deep thinking controls.",
      regex: /deepseek-v4-pro/i,
      recommendedFor: ["chat"],
    },
    {
      model: "qwen4-max",
      displayName: "Qwen4 Max",
      contextLength: 1_000_000,
      maxCompletionTokens: 131_072,
      description:
        "Flagship multimodal model combining coding, reasoning, vision understanding, and tool calling.",
      regex: /qwen4-max/i,
      recommendedFor: ["chat"],
    },
    {
      model: "glm-5.4",
      displayName: "GLM-5.4",
      contextLength: 200_000,
      maxCompletionTokens: 65_536,
      description:
        "Zhipu flagship reasoning and coding model with vision support and tool calling.",
      regex: /glm-5\.4/i,
      recommendedFor: ["chat"],
    },
    {
      model: "kimi-k3.1-pro",
      displayName: "Kimi K3.1 Pro",
      contextLength: 262_144,
      maxCompletionTokens: 65_536,
      description:
        "Moonshot multimodal reasoning model for deep research, coding, and long-horizon tasks.",
      regex: /kimi-k3\.1-pro/i,
      recommendedFor: ["chat"],
    },
  ],
  id: "sinogate",
  displayName: "SinoGate",
};
