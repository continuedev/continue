import { Tool, ToolCallState } from "core";
import { maskNamedForDisplay } from "core/tools/permissions/displayMask";
import Mustache from "mustache";
import { useMemo } from "react";
import { DecisionChip } from "./DecisionChip";
import { templateArgs } from "./templateArgs";
import { getStatusIntro } from "./utils";

interface ToolCallStatusMessageProps {
  tool: Tool | undefined;
  toolCallState: ToolCallState;
}

export interface ToolCallTitlePart {
  text: string;
  arg: boolean;
}

/** Private-use marks around an interpolated argument, stripped before display. */
const ARG_OPEN = "\uE000";
const ARG_CLOSE = "\uE001";

function markedArgs(args: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(args)) {
    // Keep booleans and 0 as they are: Mustache sections read truthiness, and
    // a marked "0" would look set.
    if (typeof value === "number" && value !== 0) {
      out[key] = `${ARG_OPEN}${value}${ARG_CLOSE}`;
    } else if (typeof value === "string" && value !== "") {
      out[key] = `${ARG_OPEN}${value}${ARG_CLOSE}`;
    } else {
      out[key] = value;
    }
  }
  return out;
}

function splitMarked(text: string): ToolCallTitlePart[] {
  const parts: ToolCallTitlePart[] = [];
  let i = 0;
  while (i < text.length) {
    const start = text.indexOf(ARG_OPEN, i);
    if (start === -1) {
      if (i < text.length) parts.push({ text: text.slice(i), arg: false });
      break;
    }
    if (start > i) parts.push({ text: text.slice(i, start), arg: false });
    const end = text.indexOf(ARG_CLOSE, start + ARG_OPEN.length);
    if (end === -1) {
      parts.push({ text: text.slice(start + ARG_OPEN.length), arg: true });
      break;
    }
    const value = text.slice(start + ARG_OPEN.length, end);
    if (value) parts.push({ text: value, arg: true });
    i = end + ARG_CLOSE.length;
  }
  return parts;
}

function collapseTitle(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function fallbackName(
  tool: Tool | undefined,
  toolCallState: ToolCallState,
): string {
  if (tool) return tool.displayTitle ?? tool.function.name;
  return toolCallState.toolCall.function?.name || "Agent tool use";
}

function titleMessage(
  tool: Tool | undefined,
  toolCallState: ToolCallState,
  shownArgs: Record<string, unknown>,
): string {
  const toolName = fallbackName(tool, toolCallState);
  if (!tool) {
    return toolName === "Agent tool use" ? toolName : `use ${toolName}`;
  }
  const defaultToolDescription = `${toolName} tool`;
  const futureMessage: string = tool.wouldLikeTo
    ? Mustache.render(tool.wouldLikeTo, shownArgs)
    : `use the ${defaultToolDescription}`;

  if (
    toolCallState.status === "done" ||
    (tool.isInstant && toolCallState.status === "calling")
  ) {
    return tool.hasAlready
      ? Mustache.render(tool.hasAlready, shownArgs)
      : `used the ${defaultToolDescription}`;
  }
  switch (toolCallState.status) {
    case "generating":
    case "generated":
    case "canceled":
    case "errored":
      return futureMessage;
    case "calling":
      return tool.isCurrently
        ? Mustache.render(tool.isCurrently, shownArgs)
        : `calling the ${defaultToolDescription}`;
    default:
      return defaultToolDescription;
  }
}

function unmarkedArgs(toolCallState: ToolCallState): Record<string, unknown> {
  // Flags sent as "true"/"false" strings read as the tool reads them.
  // While arguments stream, an open quote hides from there to the end.
  return templateArgs(
    maskNamedForDisplay(toolCallState.parsedArgs, "", {
      open: toolCallState.status === "generating",
    }),
  );
}

/** The sentence a tool card shows, from the tool's wording and the masked arguments. */
export function toolCallTitle(
  tool: Tool | undefined,
  toolCallState: ToolCallState,
): string {
  return collapseTitle(
    toolCallTitleParts(tool, toolCallState)
      .map((part) => part.text)
      .join(""),
  );
}

/** The same sentence, split so argument values can be drawn in code type. */
export function toolCallTitleParts(
  tool: Tool | undefined,
  toolCallState: ToolCallState,
): ToolCallTitlePart[] {
  const shownArgs = unmarkedArgs(toolCallState);
  const intro = getStatusIntro(toolCallState.status, tool?.isInstant);
  const message = titleMessage(tool, toolCallState, markedArgs(shownArgs));
  const marked = collapseTitle(`Continuous ${intro} ${message}`);
  return splitMarked(marked);
}

export function ToolCallStatusMessage({
  tool,
  toolCallState,
}: ToolCallStatusMessageProps) {
  // The title is built from the arguments: a URL or a name in them can carry a
  // credential, so it is rendered from the masked copy
  const parts = useMemo(
    () => toolCallTitleParts(tool, toolCallState),
    [tool, toolCallState],
  );

  return (
    <>
      <div
        className="line-clamp-4 min-w-0 break-words text-description"
        data-testid="tool-call-title"
      >
        {parts.map((part, index) =>
          part.arg ? (
            <code
              key={index}
              className="font-mono text-foreground"
              data-testid="tool-call-title-arg"
            >
              {part.text}
            </code>
          ) : (
            <span key={index}>{part.text}</span>
          ),
        )}
      </div>
      <DecisionChip decision={toolCallState.decision} />
    </>
  );
}
