/* eslint-disable max-lines */
/* eslint-disable max-statements   */
import type { ChatHistoryItem, PromptProgress, Session } from "core/index.js";
import { isBoundaryReport } from "core/util/boundaryReports.js";
import { useApp } from "ink";
import { useEffect, useRef, useState } from "react";

import { findCompactionIndex } from "../../compaction.js";
import {
  describePromptBlocked,
  runUserPromptSubmitHooks,
} from "../../hooks/promptHook.js";
import { LoopRunner } from "../../loop/loopDriver.js";
import {
  getSessionLoop,
  interruptRunningLoop,
  withLoopSteering,
} from "../../loop/loopSession.js";
import { toolPermissionManager } from "../../permissions/permissionManager.js";
import { services } from "../../services/index.js";
import { ModelNoteGate, onModelInUse } from "../../services/modelInUse.js";
import {
  createSession,
  forkIntoNewSession,
  keepCopyBeforeEdit,
  loadSession,
  loadSessionById,
  onLoopChange,
  updateSessionHistory,
} from "../../session.js";
import {
  EMPTY_SIDE_QUESTION,
  parseSideQuestion,
  streamSideQuestion,
  type SideQuestionState,
} from "../../sideQuestion.js";
import { handleSlashCommands } from "../../slashCommands.js";
import { deliverJobReports } from "../../stream/backgroundReports.js";
import { onWakeRequested } from "../../stream/jobEndWatch.js";
import {
  isQueuedCommand,
  mergeQueuedMessages,
  messageQueue,
} from "../../stream/messageQueue.js";
import {
  createOutputReadingStore,
  type OutputReadingStore,
} from "../../stream/outputMeter.js";
import { telemetryService } from "../../telemetry/telemetryService.js";
import { formatError } from "../../util/formatError.js";
import { logger } from "../../util/logger.js";
import { setUserNoticeSink, userNotice } from "../../util/userNotice.js";
import { toolCallsArriveWhole } from "../activityStatus.js";
import { ActivityStore } from "../activityStore.js";

import {
  handleAutoCompaction,
  handleCompactCommand,
} from "./useChat.compaction.js";
import {
  formatMessageWithFiles,
  handleSpecialCommands,
  initChatHistory,
  processSlashCommandResult,
  trackUserMessage,
} from "./useChat.helpers.js";
import { buildSteeringMessage, useQueueView } from "./useChat.queue.helpers.js";
import {
  handleRemoteMessage,
  sendRemoteInterrupt,
  setupRemotePolling,
} from "./useChat.remote.helpers.js";
import { handleBashModeProcessing } from "./useChat.shellMode.js";
import { continueStoppedReply, keepStoppedReply } from "./useChat.stopped.js";
import {
  createStreamCallbacks,
  executeStreaming,
} from "./useChat.stream.helpers.js";
import {
  ActivePermissionRequest,
  ActiveQuizQuestion,
  AttachedFile,
  UseChatProps,
} from "./useChat.types.js";

