// Modified in the "Continue非公式日本語版" fork (© Schwarzemona) - see FORK_CHANGES.md
import { Box, Text } from "ink";
import React from "react";

import { t } from "../../i18n.js";
import { LoadingAnimation } from "../LoadingAnimation.js";
import { Timer } from "../Timer.js";

interface ActionStatusProps {
  visible: boolean;
  startTime: number;
  message: string;
  showSpinner?: boolean;
  color?: string;
  loadingColor?: string;
  additionalHint?: string;
}

const ActionStatus: React.FC<ActionStatusProps> = ({
  visible,
  startTime,
  message,
  showSpinner = false,
  color = "dim",
  loadingColor = "green",
  additionalHint,
}) => {
  if (!visible) return null;

  return (
    <Box paddingX={1} flexDirection="row" gap={1}>
      {showSpinner && <LoadingAnimation color={loadingColor} visible={true} />}
      <Text color={color}>{message}</Text>
      <Text color="dim">(</Text>
      <Timer startTime={startTime} />
      <Text color="dim">{t("esc to interrupt", "esc で中断")}</Text>
      {additionalHint && <Text color="dim">• {additionalHint}</Text>}
      <Text color="dim">)</Text>
    </Box>
  );
};

export { ActionStatus };
