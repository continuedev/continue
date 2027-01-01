// Modified in the "Continue非公式日本語版" fork (© Schwarzemona) - see FORK_CHANGES.md
import type { Tool, ToolCallState } from "core";
import Mustache from "mustache";

interface ToolCallStatusMessageProps {
  tool: Tool | undefined;
  toolCallState: ToolCallState;
}

// Mustache の {{{ }}} プレースホルダを抽出する
const PLACEHOLDER_PATTERN = /\{\{\{\s*([\w.]+)\s*\}\}\}/g;

export function ToolCallStatusMessage({
  tool,
  toolCallState,
}: ToolCallStatusMessageProps) {
  if (!tool) return "ツールを使用";

  const toolName = tool.displayTitle ?? tool.function.name;
  const defaultToolDescription = `${toolName}ツール`;
  const parsedArgs = toolCallState.parsedArgs ?? {};

  const futureMessage: string = tool.wouldLikeTo
    ? Mustache.render(tool.wouldLikeTo, parsedArgs)
    : `${defaultToolDescription}を使用`;
  // TODO go back and replace arg string values and tool names with <code> tags
  // to make them more readable

  // 完了系の文言は未解決のプレースホルダを残すと「の読み込みに失敗」のように
  // 不自然な読み取りになるため、解決できない場合はツール名由来の文言へ倒す
  function renderOrFallback(
    template: string | undefined,
    fallback: string,
  ): string {
    if (!template) return fallback;
    for (const match of template.matchAll(PLACEHOLDER_PATTERN)) {
      const value = parsedArgs[match[1]];
      if (value === undefined || value === null) return fallback;
    }
    return Mustache.render(template, parsedArgs);
  }

  let message: string;

  switch (toolCallState.status) {
    case "generating":
    case "generated":
      message = futureMessage;
      break;
    case "calling":
      message = tool.isCurrently
        ? Mustache.render(tool.isCurrently, parsedArgs)
        : `${defaultToolDescription}を呼び出し中`;
      break;
    case "done":
      message = renderOrFallback(
        tool.hasAlready,
        `${defaultToolDescription}の実行に成功`,
      );
      break;
    case "errored":
      message = renderOrFallback(
        tool.hasFailed,
        `${defaultToolDescription}の実行に失敗`,
      );
      break;
    case "canceled":
      message = renderOrFallback(
        tool.hasCanceled,
        `${defaultToolDescription}を中止しました`,
      );
      break;
    default:
      message = defaultToolDescription;
  }

  return (
    <div
      className="text-description line-clamp-4 min-w-0 wrap-break-word"
      data-testid="tool-call-title"
    >
      {message}
    </div>
  );
}
