// Modified in the "Continue非公式日本語版" fork (© Schwarzemona) - see FORK_CHANGES.md
import type { ToolOverrideConfig } from "@continuedev/config-yaml";
import type { ChatCompletionTool } from "openai/resources.mjs";

import { getToolName, isFunctionTool } from "../util/chatCompletionTools.js";

/**
 * Applies tool prompt overrides from YAML config to CLI tools.
 * Supports description changes and disabling tools.
 */
export function applyChatCompletionToolOverrides(
  tools: ChatCompletionTool[],
  overrides: Record<string, ToolOverrideConfig> | undefined,
): ChatCompletionTool[] {
  if (!overrides) {
    return tools;
  }

  return tools
    .filter((tool) => !overrides[getToolName(tool)]?.disabled)
    .map((tool) => {
      const override = overrides[getToolName(tool)];
      if (!override?.description) {
        return tool;
      }

      if (isFunctionTool(tool)) {
        return {
          ...tool,
          function: {
            ...tool.function,
            description: override.description,
          },
        };
      }

      return {
        ...tool,
        custom: {
          ...tool.custom,
          description: override.description,
        },
      };
    });
}
