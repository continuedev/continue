import { Box, Text } from "ink";
import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

import { ToolPermissionServiceState } from "src/services/ToolPermissionService.js";

import { useServices } from "../hooks/useService.js";
import { setCountdownAvailable } from "../permissions/askCountdown.js";
import { modelLoadProblem } from "../services/modelLoadProblem.js";
import {
  AuthServiceState,
  ConfigServiceState,
  MCPServiceState,
  ModelServiceState,
  UpdateServiceState,
} from "../services/types.js";
import { getSessionUsage } from "../session.js";
import { bashToolEvents } from "../util/cli.js";
import { logger } from "../util/logger.js";
import { statusCost } from "../util/sessionCost.js";

import { turnTools as turnToolsOf, type Approval } from "./activityStatus.js";
import { ActionStatus } from "./components/ActionStatus.js";
import { ActivityLine } from "./components/ActivityLine.js";
import { BottomStatusBar } from "./components/BottomStatusBar.js";
import { CurrentActionLine } from "./components/CurrentActionLine.js";
import { ResourceDebugBar } from "./components/ResourceDebugBar.js";
import { ScreenContent } from "./components/ScreenContent.js";
import { SideQuestionNotice } from "./components/SideQuestionNotice.js";
import { StaticChatContent } from "./components/StaticChatContent.js";
import { LiveThinking } from "./components/ThinkingBlock.js";
import { ToolArgumentsPanel } from "./components/ToolArgumentsPanel.js";
import { useNavigation } from "./context/NavigationContext.js";
import { useApprovalClock } from "./hooks/useApprovalClock.js";
import { useChat } from "./hooks/useChat.js";
import { useContextPercentage } from "./hooks/useContextPercentage.js";
import { useMessageRenderer } from "./hooks/useMessageRenderer.js";
import { useTerminalSize } from "./hooks/useTerminalSize.js";
import { useIntroMessage, useSelectors } from "./hooks/useTUIChatHooks.js";
import {
  getThinkingDisplay,
  subscribeThinkingDisplay,
} from "./thinkingDisplay.js";

interface TUIChatProps {
  // Remote mode props
  remoteUrl?: string;

  // Local mode props - now optional since we'll get them from services
  configPath?: string;
  initialPrompt?: string;
  resume?: boolean;
  fork?: string;
  additionalRules?: string[];
  additionalPrompts?: string[];
}

// Helper function to load and set session
async function loadAndSetSession(
  sessionId: string,
  closeCurrentScreen: () => void,
  setChatHistory: (history: any) => void,
  setShowIntroMessage: (show: boolean) => void,
) {
  try {
    // Close the session selector
    closeCurrentScreen();

    // Import session functions
    const { loadSessionById } = await import("../session.js");

    // Load the session
    const session = loadSessionById(sessionId);
    if (!session) {
      logger.error(`Session ${sessionId} could not be loaded.`);
      return;
    }

    // Set the session ID so future operations use this session
    process.env.CONTINUE_CLI_TEST_SESSION_ID = sessionId.replace(
      "continue-cli-",
      "",
    );

    // Set the chat history from the session
    setChatHistory(session.history);

    // Clear the intro message since we're now showing a resumed session
    setShowIntroMessage(false);
  } catch (error) {
    console.error("Error loading session:", error);
  }
}

// Custom hook to manage services
function useTUIChatServices(remoteUrl?: string) {
  const isRemoteMode = useMemo(() => !!remoteUrl, [remoteUrl]);

  const { services, allReady: allServicesReady } = useServices<{
    auth: AuthServiceState;
    config: ConfigServiceState;
    model: ModelServiceState;
    mcp: MCPServiceState;
    update: UpdateServiceState;
    toolPermissions: ToolPermissionServiceState;
  }>(["auth", "config", "model", "mcp", "update", "toolPermissions"]);

  return { services, allServicesReady, isRemoteMode };
}

// Organization names are no longer available (Hub integration removed)
function useOrganizationName(_organizationId?: string): string | undefined {
  const organizationName = undefined;

  return organizationName;
}

// Custom hook for chat handlers
function useChatHandlers(
  setShowIntroMessage: (show: boolean) => void,
  setStaticRefreshTrigger: React.Dispatch<React.SetStateAction<number>>,
) {
  // Temporary refs to avoid circular dependency
  const resetChatHistoryRef = useRef<(() => void) | null>(null);

  // Handle clearing chat and resetting intro message
  const handleClear = useCallback(() => {
    setShowIntroMessage(true);
    // Trigger static content refresh by incrementing the trigger
    setStaticRefreshTrigger((prev) => prev + 1);
  }, [setShowIntroMessage, setStaticRefreshTrigger]);

  // Service reload handlers - these will trigger reactive updates
  const handleReload = useCallback(async () => {
    // Services will automatically update the UI when they reload
    // We just need to reset chat history, intro message, and clear the screen
    if (resetChatHistoryRef.current) {
      resetChatHistoryRef.current();
    }
    setShowIntroMessage(false);
    process.stdout.write("\x1b[2J\x1b[H");
  }, [setShowIntroMessage]);

  return {
    handleClear,
    handleReload,
    resetChatHistoryRef,
  };
}