export function useChat({
  assistant,
  model,
  llmApi,
  initialPrompt,
  resume,
  fork,
  additionalRules,
  additionalPrompts,
  onShowConfigSelector,
  onShowModelSelector,
  onShowUpdateSelector,
  onShowMCPSelector,
  onShowSessionSelector,
  onShowJobsSelector,
  onShowExportSelector,
  onShowLoopInbox,
  onShowRewindSelector,
  onClear,
  onRefreshStatic,
  isRemoteMode = false,
  remoteUrl,
  onShowDiff,
  onShowStatusMessage,
}: UseChatProps) {
  const { exit } = useApp();

  // Track service subscription
  const serviceListenerCleanupRef = useRef<null | (() => void)>(null);

  // Store the current session
  const [currentSession, setCurrentSession] = useState<Session>(() => {
    // In remote mode, start with empty session (will be populated by polling)
    if (isRemoteMode) {
      return createSession([]);
    }

    // Fork from an existing session if fork flag is used
    if (fork) {
      const sessionToFork = loadSessionById(fork);
      if (sessionToFork) {
        return forkIntoNewSession(sessionToFork);
      }
      // If session not found, create a new empty session
      return createSession([]);
    }

    // Load previous session if resume flag is used
    if (resume) {
      const savedSession = loadSession();
      if (savedSession) {
        return savedSession;
      }
    }

    // Create new session
    return createSession([]);
  });

  // Local view of history driven solely by ChatHistoryService
  const [chatHistory, setChatHistoryView] = useState<ChatHistoryItem[]>(() =>
    services.chatHistory?.isReady()
      ? services.chatHistory.getHistory()
      : currentSession.history,
  );
  // Proxy setter: apply changes to ChatHistoryService (single source of truth)
  const setChatHistory: React.Dispatch<
    React.SetStateAction<ChatHistoryItem[]>
  > = (value) => {
    const svc = services.chatHistory;
    const current = svc.getHistory();
    const next = typeof value === "function" ? (value as any)(current) : value;
    svc.setHistory(next);
  };

  // Initialize ChatHistoryService and subscribe to updates
  useEffect(() => {
    const svc = services.chatHistory;
    svc
      .initialize(currentSession, isRemoteMode)
      .then(() => {
        setChatHistoryView(svc.getHistory());
        const listener = () => {
          setChatHistoryView(svc.getHistory());
        };
        svc.on("stateChanged", listener);
        serviceListenerCleanupRef.current = () =>
          svc.off("stateChanged", listener);
        // Lines the person has to see (a damaged session file, a session
        // that is not being saved) go into the chat while the UI is up.
        setUserNoticeSink((text) => {
          svc.addSystemMessage(text);
        });
      })
      .catch((error) => {
        logger.error("Failed to initialize ChatHistoryService", { error });
      });

    return () => {
      setUserNoticeSink(undefined);
      serviceListenerCleanupRef.current?.();
      serviceListenerCleanupRef.current = null;
    };
  }, []);

  const [isWaitingForResponse, setIsWaitingForResponse] = useState(false);
  // The reply is held while recovery looks for a tool call written as text
  const [isReadingReply, setIsReadingReply] = useState(false);
  // How far a local server has read a long prompt; undefined when not reading
  const [promptProgress, setPromptProgress] = useState<
    PromptProgress | undefined
  >(undefined);
  // What the streaming reply has delivered, for the status row's rate. A
  // store, not state: a new reading redraws that row only
  const outputReadingRef = useRef<OutputReadingStore | null>(null);
  outputReadingRef.current ??= createOutputReadingStore();
  const outputReading = outputReadingRef.current;
  // The reasoning of the reply now streaming, shown live; null when none
  const [liveReasoning, setLiveReasoning] = useState<string | null>(null);
  // What the model's request has delivered, for the spinner row
  const [activity] = useState(() => new ActivityStore());
  const [responseStartTime, setResponseStartTime] = useState<number | null>(
    null,
  );
  const [isCompacting, setIsCompacting] = useState(false);
  const [compactionStartTime, setCompactionStartTime] = useState<number | null>(
    null,
  );
  const [inputMode, setInputMode] = useState(true);
  const [abortController, setAbortController] =
    useState<AbortController | null>(null);
  const [compactionAbortController, setCompactionAbortController] =
    useState<AbortController | null>(null);
  // The model's reply is streaming (not a tool run or an approval wait)
  const modelStreamingRef = useRef(false);
  // The running response was ended by "Steer now": send the queue at once
  const steerNowRef = useRef(false);
  // The text the request in flight has streamed so far (Stop keeps it)
  const partialReplyRef = useRef("");
  const [isChatHistoryInitialized, setIsChatHistoryInitialized] = useState(
    // If we're resuming and found a saved session, we're already initialized
    // If we're forking and found a session to fork from, we're already initialized
    // If we're in remote mode, we're initialized (will be populated by polling)
    isRemoteMode ||
      (resume && currentSession.history.length > 0) ||
      (fork && currentSession.history.length > 0),
  );

  // Capture initial rules to prevent re-initialization when rules change
  const [initialRules] = useState(additionalRules);
  const [attachedFiles, setAttachedFiles] = useState<AttachedFile[]>([]);
  const [activePermissionRequest, setActivePermissionRequest] =
    useState<ActivePermissionRequest | null>(null);
  const [activeQuizQuestion, setActiveQuizQuestion] =
    useState<ActiveQuizQuestion | null>(null);
  const [compactionIndex, setCompactionIndex] = useState<number | null>(() => {
    // When resuming or forking, check for compaction markers in the loaded history
    if ((resume || fork) && currentSession.history.length > 0) {
      return findCompactionIndex(currentSession.history);
    }
    return null;
  });

  // Track interrupted state for resume functionality
  const [wasInterrupted, setWasInterrupted] = useState(false);
  const [sideQuestion, setSideQuestion] = useState<SideQuestionState | null>(
    null,
  );
  const sideAbortRef = useRef<AbortController | null>(null);

  // Queued messages are read from the queue itself, the single source of
  // truth: the display is never cleared or edited on its own.
  const queueView = useQueueView(messageQueue);
  // The message being sent while auto-compaction runs ahead of it. It has
  // left the queue but is not in the history yet, so it is shown separately.
  const [pendingMessage, setPendingMessage] = useState<string | null>(null);

  // Set up quiz service listeners
  useEffect(() => {
    const quizSvc = services.quiz;

    const onQuestionRequested = (pending: ActiveQuizQuestion) => {
      setActiveQuizQuestion(pending);
    };

    const onQuestionAnswered = () => {
      setActiveQuizQuestion(null);
    };

    quizSvc.on("questionRequested", onQuestionRequested);
    quizSvc.on("questionAnswered", onQuestionAnswered);

    return () => {
      quizSvc.off("questionRequested", onQuestionRequested);
      quizSvc.off("questionAnswered", onQuestionAnswered);
    };
  }, []);

  // Clean up abort controller on unmount
  useEffect(() => {
    return () => {
      if (abortController && !abortController.signal.aborted) {
        abortController.abort();
      }
    };
  }, [abortController]);

  // Remote mode polling
  useEffect(() => {
    if (!isRemoteMode || !remoteUrl || process.env.NODE_ENV === "test") return;

    return setupRemotePolling({
      remoteUrl,
      setIsWaitingForResponse,
      responseStartTime,
      setResponseStartTime,
    });
  }, [isRemoteMode, remoteUrl, responseStartTime]);

  useEffect(() => {
    // Skip initialization in remote mode or if already initialized
    if (isRemoteMode || isChatHistoryInitialized) return;

    // Initialize chat history with system message only if we don't have a session
    const initializeHistory = async () => {
      // Only add system message if we don't have any messages yet
      if (chatHistory.length === 0) {
        const history = await initChatHistory(resume, initialRules);
        setChatHistory(history);
      }
      setIsChatHistoryInitialized(true);
    };

    initializeHistory();
    // Note: Using initialRules instead of additionalRules to prevent re-initialization
    // when rules change during the conversation
  }, [
    isRemoteMode,
    isChatHistoryInitialized,
    chatHistory.length,
    resume,
    initialRules,
  ]);

  useEffect(() => {
    // Only handle initial prompt after chat history is initialized
    // This prevents race conditions where the prompt runs before system message is loaded
    if (
      (initialPrompt || (additionalPrompts && additionalPrompts.length > 0)) &&
      isChatHistoryInitialized
    ) {
      const processPrompts = async () => {
        const { processAndCombinePrompts } =
          await import("../../util/promptProcessor.js");
        const finalMessage = await processAndCombinePrompts(
          additionalPrompts,
          initialPrompt,
        );

        if (finalMessage) {
          await handleUserMessage(finalMessage);
        }
      };

      processPrompts().catch(console.error);
    }
  }, [initialPrompt, additionalPrompts, isChatHistoryInitialized]);

  // Loop mode: the runner sends the loop's turns when nothing else is going
  // on (src/loop/loopDriver.ts). `busy` counts the turns and messages in
  // flight, which a turn's stale closures cannot read from state.
  const busyRef = useRef(0);
  // The model in use, in the transcript when it changes (M7): a line written
  // while a turn streams would land inside its reply, so it waits for the
  // turn to end
  const modelNoteGateRef = useRef<ModelNoteGate | null>(null);
  const pendingModelNoteRef = useRef<string | null>(null);
  const flushModelNote = () => {
    const note = pendingModelNoteRef.current;
    if (!note || busyRef.current > 0) return;
    pendingModelNoteRef.current = null;
    setChatHistory((prev) => [
      ...prev,
      { message: { role: "system", content: note }, contextItems: [] },
    ]);
  };
  useEffect(() => {
    modelNoteGateRef.current = new ModelNoteGate(
      services.model?.getState?.()?.inUse,
    );
    return onModelInUse((info) => {
      const note = modelNoteGateRef.current?.next(info);
      if (!note) return;
      pendingModelNoteRef.current = note;
      flushModelNote();
    });
  }, []);
  const sendLoopTurnRef = useRef<(prompt: string) => Promise<void>>(
    async () => {},
  );
  const loopRunnerRef = useRef<LoopRunner | null>(null);
  if (!loopRunnerRef.current && !isRemoteMode) {
    loopRunnerRef.current = new LoopRunner({
      isIdle: () =>
        busyRef.current === 0 &&
        !(messageQueue.getQueueLength() > 0 && !messageQueue.isPaused()),
      historyLength: () => getLatestHistory().length,
      send: (turn) => sendLoopTurnRef.current(turn.prompt),
    });
  }
  useEffect(() => {
    const runner = loopRunnerRef.current;
    if (!runner) return;
    // An answer, Resume or a new loop can give the loop something to do;
    // the kick waits for the change to settle and does nothing while busy.
    const unsubscribe = onLoopChange(() => {
      setTimeout(() => runner.kick(), 0);
    });
    return () => {
      unsubscribe();
      runner.dispose();
    };
  }, []);

  // Which turn owns the screen: a turn that was stopped can still be running
  // when the next one starts, and must not clear its state when it ends
  const turnIdRef = useRef(0);

  const executeStreamingResponse = async (
    newHistory: ChatHistoryItem[],
    currentCompactionIndex: number | null,
  ) => {
    busyRef.current++;
    const turnId = ++turnIdRef.current;
    const isCurrentTurn = () => turnIdRef.current === turnId;
    // Clean up previous abort controller if it exists
    if (abortController && !abortController.signal.aborted) {
      abortController.abort();
    }

    // Start streaming response
    const controller = new AbortController();
    setAbortController(controller);
    setIsWaitingForResponse(true);
    setResponseStartTime(Date.now());
    setInputMode(false);
    logger.debug("Starting chat response stream", {
      historyLength: newHistory.length,
    });

    // The model as it is now, not as it was when this render happened: a
    // Loop turn or a mode change may have just switched it (`modeModels`),
    // and the props follow a render later
    const live = services.model?.getState?.();
    const turnModel = live?.model ?? model;
    const turnLlmApi = live?.llmApi ?? llmApi;
    activity.begin(Date.now(), toolCallsArriveWhole(turnModel));

    let failed = false;
    try {
      const streamCallbacks = createStreamCallbacks({
        setChatHistory: setChatHistory,
        setActivePermissionRequest,
        llmApi: turnLlmApi,
        model: turnModel,
        onShowStatusMessage,
        onRecoveryHold: setIsReadingReply,
        onPromptProgress: setPromptProgress,
        onOutputReading: outputReading.set,
        onReasoning: (text: string) =>
          setLiveReasoning((prev) => (prev ?? "") + text),
        onReasoningDone: () => setLiveReasoning(null),
      });
      // Steering: deliver queued messages at the next tool boundary when the
      // person asked for it (Enter on an empty prompt while the agent works),
      // and Loop mode's answers for the running item at the same boundary.
      streamCallbacks.onToolBoundary = withLoopSteering(() =>
        buildSteeringMessage(messageQueue, {
          onShowStatusMessage,
          model: turnModel,
        }),
      );
      streamCallbacks.onModelStreaming = (streaming: boolean) => {
        modelStreamingRef.current = streaming;
        if (streaming) activity.begin();
        else activity.end();
      };
      const onReasoningChunk = streamCallbacks.onReasoning;
      streamCallbacks.onReasoning = (text: string) => {
        activity.data("thinking", text.length);
        onReasoningChunk(text);
      };
      streamCallbacks.onToolCallDelta = (chars: number, name?: string) =>
        activity.data("tool-call", chars, Date.now(), name);
      streamCallbacks.onChunk = () => activity.heard();
      // What the request in flight has streamed, for Stop to keep; a reply
      // that completed is written to the history by the stream itself
      partialReplyRef.current = "";
      const onContent = streamCallbacks.onContent;
      streamCallbacks.onContent = (text: string) => {
        partialReplyRef.current += text;
        activity.data("writing", text.length);
        onContent(text);
      };
      const onContentComplete = streamCallbacks.onContentComplete;
      streamCallbacks.onContentComplete = (text: string) => {
        partialReplyRef.current = "";
        return onContentComplete(text);
      };

      // Execute streaming chat response
      await executeStreaming({
        chatHistory: newHistory,
        model: turnModel,
        llmApi: turnLlmApi,
        controller,
        streamCallbacks,
        currentCompactionIndex,
      });

      // Save the updated session with the latest chat history that includes the assistant's reply
      // The streamCallbacks update setChatHistory during streaming, so we need to get the current state
      setChatHistory((currentHistory) => {
        const updatedSession: Session = {
          ...currentSession,
          history: currentHistory,
        };
        updateSessionHistory(currentHistory);
        setCurrentSession(updatedSession);
        logger.debug("Session saved");
        return currentHistory;
      });
    } catch (error: any) {
      failed = true;
      if (!isCurrentTurn()) return;
      const errorMessage = `Error: ${formatError(error)}`;
      setChatHistory((prev) => [
        ...prev,
        {
          message: {
            role: "system",
            content: errorMessage,
          },
          contextItems: [],
        },
      ]);
    } finally {
      // A turn another one replaced leaves the screen and the queue to it
      try {
        if (isCurrentTurn()) await endTurn(controller, failed);
      } finally {
        busyRef.current--;
      }
      flushModelNote();
      loopRunnerRef.current?.kick();
    }
  };

  /** Put the screen back after a turn, then send what is queued. */
  const endTurn = async (controller: AbortController, failed: boolean) => {
    // Stop active time tracking
    telemetryService.stopActiveTime();

    setAbortController(null);
    setIsWaitingForResponse(false);
    setIsReadingReply(false);
    setPromptProgress(undefined);
    outputReading.set(undefined);
    setLiveReasoning(null);
    setResponseStartTime(null);
    setInputMode(true);

    // Stop and errors pause the queue: what was queued stays visible but
    // is not sent until the person resumes or sends a new message. "Steer
    // now" also aborts, but to send the queue right away.
    const steeredNow = steerNowRef.current;
    steerNowRef.current = false;
    modelStreamingRef.current = false;
    if (failed || (controller.signal.aborted && !steeredNow)) {
      messageQueue.pause();
    }
    // A turn that failed during a loop step stops the loop, as Stop does
    if (failed && getSessionLoop()?.current) {
      interruptRunningLoop(
        "A turn failed while the loop was running. Resume to go on.",
      );
    }

    await drainQueue();
  };

  /** Loop mode: send the loop's prompt as the next user message. */
  sendLoopTurnRef.current = async (prompt: string) => {
    const message = await formatMessageWithFiles(prompt, [], undefined);
    const newHistory = [...getLatestHistory(), message];
    setChatHistory(newHistory);
    await executeStreamingResponse(newHistory, compactionIndex);
  };

  /**
   * Send what is queued, now that the turn has ended: the queued plain
   * messages go as one merged message, and commands run one at a time in
   * the order they were queued. Does nothing while the queue is paused.
   */
  const drainQueue = async () => {
    while (true) {
      const merged = mergeQueuedMessages(messageQueue.takeNextBatch());
      if (!merged) return;
      logger.debug("processing queued messages", {
        length: merged.message.length,
      });

      await new Promise((resolve) => setTimeout(resolve, 100)); // add timeout for react to render the tui

      // Process the queued message - it will handle adding to history and compaction display
      await processQueuedMessage(merged.message, merged.imageMap);
    }
  };

  /** The history as it is now, not as it was when this closure rendered. */
  const getLatestHistory = (): ChatHistoryItem[] => {
    const svc = services.chatHistory;
    if (typeof svc?.isReady === "function" && svc.isReady()) {
      return svc.getHistory();
    }
    return chatHistory;
  };

  const handleResumeRequest = async (message: string) => {
    if (message !== "" || !wasInterrupted) return false;

    // Find the index of the last user or tool message to resume from
    let lastUserOrToolIndex = -1;
    for (let i = chatHistory.length - 1; i >= 0; i--) {
      if (
        chatHistory[i].message.role === "user" ||
        !!chatHistory[i].toolCallStates?.length
      ) {
        lastUserOrToolIndex = i;
        break;
      }
    }

    // A stopped partial reply is kept: the model is asked to go on from it
    const continued = continueStoppedReply(chatHistory);
    if (continued) {
      setChatHistory(continued);
      setWasInterrupted(false);
      messageQueue.resume();
      if (messageQueue.getQueueLength() > 0) {
        await drainQueue();
        return true;
      }
      await executeStreamingResponse(continued, compactionIndex);
      return true;
    }

    if (lastUserOrToolIndex >= 0) {
      // Truncate history to include up to and including the user/tool message
      const truncatedHistory = chatHistory.slice(0, lastUserOrToolIndex + 1);
      setChatHistory(truncatedHistory);

      // Clear the interrupted state and resume
      setWasInterrupted(false);
      messageQueue.resume();

      // Messages queued before the stop go with the resumed turn, so the
      // model reads them before it carries on.
      if (messageQueue.getQueueLength() > 0) {
        await drainQueue();
        return true;
      }

      // Re-execute streaming with the truncated history
      await executeStreamingResponse(truncatedHistory, compactionIndex);
      return true;
    }

    return false;
  };

  const handleSlashCommandProcessing = async (
    message: string,
  ): Promise<string | null> => {
    // Handle slash commands
    if (!assistant) {
      return message;
    }

    // `/btw` must not become a slash-command notice in history.
    const side = parseSideQuestion(message);
    if (side.kind !== "none") {
      await runSideQuestion(side);
      return null;
    }

    const commandResult = await handleSlashCommands(message, assistant);

    if (!commandResult) {
      return message;
    }

    if (commandResult.compact) {
      await handleCompactCommand({
        chatHistory,
        model,
        llmApi,
        setChatHistory,
        setCompactionIndex,
        currentSession,
        setCurrentSession,
        setIsCompacting,
        setCompactionStartTime,
        setCompactionAbortController,
      });
      return null;
    }

    const newInput = processSlashCommandResult({
      result: commandResult,
      chatHistory,
      setChatHistory,
      onShowConfigSelector,
      onShowModelSelector,
      onShowMCPSelector,
      onShowSessionSelector,
      onShowJobsSelector,
      onShowUpdateSelector,
      onShowExportSelector,
      onShowLoopInbox,
      onShowRewindSelector,
      onClear,
    });

    return newInput || null;
  };

  const convertMessageContentToString = (content: any): string => {
    if (typeof content === "string") {
      return content;
    }

    // Convert MessagePart[] to string (extracting text, noting images)
    return content
      .map((part: any) => {
        if (part.type === "text") {
          return part.text;
        } else if (part.type === "imageUrl") {
          return "[Image]";
        }
        return "";
      })
      .join("");
  };

  const processMessage = async (
    message: string,
    imageMap?: Map<string, Buffer>,
    isQueuedMessage: boolean = false,
    baseHistory?: ChatHistoryItem[],
  ) => {
    busyRef.current++;
    try {
      await processMessageNow(message, imageMap, isQueuedMessage, baseHistory);
    } finally {
      busyRef.current--;
    }
    flushModelNote();
    // The loop waited for this message's turn
    loopRunnerRef.current?.kick();
  };

  const processMessageNow = async (
    message: string,
    imageMap?: Map<string, Buffer>,
    isQueuedMessage: boolean = false,
    baseHistory?: ChatHistoryItem[],
  ) => {
    // Use baseHistory if provided (e.g., when editing a message). A queued
    // message is sent from the end of an earlier turn, whose closure holds an
    // old chatHistory, so it reads the history as it is now.
    const currentHistory =
      baseHistory ?? (isQueuedMessage ? getLatestHistory() : chatHistory);
    // A `/btw` that reached the queue still must not become a turn.
    const queuedSide = parseSideQuestion(message);
    if (queuedSide.kind !== "none") {
      await runSideQuestion(queuedSide);
      return;
    }
    // Handle special commands
    const handled = await handleSpecialCommands({
      message,
      isRemoteMode,
      remoteUrl,
      onShowConfigSelector,
      exit,
      onShowDiff,
      onShowStatusMessage,
    });

    if (handled) return;

    // Handle shell mode commands (before slash commands)
    const bashProcessedMessage = await handleBashModeProcessing(message);
    if (bashProcessedMessage === null) {
      return; // Bash command was handled and no further processing needed
    }
    message = bashProcessedMessage;

    // Handle slash commands (MUST happen before remote message handling)
    const processedMessage = await handleSlashCommandProcessing(message);
    if (processedMessage === null) {
      return; // Command was handled and no further processing needed
    }
    message = processedMessage;

    // UserPromptSubmit hooks can stop the message or add context. Remote mode
    // forwards the message to a server that runs its own hooks.
    if (!(isRemoteMode && remoteUrl)) {
      const promptHook = await runUserPromptSubmitHooks(message);
      if (promptHook.blockedReason) {
        onShowStatusMessage?.(describePromptBlocked(promptHook.blockedReason));
        return;
      }
      message = promptHook.prompt;
    }

    // Track telemetry
    trackUserMessage(message, model);

    // In remote mode, send message to server instead of processing locally
    if (isRemoteMode && remoteUrl) {
      const messageContentString = convertMessageContentToString(message);

      await handleRemoteMessage({
        remoteUrl,
        messageContent: messageContentString,
      });
      return;
    }

    // For non-queued messages, format and add to chat history
    if (isQueuedMessage) {
      // For queued messages, we need to format and add to history after compaction
      // First, format the message
      const formattedQueuedMessage = await formatMessageWithFiles(
        message,
        [], // No attached files for queued messages
        imageMap,
      );

      // Check if auto-compacting is needed with current history
      const compactionController = new AbortController();
      setCompactionAbortController(compactionController);
      setIsCompacting(true);
      setCompactionStartTime(Date.now());

      // Show the message while compaction runs ahead of it
      setPendingMessage(message);

      let currentChatHistory, currentCompactionIndex;
      try {
        const result = await handleAutoCompaction({
          chatHistory: currentHistory,
          model,
          llmApi,
          compactionIndex,
          setChatHistory: setChatHistory,
          setCompactionIndex,
          abortController: compactionController,
        });
        // Stopped: the message compaction ran for is not sent
        if (compactionController.signal.aborted) return;
        currentChatHistory = result.currentChatHistory;
        currentCompactionIndex = result.currentCompactionIndex;
      } catch (error) {
        // If compaction fails, stop showing the message
        setPendingMessage(null);
        throw error; // Re-throw to maintain error handling
      } finally {
        // After a stop, handleInterrupt has cleared these, and they may be
        // the next message's by now
        if (!compactionController.signal.aborted) {
          setIsCompacting(false);
          setCompactionStartTime(null);
          setCompactionAbortController(null);
        }
      }

      // Add the formatted queued message to history after compaction completes
      const newHistory = [...currentChatHistory, formattedQueuedMessage];
      setChatHistory(newHistory);

      // The message is in the chat history now
      setPendingMessage(null);

      // Execute the streaming response with the updated history
      await executeStreamingResponse(newHistory, currentCompactionIndex);
    } else {
      // Format message with attached files and images
      logger.debug("Processing message with images", {
        hasImages: !!(imageMap && imageMap.size > 0),
        imageCount: imageMap?.size || 0,
      });
      const newUserMessage = await formatMessageWithFiles(
        message,
        attachedFiles,
        imageMap,
      );
      logger.debug("Message formatted successfully");

      if (attachedFiles.length > 0) {
        setAttachedFiles([]);
      }

      // Check if auto-compacting is needed BEFORE adding user message
      const compactionController = new AbortController();
      setCompactionAbortController(compactionController);
      setIsCompacting(true);
      setCompactionStartTime(Date.now());

      // Show the message while compaction runs ahead of it
      setPendingMessage(message);

      let currentChatHistory, currentCompactionIndex;
      try {
        const result = await handleAutoCompaction({
          chatHistory: currentHistory,
          model,
          llmApi,
          compactionIndex,
          setChatHistory: setChatHistory,
          setCompactionIndex,
          abortController: compactionController,
        });
        // Stopped: the message compaction ran for is not sent
        if (compactionController.signal.aborted) return;
        currentChatHistory = result.currentChatHistory;
        currentCompactionIndex = result.currentCompactionIndex;
      } catch (error) {
        // If compaction fails, stop showing the message
        setPendingMessage(null);
        throw error; // Re-throw to maintain error handling
      } finally {
        // After a stop, handleInterrupt has cleared these, and they may be
        // the next message's by now
        if (!compactionController.signal.aborted) {
          setIsCompacting(false);
          setCompactionStartTime(null);
          setCompactionAbortController(null);
        }
      }

      // Add the formatted user message to history
      const newHistory = [...currentChatHistory, newUserMessage];
      setChatHistory(newHistory);

      // The message is in the chat history now
      setPendingMessage(null);

      // Execute the streaming response
      await executeStreamingResponse(newHistory, currentCompactionIndex);
    }
  };

  const processQueuedMessage = async (
    message: string,
    imageMap?: Map<string, Buffer>,
  ) => {
    // For queued messages, we can reuse the core message processing logic
    // by calling the internal processing function directly
    await processMessage(message, imageMap, true);
  };

  const abortSideQuestion = () => {
    sideAbortRef.current?.abort();
    sideAbortRef.current = null;
  };

  const dismissSideQuestion = () => {
    abortSideQuestion();
    setSideQuestion(null);
  };

  /**
   * `/btw`: one answer from the current conversation. Does not write history,
   * the queue, or the running turn.
   */
  const runSideQuestion = async (
    parsed: ReturnType<typeof parseSideQuestion>,
  ) => {
    abortSideQuestion();
    if (parsed.kind === "empty") {
      setSideQuestion({
        question: "",
        answer: "",
        status: "error",
        error: EMPTY_SIDE_QUESTION,
      });
      return;
    }
    if (parsed.kind !== "question") return;

    const question = parsed.question;
    setSideQuestion({
      question,
      answer: "",
      status: "loading",
    });

    const aborter = new AbortController();
    sideAbortRef.current = aborter;
    try {
      let answer = "";
      if (isRemoteMode && remoteUrl) {
        const { handleRemoteSideQuestion } =
          await import("./useChat.remote.helpers.js");
        const remote = await handleRemoteSideQuestion({
          remoteUrl,
          question,
          signal: aborter.signal,
        });
        if (aborter.signal.aborted) return;
        if (remote.error) {
          setSideQuestion({
            question,
            answer: "",
            status: "error",
            error: remote.error,
          });
          return;
        }
        answer = remote.answer ?? "";
      } else {
        const live = services.model?.getState?.();
        const sideModel = live?.model ?? model;
        const sideLlmApi = live?.llmApi ?? llmApi;
        if (!sideModel || !sideLlmApi) {
          setSideQuestion({
            question,
            answer: "",
            status: "error",
            error: "No chat model selected.",
          });
          return;
        }
        answer = await streamSideQuestion({
          question,
          chatHistory: getLatestHistory(),
          model: sideModel,
          llmApi: sideLlmApi,
          abortSignal: aborter.signal,
          onAnswer: (text) => {
            if (aborter.signal.aborted) return;
            setSideQuestion({
              question,
              answer: text,
              status: "loading",
            });
          },
        });
      }
      if (aborter.signal.aborted) return;
      setSideQuestion({
        question,
        answer: answer || "No answer.",
        status: "ready",
      });
    } catch (error) {
      if (aborter.signal.aborted) return;
      setSideQuestion({
        question,
        answer: "",
        status: "error",
        error: error instanceof Error ? error.message : String(error),
      });
    } finally {
      if (sideAbortRef.current === aborter) {
        sideAbortRef.current = null;
      }
    }
  };

  const handleUserMessage = async (
    message: string,
    imageMap?: Map<string, Buffer>,
  ) => {
    // `/btw` is a side question: answer it now, even while the agent works,
    // and do not queue it or write it to the history. Remote mode asks the
    // server's side channel rather than sending `/btw` as a turn.
    const parsed = parseSideQuestion(message);
    if (parsed.kind !== "none") {
      await runSideQuestion(parsed);
      return;
    }

    // Check if this is a resume request (empty message after interruption)
    if (await handleResumeRequest(message)) {
      return;
    }

    // Clear interrupted state if user types a new message
    if (wasInterrupted && message !== "") {
      setWasInterrupted(false);
    }

    // A paused queue (after Stop or an error) goes out with the next thing
    // the person sends, ahead of it and merged with it; Enter on an empty
    // prompt sends the queue alone.
    if (!isRemoteMode && messageQueue.getQueueLength() > 0) {
      if (message !== "") {
        await messageQueue.enqueueMessage(message, imageMap);
      }
      messageQueue.resume();
      await drainQueue();
      return;
    }

    if (message === "") return;

    // Use the common message processing logic
    await processMessage(message, imageMap, false);
  };

  /**
   * Steer now: end the model's reply where it is and send the queued
   * messages at once, instead of after the next tool round. Only while the
   * model itself streams; a running tool or an approval wait is left alone.
   * Returns false when it did nothing (the steer then waits as before).
   */
  const handleSteerNow = (): boolean => {
    if (isRemoteMode || !abortController || !isWaitingForResponse) {
      return false;
    }
    if (!modelStreamingRef.current) return false;
    if (!messageQueue.list().some((m) => !isQueuedCommand(m.message))) {
      return false;
    }
    steerNowRef.current = true;
    abortController.abort();
    // The partial reply goes, as on Stop: the steered request starts from
    // the conversation before it, which the server already has cached
    setChatHistory((current) => {
      const lastMessage = current[current.length - 1];
      if (
        lastMessage?.message.role === "assistant" &&
        !lastMessage.toolCallStates?.length
      ) {
        return current.slice(0, -1);
      }
      return current;
    });
    return true;
  };

  const handleInterrupt = () => {
    // In remote mode, send interrupt signal to server
    if (isRemoteMode && remoteUrl) {
      // Pause the remote agent run, as Esc does locally
      void sendRemoteInterrupt(remoteUrl);
      return;
    }

    // Local mode: abort the appropriate controller

    // If compaction is running, abort compaction
    if (compactionAbortController && isCompacting) {
      compactionAbortController.abort();
      setIsCompacting(false);
      setCompactionStartTime(null);
      setCompactionAbortController(null);
      setInputMode(true);
      // The message compaction ran for is dropped; the rest of the queue is
      // kept, paused, as on any other stop.
      setPendingMessage(null);
      messageQueue.pause();
      return;
    }

    // If response is running, abort response
    if (abortController && isWaitingForResponse) {
      // Stop during a loop step stops the loop; its item goes back to pending
      interruptRunningLoop();
      // Keep the queue but do not send it: the person stopped the agent,
      // possibly to change course. Enter on an empty prompt resumes.
      messageQueue.pause();
      abortController.abort();

      // The partial reply is kept, marked stopped, and saved with the
      // session (the history service writes it), as the IDE keeps it. An
      // empty one goes.
      const partial = partialReplyRef.current;
      partialReplyRef.current = "";
      setChatHistory((current) => keepStoppedReply(current, partial));

      setWasInterrupted(true);
      setIsWaitingForResponse(false);
      setResponseStartTime(null);
      setInputMode(true);
    }
  };

  const handleFileAttached = (filePath: string, content: string) => {
    setAttachedFiles((prev) => [...prev, { path: filePath, content }]);
  };

  const resetChatHistory = async () => {
    const newHistory = await initChatHistory(
      false, // Don't resume when resetting
      additionalRules,
    );
    setChatHistory(newHistory);
    // Queued messages were written for the conversation that was reset, but
    // are never thrown away unasked: they stay, paused, until the person
    // sends, edits or removes them
    messageQueue.pause();
    setPendingMessage(null);
    dismissSideQuestion();
  };

  const handleEditMessage = async (
    messageIndex: number,
    newContent: string,
  ) => {
    logger.debug("handleEditMessage called", {
      messageIndex,
      currentHistoryLength: chatHistory.length,
    });

    // What the edit replaces is kept as a session of its own (NI7)
    const replaced = chatHistory
      .slice(messageIndex)
      .filter((item) => item.message.role !== "system").length;
    const kept = replaced > 0 ? keepCopyBeforeEdit(chatHistory) : undefined;
    if (kept) {
      userNotice(
        `Edited: the ${replaced} replaced message${replaced === 1 ? " is" : "s are"} kept in "${kept.title}"; /resume opens it.`,
        `edit-copy:${kept.sessionId}`,
      );
    } else if (replaced > 0) {
      userNotice(
        "Edited: the replaced messages could not be saved as a copy.",
        `edit-copy-failed:${Date.now()}`,
      );
    }

    // Rewind chat history to exclude the message being edited
    const rewindedHistory = chatHistory.slice(0, messageIndex);

    logger.debug("Rewinding history for edit", {
      from: chatHistory.length,
      to: rewindedHistory.length,
    });

    // Queued messages were written after the message being edited, for a
    // conversation that is being rewound. An Esc too many reaches this
    // picker, so they are kept, paused, not dropped: the person decides
    messageQueue.pause();
    setPendingMessage(null);

    // Clear attached files
    setAttachedFiles([]);

    // Update the session with the rewound history
    updateSessionHistory(rewindedHistory);

    // Force refresh of StaticChatContent to show truncated history
    if (onRefreshStatic) {
      onRefreshStatic();
    }

    // Resubmit the edited message with the rewound history as the base
    // This ensures processMessage uses the correct base history
    await processMessage(newContent, undefined, false, rewindedHistory);
  };

  // A decision timer that ends an ask answers through the manager, not
  // through a key, so the prompt has to be cleared from here as well
  useEffect(() => {
    const onResponse = (e: { requestId: string }) =>
      setActivePermissionRequest((prev: ActivePermissionRequest | null) =>
        prev?.requestId === e.requestId ? null : prev,
      );
    toolPermissionManager.on("permissionResponse", onResponse);
    return () => {
      toolPermissionManager.off("permissionResponse", onResponse);
    };
  }, []);

  const handleToolPermissionResponse = async (
    requestId: string,
    approved: boolean,
    createPolicy?: boolean,
    stopStream?: boolean,
  ) => {
    // Capture the current permission request before clearing it
    const currentRequest = activePermissionRequest;

    // Clear the active permission request
    setActivePermissionRequest(null);

    // Handle policy creation if requested
    if (approved && createPolicy && currentRequest) {
      let saved = false;
      try {
        const { generatePolicyRule, addPolicyToYaml } =
          await import("../../permissions/policyWriter.js");

        const policyRule = generatePolicyRule(
          currentRequest.toolName,
          currentRequest.toolArgs,
        );

        await addPolicyToYaml(policyRule);
        saved = true;
        logger.debug(`Policy created: ${policyRule}`);

        // Reload permissions to pick up the new policy without requiring restart
        await services.toolPermissions.reloadPermissions();
      } catch (error) {
        logger.error("Failed to create policy or reload permissions", {
          error,
        });
        // Continue with the approval even if policy creation/reload fails,
        // and say when the rule was not saved: a log line is not enough for
        // "always".
        if (!saved) {
          const { policySaveFailureNotice } =
            await import("../../permissions/policyWriter.js");
          const notice = policySaveFailureNotice(error);
          setChatHistory((prev) => [
            ...prev,
            { message: { role: "system", content: notice }, contextItems: [] },
          ]);
        }
      }
    }

    // Send response to permission manager
    // The streamChatResponse will handle showing the appropriate message
    // through its normal onToolStart/onToolError flow
    if (approved) {
      toolPermissionManager.approveRequest(requestId);
    } else {
      toolPermissionManager.rejectRequest(requestId);

      // If this is a "stop stream" rejection, abort the current request
      if (stopStream && abortController && isWaitingForResponse) {
        messageQueue.pause();
        abortController.abort();
        setChatHistory((prev) => [
          ...prev,
          {
            message: {
              role: "system",
              content:
                "[Tool canceled - please tell Continue what to do differently]",
            },
            contextItems: [],
          },
        ]);
        setIsWaitingForResponse(false);
        setResponseStartTime(null);
        setInputMode(true);
      }
    }
  };

  const handleQuizAnswer = (requestId: string, answer: string) => {
    setActiveQuizQuestion(null);
    services.quiz.answerQuestion(requestId, answer);
  };

  // A background job ended while the agent was idle and the person's setting
  // asks for the agent to react: start a turn on the report (jobEndWatch.ts)
  const wakeRef = useRef<() => void>(() => {});
  wakeRef.current = () => {
    if (isWaitingForResponse || isRemoteMode) return;
    const svc = services.chatHistory;
    const current =
      typeof svc?.isReady === "function" && svc.isReady()
        ? svc.getHistory()
        : chatHistory;
    const next = deliverJobReports(current, true);
    const last = next.at(-1)?.message;
    if (!last || !isBoundaryReport(last)) return;
    setChatHistory(next);
    void executeStreamingResponse(next, compactionIndex);
  };
  useEffect(() => onWakeRequested(() => wakeRef.current()), []);

  return {
    chatHistory,
    setChatHistory: setChatHistory,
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
    attachedFiles,
    activePermissionRequest,
    activeQuizQuestion,
    wasInterrupted,
    queuedMessages: queueView.items,
    queuePaused: queueView.paused,
    queueSteerRequested: queueView.steerRequested,
    queueSelectedId: queueView.selectedId,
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
  };
}
