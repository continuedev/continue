import {
  coerceToSchema,
  repairNote,
  type RepairNote,
} from "@continuedev/openai-adapters";

import { ToolCallDelta } from "..";

export function safeParseToolCallArgs(
  toolCall: ToolCallDelta,
): Record<string, any> {
  const args = toolCall.function?.arguments;

  if (
    args &&
    typeof args === "object" &&
    !Array.isArray(args) &&
    Object.keys(args).length > 0
  ) {
    return args;
  }

  try {
    return JSON.parse(toolCall.function?.arguments?.trim() || "{}");
  } catch (e) {
    //console.error(
    //  `Failed to parse tool call arguments:\nTool call: ${toolCall.function?.name + " " + toolCall.id}\nArgs:${toolCall.function?.arguments}\n`,
    //);
    return {};
  }
}

/**
 * Coerce parsed args to match the tool's input schema types.
 * JSON.parse() deeply parses all values, so string-typed parameters
 * that contain valid JSON (e.g. file content for a .json file) get
 * converted to objects. This checks the schema and re-stringifies
 * any values that should be strings.
 */
export function coerceArgsToSchema(
  args: Record<string, any>,
  schema?: Record<string, any>,
): Record<string, any> {
  if (!schema?.properties) {
    return args;
  }

  const coerced = { ...args };
  for (const [key, value] of Object.entries(coerced)) {
    const propSchema = schema.properties[key];
    if (!propSchema) {
      continue;
    }

    if (
      propSchema.type === "string" &&
      typeof value === "object" &&
      value !== null
    ) {
      try {
        coerced[key] = JSON.stringify(value);
      } catch {
        // leave as-is if stringify fails
      }
    }
  }

  return coerced;
}

/**
 * A string where the schema declares an array, boolean, number or object is
 * read as the value it spells (`"true"`, `"10"`, `"[...]"`), by the rule that
 * calls recovered from text already follow. A parameter that may be a string
 * is never changed, and a string that spells no such value is left as it is,
 * for the tool to refuse. Each change is listed in `repairs`.
 */
export function coerceStringArgsToSchema(
  args: Record<string, any>,
  schema?: Record<string, any>,
): { args: Record<string, any>; repairs: RepairNote[] } {
  const repairs: RepairNote[] = [];
  if (
    !args ||
    typeof args !== "object" ||
    Array.isArray(args) ||
    !schema?.properties
  ) {
    return { args, repairs };
  }

  const coerced = { ...args };
  for (const [key, value] of Object.entries(args)) {
    if (typeof value !== "string") {
      continue;
    }
    const fit = coerceToSchema(value, schema.properties[key]?.type);
    if (fit?.repaired) {
      coerced[key] = fit.value;
      repairs.push(repairNote(key, value, fit.value));
    }
  }

  return repairs.length > 0 ? { args: coerced, repairs } : { args, repairs };
}

/**
 * A call's arguments as the tool will be given them: strings read as the
 * declared type, and an object or list sent where the schema declares a
 * string turned into its JSON text. The permission check is given this, so it
 * judges what runs.
 */
export function readArgsForTool(
  args: Record<string, any>,
  schema?: Record<string, any>,
): { args: Record<string, any>; repairs: RepairNote[] } {
  const read = coerceStringArgsToSchema(args, schema);
  const coerced = coerceArgsToSchema(read.args, schema);
  const repairs = [...read.repairs];
  for (const [key, value] of Object.entries(read.args ?? {})) {
    if (coerced[key] === value) continue;
    repairs.push(repairNote(key, coerced[key], coerced[key]));
  }
  return repairs.length > read.repairs.length
    ? { args: coerced, repairs }
    : read;
}

export function getStringArg(
  args: any,
  argName: string,
  allowEmpty = false,
): string {
  if (!args || !(argName in args)) {
    throw new Error(
      `\`${argName}\` argument is required${allowEmpty ? "" : " and must not be empty or whitespace-only"}. (type string)`,
    );
  }

  let value = args[argName];

  // Handle case where JSON was parsed into an object by the tool call parser.
  // If the arguments to the tool call are valid JSON (e.g. the model attempts to create a .json file)
  // the earlier call to JSON.parse() will have deeply parsed the returned arguments.
  // If that has happened, convert back to string.
  if (typeof value === "object" && value !== null) {
    try {
      value = JSON.stringify(value);
      return value;
    } catch (e) {
      //Swallow this, because it might be fine later.
    }
  }

  if (typeof value !== "string") {
    throw new Error(
      `\`${argName}\` argument is required${allowEmpty ? "" : " and must not be empty or whitespace-only"}. (type string)`,
    );
  }

  if (!allowEmpty && !value.trim()) {
    throw new Error(`Argument ${argName} must not be empty or whitespace-only`);
  }

  return value;
}

export function getOptionalStringArg(
  args: any,
  argName: string,
  allowEmpty = false,
) {
  if (typeof args?.[argName] === "undefined") {
    return undefined;
  }
  return getStringArg(args, argName, allowEmpty);
}

export function getNumberArg(args: any, argName: string): number {
  if (!args || !(argName in args)) {
    throw new Error(`Argument \`${argName}\` is required (type number)`);
  }
  const value = args[argName];
  if (typeof value === "string") {
    const parsed = parseInt(value, 10);
    if (isNaN(parsed)) {
      throw new Error(`Argument \`${argName}\` must be a valid number`);
    }
    return parsed;
  }
  if (typeof value !== "number" || isNaN(value)) {
    throw new Error(`Argument \`${argName}\` must be a valid number`);
  }
  return Math.floor(value); // Ensure integer for line numbers (supports negative numbers)
}

export function getBooleanArg(args: any, argName: string, required = false) {
  if (!args || !(argName in args)) {
    if (required) {
      throw new Error(`Argument \`${argName}\` is required (type boolean)`);
    } else {
      return undefined;
    }
  }
  if (typeof args[argName] === "string") {
    if (args[argName].toLowerCase() === "false") {
      return false;
    }
    if (args[argName].toLowerCase() === "true") {
      return true;
    }
  }
  if (typeof args[argName] !== "boolean") {
    throw new Error(`Argument \`${argName}\` must be a boolean true or false`);
  }
  return args[argName];
}
