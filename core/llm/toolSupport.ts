import { ModelDescription } from "..";

export const PROVIDER_TOOL_SUPPORT: Record<string, (model: string) => boolean> =
  {
    anthropic: (model) => {
      if (model.includes("claude-2") || model.includes("claude-instant")) {
        return false;
      }
      if (["claude"].some((part) => model.toLowerCase().startsWith(part))) {
        return true;
      }
      return false;
    },
    azure: (model) => {
      const lower = model.toLowerCase();
      if (lower.match(/^gpt-[4-9]/) || lower.match(/^o[1-9]/)) return true;
      return false;
    },
    openai: (model) => {
      const lower = model.toLowerCase();
      // https://platform.openai.com/docs/guides/function-calling#models-supporting-function-calling
      if (
        lower.match(/^gpt-[4-9]/) ||
        lower.match(/^o[1-9]/) ||
        lower.startsWith("codex")
      ) {
        return true;
      }

      // LGAI EXAONE models expose an OpenAI-compatible API with tool
      // calling support when served via frameworks like vLLM
      if (lower.includes("exaone")) {
        return true;
      }

      if (lower.includes("gpt-oss")) {
        return true;
      }

      // https://ai.google.dev/gemma/docs/capabilities/function-calling
      if (lower.startsWith("gemma")) {
        return true;
      }

      // firworks-ai https://docs.fireworks.ai/guides/function-calling
      if (model.startsWith("accounts/fireworks/models/")) {
        switch (model.substring(26)) {
          case "llama-v3p1-405b-instruct":
          case "llama-v3p1-70b-instruct":
          case "qwen2p5-72b-instruct":
          case "firefunction-v1":
          case "firefunction-v2":
            return true;
          default:
            return false;
        }
      }

      return false;
    },
    cohere: (model) => {
      const lower = model.toLowerCase();
      if (lower.startsWith("command-a-vision")) {
        return false;
      }
      return lower.startsWith("command");
    },
    gemini: (model) => {
      // All gemini models support function calling
      return model.toLowerCase().includes("gemini");
    },
    vertexai: (model) => {
      const lowerCaseModel = model.toLowerCase();
      // All gemini models except flash 2.0 lite support function calling
      if (lowerCaseModel.includes("lite")) {
        return false;
      }
      return ["claude", "gemini"].some((val) => lowerCaseModel.includes(val));
    },
    xAI: (model) => {
      const lowerCaseModel = model.toLowerCase();
      return (
        !!lowerCaseModel.match(/grok-[3-9]/) ||
        lowerCaseModel.includes("grok-code")
      );
    },
    bedrock: (model) => {
      if (model.includes("claude-2") || model.includes("claude-instant")) {
        return false;
      }
      if (
        [
          "claude",
          "nova-lite",
          "nova-pro",
          "nova-micro",
          "nova-premier",
          "gpt-oss",
          "llama4",
          "llama-4",
          "deepseek",
        ].some((part) => model.toLowerCase().includes(part))
      ) {
        return true;
      }

      return false;
    },
    mistral: (model) => {
      // https://docs.mistral.ai/capabilities/function_calling/
      return (
        !model.toLowerCase().includes("mamba") &&
        [
          "devstral",
          "codestral",
          "mistral-large",
          "mistral-small",
          "pixtral",
          "ministral",
          "mistral-nemo",
          "magistral",
        ].some((part) => model.toLowerCase().includes(part))
      );
    },
    // https://ollama.com/search?c=tools
    ollama: (model) => {
      let modelName = "";
      // Extract the model name after the last slash to support other registries
      if (model.includes("/")) {
        let parts = model.split("/");
        modelName = parts[parts.length - 1];
      } else {
        modelName = model;
      }

      // Some Ollama cloud models don't support tools despite matching the
      // family-name heuristic below (https://ollama.com/search?c=cloud)
      if (modelName.toLowerCase().includes(":cloud")) {
        if (
          [
            "cogito-2.1",
            "deepseek-v3.2",
            "gemini-3-flash-preview",
            "glm-4.6",
            "glm-4.7",
            "glm-5",
            "kimi-k2.5",
            "minimax-m2",
            "minimax-m2.5",
            "minimax-m2.7",
          ].some((part) => modelName.toLowerCase().startsWith(part))
        ) {
          return false;
        }
      }

      if (
        ["vision", "math", "guard", "mistrallite", "mistral-openorca"].some(
          (part) => modelName.toLowerCase().includes(part),
        )
      ) {
        return false;
      }
      if (
        [
          "cogito",
          "llama3.3",
          "qwq",
          "llama3.2",
          "llama3.1",
          "qwen2",
          "qwen3",
          "mixtral",
          "command-r",
          "command-a",
          "smollm2",
          "hermes3",
          "athene-v2",
          "nemotron",
          "llama3-groq",
          "granite3",
          "granite-3",
          "granite4",
          "granite-4",
          "aya-expanse",
          "firefunction-v2",
          "mistral",
          "devstral",
          "exaone",
          "gpt-oss",
          "glm-4",
          "glm-5",
          "deepseek",
          "dolphin",
        ].some((part) => modelName.toLowerCase().includes(part))
      ) {
        return true;
      }

      return false;
    },
    lmstudio: (model) => {
      // LM Studio uses hyphenated model IDs (e.g., "Meta-Llama-3.1-8B-Instruct-GGUF")
      // that don't match Ollama's substring patterns (e.g., "llama3.1").
      // We check exclusions against BOTH the raw lowercased name and the
      // normalized (hyphen-stripped) form so that e.g. "mistral-lite"
      // is correctly caught by the "mistrallite" exclusion.
      const lower = model.toLowerCase();
      const normalized = lower.replace(/-/g, "");

      // Exclusions must be checked against both raw and normalized IDs.
      // "mistrallite" catches both "mistrallite" (raw) and "mistral-lite"
      // (normalized → "mistrallite").  "mistral-openorca" catches both the
      // hyphenated form and "MistralOpenOrca" (normalized → "mistralopenorca").
      const exclusions = [
        "vision",
        "math",
        "guard",
        "mistrallite",
        "mistral-openorca",
      ];
      const isExcluded = (name: string) =>
        exclusions.some(
          (part) =>
            name.includes(part) || name.includes(part.replace(/-/g, "")),
        );

      if (isExcluded(lower) || isExcluded(normalized)) {
        return false;
      }

      // Delegate to Ollama's heuristic with raw name first (covers patterns
      // that contain hyphens, e.g. "command-r"), then with the normalized
      // name (covers LM Studio IDs like "Meta-Llama-3.1-8B" → "llama3.1").
      const ollamaFn = PROVIDER_TOOL_SUPPORT["ollama"];
      return ollamaFn(model) || ollamaFn(normalized);
    },
    sambanova: (model) => {
      // https://docs.sambanova.ai/cloud/docs/capabilities/function-calling
      if (
        model.toLowerCase().startsWith("meta-llama-3") ||
        model.toLowerCase().includes("llama-4") ||
        model.toLowerCase().includes("deepseek") ||
        model.toLowerCase().includes("gpt") ||
        model.toLowerCase().includes("qwen")
      ) {
        return true;
      }

      return false;
    },
    inception: (model) => {
      const lower = model.toLowerCase();
      return lower.startsWith("mercury-2");
    },
    deepseek: (model) => {
      // https://api-docs.deepseek.com/quick_start/pricing
      // https://api-docs.deepseek.com/guides/function_calling
      const lower = model.toLowerCase();
      if (
        lower === "deepseek-reasoner" ||
        lower === "deepseek-chat" ||
        lower.startsWith("deepseek-coder")
      ) {
        return true;
      }

      return false;
    },
    watsonx: (model) => {
      if (model.toLowerCase().includes("guard")) {
        return false;
      }
      if (
        [
          "llama-3",
          "llama-4",
          "mistral",
          "codestral",
          "granite-3",
          "devstral",
        ].some((part) => model.toLowerCase().includes(part))
      ) {
        return true;
      }

      return false;
    },
    openrouter: (model) => {
      // https://openrouter.ai/models?fmt=cards&supported_parameters=tools

      // Specific free models that don't support tools
      // Fixes issue #6619 - moonshotai/kimi-k2:free causing 400 errors
      if (model.toLowerCase() === "moonshotai/kimi-k2:free") {
        return false;
      }

      const baseModel = model
        .toLowerCase()
        .replace(/:(free|extended|beta)$/, "");

      if (
        ["vision", "math", "guard", "mistrallite", "mistral-openorca"].some(
          (part) => baseModel.includes(part),
        )
      ) {
        return false;
      }

      const supportedPrefixes = [
        "openai/gpt-",
        "openai/codex",
        "anthropic/claude",
        "microsoft/phi-3",
        "google/gemini-flash-1.5",
        "google/gemini-2",
        "google/gemini-3",
        "google/gemma-4",
        "google/gemini-pro",
        "x-ai/grok",
        "qwen/qwen3",
        "qwen/qwen-",
        "cohere/command-r",
        "cohere/command-a",
        "ai21/jamba-1.6",
        "mistralai/mistral",
        "mistralai/ministral",
        "mistralai/codestral",
        "mistralai/mixtral",
        "mistral/ministral",
        "mistral/devstral",
        "mistralai/pixtral",
        "meta-llama/llama-3.3",
        "amazon/nova",
        "deepseek/deepseek-r1",
        "deepseek/deepseek-chat",
        "deepseek/deepseek-v3",
        "deepseek/deepseek-coder",
        "meta-llama/llama-4",
        "all-hands/openhands-lm-32b",
        "lgai-exaone/exaone",
        "moonshotai/kimi",
        "zai-org/glm",
      ];
      for (const prefix of supportedPrefixes) {
        if (baseModel.startsWith(prefix)) {
          return true;
        }
      }

      // OpenAI o-series (o1, o3, o4, ...)
      if (baseModel.match(/^openai\/o[1-9]/)) {
        return true;
      }

      const specificModels = [
        "qwen/qwq-32b",
        "qwen/qwen-2.5-72b-instruct",
        "meta-llama/llama-3.2-3b-instruct",
        "meta-llama/llama-3-8b-instruct",
        "meta-llama/llama-3-70b-instruct",
        "arcee-ai/caller-large",
        "nousresearch/hermes-3-llama-3.1-70b",
        "moonshotai/kimi-k2",
      ];
      for (const specificModel of specificModels) {
        if (baseModel === specificModel) {
          return true;
        }
      }

      const supportedContains = ["llama-3.1"];
      for (const contained of supportedContains) {
        if (baseModel.includes(contained)) {
          return true;
        }
      }

      return false;
    },
    clawrouter: (model) => {
      // ClawRouter routes to various providers, so we check common tool-supporting patterns
      const lower = model.toLowerCase();

      // blockrun/* models are routing aliases - assume tool support
      if (lower.startsWith("blockrun/")) {
        return true;
      }

      // Check for common tool-supporting model patterns
      const toolSupportingPatterns = [
        "claude",
        "sonnet",
        "opus",
        "haiku",
        "gemini",
        "command-r",
        "mistral",
        "mixtral",
        "llama-3.1",
        "llama-3.2",
        "llama-3.3",
        "llama-4",
        "qwen3",
        "qwen-2.5",
        "deepseek",
      ];

      return (
        toolSupportingPatterns.some((pattern) => lower.includes(pattern)) ||
        !!lower.match(/gpt-[4-9]/) ||
        !!lower.match(/\bo[1-9]\b/)
      );
    },
    fluence: (model) => {
      const normalized = model.toLowerCase().replace(/^~/, "");

      const excludedModels = new Set([
        "aion-labs/aion-rp-llama-3.1-8b",
        "google/gemini-omni-1.2-flash",
        "google/gemma-3-4b-it",
        "ibm-granite/granite-4.0-h-micro",
        "meta-llama/llama-3.2-3b-instruct",
        "mistralai/mistral-small-24b-instruct-2501",
        "mistralai/pixtral-large-2502",
        "perceptron/perceptron-mk1",
        "qwen/qwen-2.5-coder-32b-instruct",
        "qwen/qwen3-8b",
        "qwen/qwen3-235b-a22b",
        "qwen/qwen3-max",
        "rekaai/reka-flash-3",
      ]);

      if (excludedModels.has(normalized)) {
        return false;
      }

      if (
        [
          "llama-guard",
          "content-safety",
          "math",
          "mistrallite",
          "mistral-openorca",
          "-ocr",
          "-character",
          "-multi-agent",
        ].some((part) => normalized.includes(part))
      ) {
        return false;
      }

      const supportedPrefixes = [
        "aion-labs/aion-",
        "amazon/ergo-",
        "amazon/nova-",
        "anthropic/claude",
        "baidu/ernie",
        "bytedance-seed/seed-",
        "cohere/command-",
        "deepseek/deepseek",
        "elorian/glimpse",
        "fireworks/ember-",
        "google/gemini",
        "google/gemma-3-12b",
        "google/gemma-3-27b",
        "google/gemma-4",
        "ibm-granite/granite-",
        "inception/mercury-",
        "inclusionai/ling",
        "liquid/lfm-",
        "meituan/longcat-",
        "meta/muse-",
        "meta-llama/llama-3.1",
        "meta-llama/llama-3.3",
        "meta-llama/llama-4",
        "minimax/",
        "mistralai/mistral",
        "mistralai/ministral",
        "mistralai/codestral",
        "mistralai/devstral",
        "mistralai/voxtral",
        "moonshotai/kimi",
        "nvidia/nemotron",
        "openai/gpt-",
        "openai/codex",
        "particle-ai/particle-",
        "perceptron/perceptron-",
        "prism-ml/ternary-bonsai-",
        "qwen/qwen3",
        "qwen/qwen4",
        "qwen/qwen-",
        "radixark/daisyrose-",
        "reflection/beam-",
        "rekaai/reka-edge",
        "relace/relace-",
        "sakana/",
        "stepfun/step-",
        "subquadratic/subq-",
        "tencent/hy",
        "thinkingmachines/inkling",
        "upstage/solar-",
        "x-ai/grok",
        "xiaomi/mimo-",
        "z-ai/glm",
      ];

      if (supportedPrefixes.some((prefix) => normalized.startsWith(prefix))) {
        return true;
      }

      if (normalized.match(/^openai\/o[1-9]/)) {
        return true;
      }

      return false;
    },
    zAI: (model) => {
      const lower = model.toLowerCase();
      return !!lower.match(/^glm-[4-9]/);
    },
    moonshot: (model) => {
      // support moonshot models
      // https://platform.moonshot.ai/docs/pricing/chat#concepts
      if (
        model.toLowerCase().startsWith("kimi") &&
        model.toLowerCase() !== "kimi-thinking-preview"
      ) {
        return true;
      }

      if (model.toLowerCase().startsWith("moonshot")) {
        return true;
      }

      return false;
    },
    novita: (model) => {
      const lower = model.toLowerCase();

      // Exact match models
      const exactMatches = [
        "deepseek/deepseek-r1-0528",
        "deepseek/deepseek-r1-turbo",
        "deepseek/deepseek-v3-0324",
        "deepseek/deepseek-v3-turbo",
        "meta-llama/llama-3.3-70b-instruct",
        "qwen/qwen-2.5-72b-instruct",
        "zai-org/glm-4.5",
        "moonshotai/kimi-k2-instruct",
      ];

      if (exactMatches.includes(lower)) {
        return true;
      }

      // Prefix match models
      const prefixMatches = ["qwen/qwen3", "openai/gpt-oss"];

      for (const prefix of prefixMatches) {
        if (lower.startsWith(prefix)) {
          return true;
        }
      }

      return false;
    },
    ovhcloud: (model) => {
      const lower = model.toLowerCase();

      // Models that support tools according to OVHcloud AI Endpoints catalog
      const toolSupportingModels = [
        "llama-3.1-8b-instruct",
        "qwen3-32b",
        "qwen3-coder-30b-a3b-instruct",
        "meta-llama-3_3-70b-instruct",
        "deepseek-r1-distill-llama-70b",
        "mistral-small-3.2-24b-instruct-2506",
        "gpt-oss-120b",
        "mistral-nemo-instruct-2407",
        "gpt-oss-20b",
        "qwen2.5-coder-32b-instruct",
      ];

      if (toolSupportingModels.some((m) => lower === m)) {
        return true;
      }

      return false;
    },
  };

export function isRecommendedAgentModel(modelName: string): boolean {
  // AND behavior
  const recs: RegExp[][] = [
    [/o[134]/],
    [/deepseek/, /r1|reasoner/],
    [/gemini/, /2\.5/, /pro/],
    [/gemini/, /3\.1-pro|3-flash-preview/],
    [/gpt-[5-9]/],
    [/gpt-4\.1/],
    [/codex/],
    [/claude/, /sonnet/, /3\.7|3-7|(?<!\d)-[4-9]/],
    [/claude/, /opus/, /(?<!\d)-[4-9]/],
    [/grok-code/],
    [/grok-[4-9][\.-]\d/],
    [/claude/, /[4-9]-[5-9]/],
  ];
  for (const combo of recs) {
    if (combo.every((regex) => modelName.toLowerCase().match(regex))) {
      return true;
    }
  }
  return false;
}
export function modelSupportsNativeTools(modelDescription: ModelDescription) {
  if (modelDescription.capabilities?.tools !== undefined) {
    return modelDescription.capabilities.tools;
  }

  const providerSupport = PROVIDER_TOOL_SUPPORT[modelDescription.provider];
  if (!providerSupport) {
    return false;
  }
  return providerSupport(modelDescription.model) ?? false;
}