/* eslint-disable complexity -- ESLint >=9.34 reports this rule at the arrow, not the declaration line */
const TUIChat: React.FC<TUIChatProps> = ({
  remoteUrl,
  configPath,
  initialPrompt,
  resume,
  fork,
  additionalRules,
  additionalPrompts,
}) => {
  // Use custom hook for services
  const { services, allServicesReady, isRemoteMode } =
    useTUIChatServices(remoteUrl);

  // Use navigation context
  const {
    state: navState,
    navigateTo,
    closeCurrentScreen,
    isScreenActive,
  } = useNavigation();

  // Use intro message hook
  const [showIntroMessage, setShowIntroMessage] = useIntroMessage(
    isRemoteMode,
    services,
    allServicesReady,
  );

  // State to trigger static content refresh for /clear command
  const [staticRefreshTrigger, setStaticRefreshTrigger] = useState(0);

  // Use chat handlers hook
  const { handleClear, handleReload, resetChatHistoryRef } = useChatHandlers(
    setShowIntroMessage,
    setStaticRefreshTrigger,
  );

  // State for diff content overlay
  const [diffContent, setDiffContent] = useState<string>("");

  // State for temporary status message
  const [statusMessage, setStatusMessage] = useState<string>("");

  // Handler to show diff overlay
  const handleShowDiff = useCallback(
    (content: string) => {
      setDiffContent(content);
      navigateTo("diff");
    },
    [navigateTo],
  );

  // Handler to show temporary status message
  const handleShowStatusMessage = useCallback((message: string) => {
    setStatusMessage(message);
    // Clear after 3 seconds
    setTimeout(() => {
      setStatusMessage("");
    }, 3000);
  }, []);

  // `/export --json --raw` (V13): the picker writes the session unscrubbed
  const exportRawRef = useRef(false);

  const {
    chatHistory,
    setChatHistory,
    isWaitingForResponse,
    isReadingReply,
    promptProgress,
    outputReading,
    activity,
    liveReasoning,
    responseStartTime,
    isCompacting,
    compactionStartTime,
    inputMode,
    activePermissionRequest,
    activeQuizQuestion,
    wasInterrupted,
    queuedMessages,
    queuePaused,
    queueSteerRequested,
    queueSelectedId,
    pendingMessage,
    sideQuestion,
    dismissSideQuestion,
    handleUserMessage,
    handleInterrupt,
    handleSteerNow,
    handleFileAttached,
    resetChatHistory,
    handleEditMessage,
    handleToolPermissionResponse,
    handleQuizAnswer,
  } = useChat({
    assistant: services.config?.config || undefined,
    model: services.model?.model || undefined,
    llmApi: services.model?.llmApi || undefined,
    initialPrompt,
    resume,
    fork,
    additionalRules,
    additionalPrompts,
    onShowConfigSelector: () => navigateTo("config"),
    onShowModelSelector: () => navigateTo("model"),
    onShowMCPSelector: () => navigateTo("mcp"),
    onShowUpdateSelector: () => navigateTo("update"),
    onShowSessionSelector: () => navigateTo("session"),
    onShowJobsSelector: () => navigateTo("jobs"),
    onShowLoopInbox: () => navigateTo("loop"),
    onShowExportSelector: (options) => {
      exportRawRef.current = !!options?.raw;
      navigateTo("export");
    },
    onShowRewindSelector: () => navigateTo("rewind"),
    onReload: handleReload,
    onClear: handleClear,
    onRefreshStatic: () => setStaticRefreshTrigger((prev) => prev + 1),
    // Remote mode configuration
    isRemoteMode,
    remoteUrl,
    onShowDiff: handleShowDiff,
    onShowStatusMessage: handleShowStatusMessage,
  });

  // Update ref after useChat returns
  useEffect(() => {
    resetChatHistoryRef.current = resetChatHistory;
  }, [resetChatHistory]);

  // This screen draws the decision timer's countdown, so a timer may run
  useEffect(() => {
    setCountdownAvailable(true);
    return () => setCountdownAvailable(false);
  }, []);

  // Memoize the chat history conversion to avoid expensive recalculation on every render

  // Calculate context percentage
  const contextData = useContextPercentage({
    chatHistory,
    model: services.model?.model || undefined,
  });

  // How reasoning shows (/thinking); a change redraws the transcript, whose
  // finished messages are otherwise never drawn again
  const thinkingDisplay = useSyncExternalStore(
    subscribeThinkingDisplay,
    getThinkingDisplay,
  );
  const shownThinkingDisplay = useRef(thinkingDisplay);
  useEffect(() => {
    if (shownThinkingDisplay.current === thinkingDisplay) return;
    shownThinkingDisplay.current = thinkingDisplay;
    setStaticRefreshTrigger((prev) => prev + 1);
  }, [thinkingDisplay]);

  const { renderMessage } = useMessageRenderer(thinkingDisplay);

  const { handleConfigSelect, handleModelSelect } = useSelectors(
    configPath,
    setChatHistory,
    handleClear,
    setStaticRefreshTrigger,
  );

  // Session selection handler
  const handleSessionSelect = useCallback(
    async (sessionId: string) => {
      await loadAndSetSession(
        sessionId,
        closeCurrentScreen,
        setChatHistory,
        setShowIntroMessage,
      );
    },
    [closeCurrentScreen, setChatHistory, setShowIntroMessage],
  );

  // Export session handler
  const handleExportSession = useCallback(
    async (sessionId: string) => {
      try {
        const { loadSessionById } = await import("../session.js");
        const { RAW_EXPORT_WARNING, maskedCountLine, sessionExportPayload } =
          await import("../export/exportCommand.js");
        const fs = await import("fs");
        const path = await import("path");

        const session = loadSessionById(sessionId);
        if (!session) {
          setChatHistory((prev) => [
            ...prev,
            {
              message: {
                role: "system",
                content: `Failed to export: Session ${sessionId} not found`,
              },
              contextItems: [],
            },
          ]);
          closeCurrentScreen();
          return;
        }

        // Scrubbed with the at-rest secret rules unless --raw (V13)
        const raw = exportRawRef.current;
        const { payload: exportPayload, masked } = sessionExportPayload(
          session,
          { raw },
        );

        const defaultPath = path.join(
          process.cwd(),
          `continue-session-${session.sessionId}.json`,
        );
        const jsonOutput = JSON.stringify(exportPayload, null, 2);
        fs.writeFileSync(defaultPath, jsonOutput, "utf-8");

        setChatHistory((prev) => [
          ...prev,
          {
            message: {
              role: "system",
              content: `Session exported to ${defaultPath}. ${raw ? RAW_EXPORT_WARNING : maskedCountLine(masked)}`,
            },
            contextItems: [],
          },
        ]);
        closeCurrentScreen();
      } catch (error: any) {
        setChatHistory((prev) => [
          ...prev,
          {
            message: {
              role: "system",
              content: `Failed to export session: ${error.message}`,
            },
            contextItems: [],
          },
        ]);
        closeCurrentScreen();
      }
    },
    [closeCurrentScreen, setChatHistory],
  );

  // Determine if input should be disabled
  // Allow input even when services are loading, but disable for UI overlays
  const isInputDisabled =
    navState.currentScreen !== "chat" ||
    !!activePermissionRequest ||
    !!activeQuizQuestion;

  // Check if verbose mode is enabled for resource debugging
  const isVerboseMode = useMemo(() => process.argv.includes("--verbose"), []);

  // State for image in clipboard status
  const [hasImageInClipboard, setHasImageInClipboard] = useState(false);

  // Fetch organization name based on auth state
  const organizationName = useOrganizationName(services.auth?.organizationId);

  // Track if a Bash tool is currently running via events
  const [isBashToolRunning, setIsBashToolRunning] = useState(false);

  useEffect(() => {
    const handleStarted = () => setIsBashToolRunning(true);
    const handleEnded = () => setIsBashToolRunning(false);

    bashToolEvents.on("started", handleStarted);
    bashToolEvents.on("ended", handleEnded);

    return () => {
      bashToolEvents.off("started", handleStarted);
      bashToolEvents.off("ended", handleEnded);
    };
  }, []);

  // What the spinner row says: the running tools, and a wait for the person
  const turnTools = useMemo(() => turnToolsOf(chatHistory), [chatHistory]);
  const waitingForPerson = !!activePermissionRequest || !!activeQuizQuestion;
  const approvalClock = useApprovalClock(waitingForPerson, responseStartTime);
  const { columns } = useTerminalSize();
  const approval: Approval | null = waitingForPerson
    ? {
        kind: activePermissionRequest ? "permission" : "question",
        toolName: activePermissionRequest?.toolName,
        since: approvalClock.since ?? Date.now(),
      }
    : null;

  return (
    <Box flexDirection="column" height="100%">
      {/* Chat history - takes up all available space above input */}
      <Box flexDirection="column" flexGrow={1} overflow="hidden">
        {/* Debug component - comment out when not needed */}
        {/* {!isRemoteMode && (
          <ServiceDebugger
            services={services}
            loading={servicesLoading}
            error={servicesError}
            allReady={allServicesReady}
            servicesLoading={servicesLoading}
            servicesError={servicesError}
          />
        )} */}

        {/* Chat content with intro message and messages in static container */}
        <StaticChatContent
          showIntroMessage={showIntroMessage && !isRemoteMode}
          config={services.config?.config || undefined}
          model={services.model?.model || undefined}
          loadError={modelLoadProblem()}
          mcpService={services.mcp?.mcpService || undefined}
          organizationName={organizationName}
          chatHistory={chatHistory}
          queuedMessages={queuedMessages}
          queuePaused={queuePaused}
          queueSteerRequested={queueSteerRequested}
          queueSelectedId={queueSelectedId}
          pendingMessage={pendingMessage}
          renderMessage={renderMessage}
          refreshTrigger={staticRefreshTrigger}
        />
      </Box>

      {/* Fixed bottom section */}
      <Box flexDirection="column" flexShrink={0}>
        {/* The reasoning of the reply now streaming */}
        {liveReasoning && thinkingDisplay !== "hide" && (
          <LiveThinking text={liveReasoning} />
        )}

        {/* Ctrl+O: the last tool call's arguments in full */}
        <ToolArgumentsPanel
          chatHistory={chatHistory}
          waiting={!!activePermissionRequest}
        />

        {/* Status. A remote turn never moves the local activity store */}
        {isRemoteMode ? (
          <ActionStatus
            visible={isWaitingForResponse && !!responseStartTime}
            startTime={responseStartTime || 0}
            message=""
            output={outputReading}
            showSpinner={true}
            additionalHint={
              isBashToolRunning ? "ctrl+b to background" : undefined
            }
          />
        ) : (
          <ActivityLine
            visible={isWaitingForResponse && !!responseStartTime}
            turnStart={responseStartTime || 0}
            store={activity}
            output={outputReading}
            running={turnTools.running}
            toolsNamedBelow={true}
            generated={turnTools.generated}
            done={turnTools.done}
            approval={approval}
            approvalMs={approvalClock.closedMs}
            recoveryHold={isReadingReply}
            promptProgress={promptProgress}
            columns={columns}
            extraHint={isBashToolRunning ? "ctrl+b to background" : undefined}
          />
        )}

        {/* Compaction Status */}
        <ActionStatus
          visible={isCompacting && !!compactionStartTime}
          startTime={compactionStartTime || 0}
          message="Compacting history"
          showSpinner={true}
          loadingColor="grey"
        />

        <SideQuestionNotice side={sideQuestion} />

        {/* Temporary status message */}
        {statusMessage && (
          <Box paddingX={1} paddingY={0}>
            <Text color="green">{statusMessage}</Text>
          </Box>
        )}

        {/* What the agent is doing now */}
        <CurrentActionLine
          chatHistory={chatHistory}
          active={isWaitingForResponse}
          waiting={!!activePermissionRequest}
        />

        {/* All screen-specific content */}
        <ScreenContent
          isScreenActive={isScreenActive}
          services={services}
          handleConfigSelect={handleConfigSelect}
          handleModelSelect={handleModelSelect}
          handleSessionSelect={handleSessionSelect}
          handleExportSession={handleExportSession}
          handleReload={handleReload}
          closeCurrentScreen={closeCurrentScreen}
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
          handleFileAttached={handleFileAttached}
          isInputDisabled={isInputDisabled}
          wasInterrupted={wasInterrupted}
          isRemoteMode={isRemoteMode}
          onImageInClipboardChange={setHasImageInClipboard}
          diffContent={diffContent}
          chatHistory={chatHistory}
          handleEditMessage={handleEditMessage}
          onShowEditSelector={() => navigateTo("edit")}
          onRewindHistory={(history) => {
            setChatHistory(history);
            setStaticRefreshTrigger((prev) => prev + 1);
          }}
          onRewindDone={handleShowStatusMessage}
          sideQuestionVisible={!!sideQuestion}
          onDismissSideQuestion={dismissSideQuestion}
        />

        {/* Resource debug bar - only in verbose mode */}
        {isVerboseMode && !isRemoteMode && (
          <ResourceDebugBar visible={navState.currentScreen === "chat"} />
        )}

        {/* Bottom status bar */}
        <BottomStatusBar
          currentMode={services?.toolPermissions?.currentMode ?? "normal"}
          remoteUrl={remoteUrl}
          isRemoteMode={isRemoteMode}
          services={services}
          navState={navState}
          navigateTo={navigateTo}
          closeCurrentScreen={closeCurrentScreen}
          contextPercentage={contextData?.percentage}
          hasImageInClipboard={hasImageInClipboard}
          isVerboseMode={isVerboseMode}
          cost={statusCost(getSessionUsage())}
        />
      </Box>
    </Box>
  );
};
/* eslint-enable complexity */

export { TUIChat };
