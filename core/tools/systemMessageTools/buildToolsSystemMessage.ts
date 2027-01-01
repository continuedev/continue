// Modified in the "Continue非公式日本語版" fork (© Schwarzemona) - see FORK_CHANGES.md
import type { Tool } from "../..";
import { closeTag } from "./systemToolUtils";
import type { SystemMessageToolsFramework } from "./types";

export const TOOL_INSTRUCTIONS_TAG = "<tool_use_instructions>";

export const generateToolsSystemMessage = (
  tools: Tool[],
  framework: SystemMessageToolsFramework,
): string => {
  if (tools.length === 0) {
    return "";
  }
  const withPredefinedMessage = tools.filter(
    (tool) => !!tool.systemMessageDescription,
  );

  const withDynamicMessage = tools.filter(
    (tool) => !tool.systemMessageDescription,
  );

  const instructions: string[] = [];
  instructions.push(TOOL_INSTRUCTIONS_TAG);
  instructions.push(framework.systemMessagePrefix);

  if (withPredefinedMessage.length > 0) {
    instructions.push(`\n以下のツールが使用できます:`);
    for (const tool of withPredefinedMessage) {
      // filter で systemMessageDescription の non-null は型へ残らないため、
      // ローカル参照でガードする。
      const description = tool.systemMessageDescription;
      if (!description) {
        continue;
      }
      const definition = framework.createSystemMessageExampleCall(
        tool.function.name,
        description.prefix,
        description.exampleArgs,
      );
      instructions.push(`\n${definition}`);
    }
  }

  if (withDynamicMessage.length > 0) {
    instructions.push(
      `\nまた、以下の追加のツール定義は、同じ構文で呼び出せる他のツールを示しています:`,
    );

    for (const tool of withDynamicMessage) {
      try {
        const definition = framework.toolToSystemToolDefinition(tool);
        instructions.push(`\n${definition}`);
      } catch (_e) {
        console.error(
          "Failed to convert tool to system message tool:\n" +
            JSON.stringify(tool),
        );
      }
    }

    instructions.push(`\nたとえば、このツール定義:\n`);
    instructions.push(framework.exampleDynamicToolDefinition);
    instructions.push("\nこれは次のように呼び出せます:\n");
    instructions.push(framework.exampleDynamicToolCall);
  }

  instructions.push("\n" + framework.systemMessageSuffix);

  instructions.push(closeTag(TOOL_INSTRUCTIONS_TAG));
  return instructions.join("\n");
};

export function addSystemMessageToolsToSystemMessage(
  framework: SystemMessageToolsFramework,
  baseSystemMessage: string,
  systemMessageTools: Tool[],
): string {
  let systemMessage = baseSystemMessage;
  if (systemMessageTools.length > 0) {
    const toolsSystemMessage = generateToolsSystemMessage(
      systemMessageTools,
      framework,
    );
    systemMessage += `\n\n${toolsSystemMessage}`;
  }

  return systemMessage;
}
