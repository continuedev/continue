import React from "react";

import { UpdateServiceState } from "src/services/types.js";

import type { ChatHistoryItem } from "../../../../../core/index.js";
import { ConfigSelector } from "../ConfigSelector.js";
import type { NavigationScreen } from "../context/NavigationContext.js";
import { DiffViewer } from "../DiffViewer.js";
import { EditMessageSelector } from "../EditMessageSelector.js";
import type {
  ActivePermissionRequest,
  ActiveQuizQuestion,
} from "../hooks/useChat.types.js";
import { JobsSelector } from "../JobsSelector.js";
import { MCPSelector } from "../MCPSelector.js";
import { ModelSelector } from "../ModelSelector.js";
import { RewindScreen } from "../RewindScreen.js";
import type { ConfigOption, ModelOption } from "../types/selectorTypes.js";
import { UpdateSelector } from "../UpdateSelector.js";

import { ChatScreenContent } from "./ChatScreenContent.js";
import { LoopInbox } from "./LoopInbox.js";
import { SessionSelectorWithLoading } from "./SessionSelectorWithLoading.js";

interface ScreenContentProps {
  isScreenActive: (screen: NavigationScreen) => boolean;
  services: any;
  handleConfigSelect: (config: ConfigOption) => Promise<void>;
  handleModelSelect: (model: ModelOption) => Promise<void>;
  handleSessionSelect: (sessionId: string) => Promise<void>;
  handleExportSession: (sessionId: string) => Promise<void>;
  handleReload: () => Promise<void>;
  closeCurrentScreen: () => void;
  activePermissionRequest: ActivePermissionRequest | null;
  activeQuizQuestion: ActiveQuizQuestion | null;
  handleToolPermissionResponse: (
    requestId: string,
    approved: boolean,
    createPolicy?: boolean,
    stopStream?: boolean,
  ) => void;
  handleQuizAnswer: (requestId: string, answer: string) => void;
  handleUserMessage: (message: string, imageMap?: Map<string, Buffer>) => void;
  isWaitingForResponse: boolean;
  isCompacting: boolean;
  inputMode: boolean;
  handleInterrupt: () => void;
  /** Steer now; false when it did nothing (see useChat) */
  handleSteerNow?: () => boolean;
  handleFileAttached: (filePath: string, content: string) => void;
  isInputDisabled: boolean;
  wasInterrupted?: boolean;
  isRemoteMode: boolean;
  onImageInClipboardChange?: (hasImage: boolean) => void;
  diffContent?: string;
  chatHistory?: ChatHistoryItem[];
  handleEditMessage?: (messageIndex: number, newContent: string) => void;
  onShowEditSelector?: () => void;
  /** `/rewind` replaced the conversation */
  onRewindHistory?: (history: ChatHistoryItem[]) => void;
  /** `/rewind` finished; the summary to show */
  onRewindDone?: (summary: string) => void;
  sideQuestionVisible?: boolean;
  onDismissSideQuestion?: () => void;
}

/**
 * Only while an update replaces the process. Checking runs in the background
 * and must leave the input up: its key listener is what keeps Node running.
 */
export function hideScreenContent(state?: UpdateServiceState) {
  return (
    state?.isAutoUpdate &&
    (state?.status === "updating" || state?.status === "updated")
  );
}

export const ScreenContent: React.FC<ScreenContentProps> = ({
  isScreenActive,
  services,
  handleConfigSelect,
  handleModelSelect,
  handleSessionSelect,
  handleExportSession,
  handleReload: _handleReload,
  closeCurrentScreen,
  activePermissionRequest,
  activeQuizQuestion,
  handleToolPermissionResponse,
  handleQuizAnswer,
  handleUserMessage,
  isWaitingForResponse,
  isCompacting,
  inputMode,
  handleInterrupt,
  handleSteerNow,
  handleFileAttached,
  isInputDisabled,
  wasInterrupted = false,
  isRemoteMode,
  onImageInClipboardChange,
  diffContent,
  chatHistory = [],
  handleEditMessage,
  onShowEditSelector,
  onRewindHistory,
  onRewindDone,
  sideQuestionVisible,
  onDismissSideQuestion,
}) => {
  if (hideScreenContent(services.update)) {
    return null;
  }

  // Config selector
  if (isScreenActive("config")) {
    return (
      <ConfigSelector
        onSelect={handleConfigSelect}
        onCancel={closeCurrentScreen}
      />
    );
  }

  if (isScreenActive("mcp")) {
    return <MCPSelector onCancel={closeCurrentScreen} />;
  }

  if (isScreenActive("update")) {
    return <UpdateSelector onCancel={closeCurrentScreen} />;
  }

  // Model selector
  if (isScreenActive("model")) {
    return (
      <ModelSelector
        onSelect={handleModelSelect}
        onCancel={closeCurrentScreen}
      />
    );
  }

  // Session selector
  if (isScreenActive("session")) {
    return (
      <SessionSelectorWithLoading
        onSelect={handleSessionSelect}
        onExit={closeCurrentScreen}
      />
    );
  }

  // Export selector
  if (isScreenActive("export")) {
    return (
      <SessionSelectorWithLoading
        onSelect={handleExportSession}
        onExit={closeCurrentScreen}
      />
    );
  }

  // Loop mode's inbox
  if (isScreenActive("loop")) {
    return (
      <LoopInbox onClose={closeCurrentScreen} onStopNow={handleInterrupt} />
    );
  }

  // Jobs selector
  if (isScreenActive("jobs")) {
    return <JobsSelector onCancel={closeCurrentScreen} />;
  }

  // Diff viewer overlay
  if (isScreenActive("diff")) {
    return (
      <DiffViewer
        diffContent={diffContent || ""}
        onClose={closeCurrentScreen}
      />
    );
  }

  // Edit message selector
  if (isScreenActive("edit")) {
    return (
      <EditMessageSelector
        chatHistory={chatHistory}
        onEdit={(messageIndex, newContent) => {
          if (handleEditMessage) {
            handleEditMessage(messageIndex, newContent);
          }
          closeCurrentScreen();
        }}
        onExit={closeCurrentScreen}
      />
    );
  }

  // Checkpoint rewind picker
  if (isScreenActive("rewind")) {
    return (
      <RewindScreen
        chatHistory={chatHistory}
        busy={isWaitingForResponse || isCompacting}
        onHistory={(history) => onRewindHistory?.(history)}
        onDone={(summary) => {
          closeCurrentScreen();
          onRewindDone?.(summary);
        }}
        onExit={closeCurrentScreen}
      />
    );
  }

  // Chat screen with input area
  if (isScreenActive("chat")) {
    return (
      <ChatScreenContent
        activePermissionRequest={activePermissionRequest}
        activeQuizQuestion={activeQuizQuestion}
        handleToolPermissionResponse={handleToolPermissionResponse}
        handleQuizAnswer={handleQuizAnswer}
        handleUserMessage={handleUserMessage}
        isWaitingForResponse={isWaitingForResponse}
        isCompacting={isCompacting}
        inputMode={inputMode}
        handleInterrupt={handleInterrupt}
        handleSteerNow={handleSteerNow}
        assistant={services.config?.config || undefined}
        wasInterrupted={wasInterrupted}
        handleFileAttached={handleFileAttached}
        isInputDisabled={isInputDisabled}
        isRemoteMode={isRemoteMode}
        onImageInClipboardChange={onImageInClipboardChange}
        onShowEditSelector={onShowEditSelector}
        sideQuestionVisible={sideQuestionVisible}
        onDismissSideQuestion={onDismissSideQuestion}
      />
    );
  }

  return null;
};
