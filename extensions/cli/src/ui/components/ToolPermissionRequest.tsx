import { Box, Text, useInput } from "ink";
import React, { useState } from "react";

import { ToolArgRows } from "./ToolArgRows.js";

interface ToolPermissionRequestProps {
  toolName: string;
  toolArgs: any;
  requestId: string;
  onResponse: (requestId: string, approved: boolean) => void;
}

export const ToolPermissionRequest: React.FC<ToolPermissionRequestProps> = ({
  toolName,
  toolArgs,
  requestId,
  onResponse,
}) => {
  const [responded, setResponded] = useState(false);

  useInput((input) => {
    if (responded) return;

    if (input === "y" || input === "Y") {
      setResponded(true);
      onResponse(requestId, true);
    } else if (input === "n" || input === "N") {
      setResponded(true);
      onResponse(requestId, false);
    }
  });

  if (responded) {
    return null; // Component will be replaced by updated message
  }

  return (
    <Box flexDirection="column" marginBottom={1}>
      <Box>
        <Text color="yellow">⚠ </Text>
        <Text color="yellow" bold>
          Permission Required
        </Text>
      </Box>
      <Box marginLeft={2}>
        <Text wrap="wrap">
          Tool: <Text color="cyan">{toolName}</Text>
        </Text>
      </Box>
      <Box marginLeft={2} flexDirection="column">
        <ToolArgRows toolName={toolName} toolArgs={toolArgs} all />
      </Box>
      <Box marginLeft={2}>
        <Text wrap="wrap">
          Allow this tool call? (
          <Text color="green" bold>
            y
          </Text>
          /
          <Text color="red" bold>
            n
          </Text>
          )
        </Text>
      </Box>
    </Box>
  );
};
