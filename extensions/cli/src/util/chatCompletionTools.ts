// Modified in the "Continue非公式日本語版" fork (© Schwarzemona) - see FORK_CHANGES.md
import type {
  ChatCompletionFunctionTool,
  ChatCompletionTool,
} from "openai/resources/chat/completions.mjs";

type FunctionDefinition = ChatCompletionFunctionTool["function"];

export function isFunctionTool(
  tool: ChatCompletionTool,
): tool is ChatCompletionFunctionTool {
  return tool.type === "function";
}

export function getToolName(tool: ChatCompletionTool): string {
  return isFunctionTool(tool) ? tool.function.name : tool.custom.name;
}

export function getToolFunction(tool: ChatCompletionTool): FunctionDefinition {
  if (isFunctionTool(tool)) {
    return tool.function;
  }

  return {
    name: tool.custom.name,
    description: tool.custom.description,
  };
}
