import type { AssistantUnrolled as AssistantConfig } from "@continuedev/config-yaml";
import { Box } from "ink";
import React from "react";

import type {
  ActivePermissionRequest,
  ActiveQuizQuestion,
} from "../hooks/useChat.types.js";
import { UserInput } from "../UserInput.js";

import { loopFrameInfo } from "./loopFrame.js";
import { LoopStrip, useLoopState } from "./LoopInbox.js";
import { QuizPrompt } from "./QuizPrompt.js";
import { TaskProgressStrip } from "./TaskProgressStrip.js";
import { ToolPermissionSelector } from "./ToolPermissionSelector.js";

interface ChatScreenContentProps {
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
  handleSteerNow?: () => boolean;
  assistant?: AssistantConfig;
  wasInterrupted: boolean;
  handleFileAttached: (filePath: string, content: string) => void;
  isInputDisabled: boolean;
  isRemoteMode: boolean;
  onImageInClipboardChange?: (hasImage: boolean) => void;
  onShowEditSelector?: () => void;
  sideQuestionVisible?: boolean;
  onDismissSideQuestion?: () => void;
}

export const ChatScreenContent: React.FC<ChatScreenContentProps> = ({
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
  assistant,
  wasInterrupted,
  handleFileAttached,
  isInputDisabled,
  isRemoteMode,
  onImageInClipboardChange,
  onShowEditSelector,
  sideQuestionVisible,
  onDismissSideQuestion,
}) => {
  const loop = useLoopState();
  if (activeQuizQuestion) {
    return (
      <QuizPrompt
        question={activeQuizQuestion.question.question}
        options={activeQuizQuestion.question.options}
        defaultAnswer={activeQuizQuestion.question.defaultAnswer}
        requestId={activeQuizQuestion.requestId}
        onAnswer={handleQuizAnswer}
      />
    );
  }

  if (activePermissionRequest) {
    return (
      <ToolPermissionSelector
        toolName={activePermissionRequest.toolName}
        toolArgs={activePermissionRequest.toolArgs}
        requestId={activePermissionRequest.requestId}
        toolCallPreview={activePermissionRequest.toolCallPreview}
        hasDynamicEvaluation={activePermissionRequest.hasDynamicEvaluation}
        why={activePermissionRequest.why}
        onResponse={handleToolPermissionResponse}
      />
    );
  }

  const input = (
    <UserInput
      onSubmit={handleUserMessage}
      isWaitingForResponse={isWaitingForResponse}
      isCompacting={isCompacting}
      inputMode={inputMode}
      onInterrupt={handleInterrupt}
      onSteerNow={handleSteerNow}
      assistant={assistant}
      wasInterrupted={wasInterrupted}
      onFileAttached={handleFileAttached}
      disabled={isInputDisabled}
      isRemoteMode={isRemoteMode}
      onImageInClipboardChange={onImageInClipboardChange}
      onShowEditSelector={onShowEditSelector}
      loopFrame={loop ? loopFrameInfo(loop) : undefined}
      sideQuestionVisible={sideQuestionVisible}
      onDismissSideQuestion={onDismissSideQuestion}
    />
  );

  // A remote session's list is not in this process.
  if (isRemoteMode) {
    return input;
  }
  return (
    <Box flexDirection="column">
      {/* A loop shows its checklist; otherwise the one-line task strip */}
      {loop ? <LoopStrip /> : <TaskProgressStrip />}
      {input}
    </Box>
  );
};
