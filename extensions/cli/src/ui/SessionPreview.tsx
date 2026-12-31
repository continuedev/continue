// Modified in the "Continue非公式日本語版" fork (© Schwarzemona) - see FORK_CHANGES.md
import type { ChatHistoryItem } from "core/index.js";
import { Box, Text } from "ink";
import React, { useMemo } from "react";

import { t } from "../i18n.js";

import { useTerminalSize } from "./hooks/useTerminalSize.js";
import { defaultBoxStyles } from "./styles.js";

interface SessionPreviewProps {
  chatHistory: ChatHistoryItem[];
  sessionTitle: string;
  /** 表示するメッセージ数の上限。未指定時はターミナル高さから算出する。 */
  maxMessages?: number;
}

function formatMessageContent(content: any): string {
  if (typeof content === "string") {
    return content;
  } else if (Array.isArray(content)) {
    // For array content, find the first text part
    const textPart = content.find((part: any) => part.type === "text");
    return textPart && "text" in textPart
      ? textPart.text
      : t("(multimodal message)", "(マルチモーダルメッセージ)");
  }
  return t("(unknown content type)", "(不明なコンテンツ種別)");
}

export function SessionPreview({
  chatHistory,
  sessionTitle,
  maxMessages: maxMessagesProp,
}: SessionPreviewProps) {
  const { rows: terminalHeight } = useTerminalSize();

  // Filter and format messages for preview
  const previewMessages = useMemo(() => {
    return chatHistory
      .filter((item) => {
        // Skip system messages
        if (item.message.role === "system") return false;

        // Skip thinking (reasoning) messages - internal reasoning, not conversation content
        if (item.message.role === "thinking") return false;

        // Skip empty assistant messages
        if (item.message.role === "assistant") {
          const content = formatMessageContent(item.message.content);
          if (!content || content.trim() === "") return false;
        }

        return true;
      })
      .map((item) => ({
        role: item.message.role,
        content: formatMessageContent(item.message.content),
      }));
  }, [chatHistory]);

  // Budget the preview to the same height as SessionSelector (see there):
  // terminal rows minus surrounding chrome. Each message is exactly 3
  // lines (label + single-line content + margin), so the panel can
  // never grow taller than the list next to it.
  const maxMessages = useMemo(() => {
    if (maxMessagesProp !== undefined) {
      return Math.max(1, maxMessagesProp);
    }
    const budget = Math.max(12, terminalHeight - 8);
    // border 2 + padding 2 + title 1 + blank 1 + "more" line 1 = 7
    return Math.max(1, Math.floor((budget - 7) / 3));
  }, [maxMessagesProp, terminalHeight]);

  if (previewMessages.length === 0) {
    return (
      <Box {...defaultBoxStyles("blue")} flexDirection="column" width="100%">
        <Text color="blue" bold>
          {t("Preview", "プレビュー")}
        </Text>
        <Text color="gray">{t("(no messages)", "(メッセージなし)")}</Text>
      </Box>
    );
  }

  return (
    <Box {...defaultBoxStyles("blue")} flexDirection="column" width="100%">
      <Text color="blue" bold wrap="truncate-end">
        {sessionTitle}
      </Text>
      <Text> </Text>
      {previewMessages.slice(0, maxMessages).map((msg, index) => {
        const roleColor = msg.role === "user" ? "green" : "cyan";
        const roleLabel =
          msg.role === "user"
            ? t("You", "あなた")
            : t("Assistant", "アシスタント");
        // Preview is height-budgeted, so keep every message to one line:
        // first line only, truncated. (Multi-line content used to wrap
        // into many rows and push the selector's header off-screen.)
        const firstLine = msg.content.split("\n")[0] ?? "";
        const truncatedContent =
          firstLine.length > 120
            ? firstLine.substring(0, 120) + "..."
            : firstLine;

        return (
          <Box key={index} flexDirection="column" marginBottom={1}>
            <Text color={roleColor} bold>
              {roleLabel}:
            </Text>
            <Text wrap="truncate-end">{truncatedContent}</Text>
          </Box>
        );
      })}
      {previewMessages.length > maxMessages && (
        <Text color="gray" italic>
          {t(
            `... and ${previewMessages.length - maxMessages} more messages`,
            `... ほか ${previewMessages.length - maxMessages} 件のメッセージ`,
          )}
        </Text>
      )}
    </Box>
  );
}
