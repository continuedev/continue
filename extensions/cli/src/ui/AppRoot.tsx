// Modified in the "Continue非公式日本語版" fork (© Schwarzemona) - see FORK_CHANGES.md
import type { Session } from "core/index.js";
import React from "react";

import { NavigationProvider } from "./context/NavigationContext.js";
import { TUIChat } from "./TUIChat.js";

interface AppRootProps {
  remoteUrl?: string;
  configPath?: string;
  initialPrompt?: string;
  initialSession?: Session;
  isServeMode?: boolean;
  onStreamStart?: (controller: AbortController) => void;
  onStreamEnd?: (controller: AbortController) => void;
  resume?: boolean;
  fork?: string;
  additionalRules?: string[];
  additionalPrompts?: string[];
}

/**
 * Root component that wraps TUIChat with all necessary providers
 * This is the main entry point for the UI application
 */
export const AppRoot: React.FC<AppRootProps> = (props) => {
  return (
    <NavigationProvider>
      <TUIChat {...props} />
    </NavigationProvider>
  );
};
