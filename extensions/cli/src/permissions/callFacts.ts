import { changedLineCount } from "core/tools/permissions/askProtections.js";
import { processedPathArgs } from "core/tools/permissions/realPath.js";

// What the engine is told about one CLI call, worked out from its arguments.

/**
 * Lines of text a CLI write sends, for `ask-large-change`. The CLI names Write's
 * text `content`, and toCoreCall passes only the path of Edit and MultiEdit.
 */
export function sentLinesOf(
  cliToolName: string,
  args: Record<string, unknown>,
): number | undefined {
  switch (cliToolName) {
    case "Write":
      return changedLineCount("single_find_and_replace", {
        new_string: args.content,
      });
    case "Edit":
      return changedLineCount("single_find_and_replace", args);
    case "MultiEdit":
      return changedLineCount("multi_edit", args);
    default:
      return undefined;
  }
}

/** The MCP tool's declared schema, where the engine reads it (`function.parameters`). */
export function schemaOf(
  name: string,
  parameters: Record<string, unknown> | undefined,
) {
  return parameters ? { function: { name, parameters } } : {};
}

export function pathArgsFor(
  isMcp: boolean,
  toolName: string,
  parsedArgs: Record<string, unknown>,
  cwd: string | undefined,
) {
  return isMcp
    ? undefined
    : processedPathArgs(toolName, parsedArgs, cwd ?? process.cwd());
}
