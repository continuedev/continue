import { Box, Text } from "ink";
import React from "react";

import type { SideQuestionState } from "../../sideQuestion.js";

/**
 * The `/btw` answer: shown above the input, dismissed by the person, never
 * written to the conversation.
 */
export function SideQuestionNotice({
  side,
}: {
  side: SideQuestionState | null;
}) {
  if (!side) return null;

  const body =
    side.status === "error"
      ? (side.error ?? "The side question failed.")
      : side.answer || (side.status === "loading" ? "Answering…" : "");

  return (
    <Box flexDirection="column" paddingX={1} marginBottom={0}>
      {side.question ? (
        <Text dimColor>/btw {side.question}</Text>
      ) : (
        <Text dimColor>/btw</Text>
      )}
      <Text>{body}</Text>
      <Text dimColor>Esc to dismiss</Text>
    </Box>
  );
}
