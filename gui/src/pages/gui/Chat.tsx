import {
  ArrowLeftIcon,
  ChatBubbleOvalLeftIcon,
} from "@heroicons/react/24/outline";
import { Editor, JSONContent } from "@tiptap/react";
import { ChatHistoryItem, InputModifiers } from "core";
import { renderChatMessage } from "core/util/messageContent";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ErrorBoundary } from "react-error-boundary";
import styled from "styled-components";
import { useFindWidget } from "../../components/find/FindWidget";
import TimelineItem from "../../components/gui/TimelineItem";
import { NewSessionButton } from "../../components/mainInput/belowMainInput/NewSessionButton";
import ThinkingBlockPeek from "../../components/mainInput/belowMainInput/ThinkingBlockPeek";
import { MessageTime } from "../../components/StepContainer/MessageTime";
import ContinueInputBox from "../../components/mainInput/ContinueInputBox";
import { CacheMissNotice } from "../../components/mainInput/CacheMissNotice";
import { CompactionHoldNotice } from "../../components/mainInput/CompactionHoldNotice";
import { PausedNotice } from "../../components/mainInput/PausedNotice";
import { CompactionPreparedNotice } from "../../components/mainInput/CompactionPreparedNotice";
import { CachingOffNotice } from "../../components/mainInput/CachingOffNotice";
import { ToolDialectNotice } from "../../components/mainInput/ToolDialectNotice";
import { ColdCacheNotice } from "../../components/mainInput/ColdCacheNotice";
import { NoModelNotice } from "../../components/mainInput/NoModelNotice";
import { SessionLoadNotice } from "../../components/mainInput/SessionLoadNotice";
import { ModelConfigNotice } from "../../components/mainInput/ModelConfigNotice";
import { SmallWindowNotice } from "../../components/mainInput/SmallWindowNotice";
import { EditUndoLine } from "../../components/mainInput/EditUndoLine";
import { IdgafNotice } from "../../components/mainInput/IdgafNotice";
import { InstructionFileNotice } from "../../components/mainInput/InstructionFileNotice";
import { BackgroundCommandsIdleNotice } from "../../components/mainInput/BackgroundCommandsIdleNotice";
import { AgentsList } from "../../components/BackgroundMode/AgentsList";
import { InterruptConfirm } from "../../components/InterruptConfirm";
import { NeedsYouTray } from "../../components/loop/NeedsYouTray";
import { McpElicitationPanel } from "../../components/McpElicitation";
import { LoopInbox } from "../../components/mainInput/LoopInbox";
import {
  QuestionPanel,
  QuestionPanelContext,
} from "../../components/QuestionPanel";
import { TaskListPanel } from "../../components/mainInput/TaskListPanel";
import {
  countMainTextEntry,
  RuntimeDrivers,
} from "../../hooks/useRuntimeDrivers";
import { LargeMessageNotice } from "../../components/mainInput/LargeMessageNotice";
import { PendingToolChangesNotice } from "../../components/mainInput/PendingToolChangesNotice";
import { SideQuestionNotice } from "../../components/mainInput/SideQuestionNotice";
import { QueuedMessages } from "../../components/mainInput/QueuedMessages";
import { useMainEditor } from "../../components/mainInput/TipTapEditor";
import { useOnboardingCard } from "../../components/OnboardingCard";
import { HiddenSessionsNotice } from "../../components/sessions/HiddenSessionsNotice";
import { StoppedChatsNotice } from "../../components/sessions/StoppedChatsNotice";
import StepContainer from "../../components/StepContainer";
import { TabBar } from "../../components/TabBar/TabBar";
import { useApplyModeModel } from "../../hooks/useApplyModeModel";
import { usePlannedCompaction } from "../../redux/thunks/prepareCompaction";
import { useWebviewListener } from "../../hooks/useWebviewListener";
import { useAppDispatch, useAppSelector } from "../../redux/hooks";
import { selectCurrentToolCalls } from "../../redux/selectors/selectToolCalls";
import {
  ChatHistoryItemWithMessageId,
  enqueueMessage,
  QueuedMessage,
  moveQueuedMessage,
  removeQueuedMessage,
  steerQueuedMessages,
} from "../../redux/slices/sessionSlice";
import { loadHistoryRange, loadLastSession } from "../../redux/thunks/session";
import { askSideQuestion } from "../../redux/thunks/askSideQuestion";
import { isSideQuestion, parseSideQuestion } from "../../util/sideQuestion";
import {
  pinToShown,
  sendQueuedSessionMessages,
  sendSessionInput,
} from "../../redux/thunks/sendSessionInput";
import { selectTurnBusy } from "../../redux/thunks/turnWaits";
import ResumeResponse from "../../components/StepContainer/ResumeResponse";
import { ToolCallDiv } from "./ToolCallDiv";
import { McpAppTurn } from "./ToolCallDiv/McpAppTurn";
import { isBoundaryReport } from "core/util/boundaryReports";
import { BoundaryReportNotice } from "./BoundaryReportNotice";
import { isMcpAppTurn } from "./ToolCallDiv/mcpAppTurnContent";

import { useStore } from "react-redux";

import { FatalErrorIndicator } from "../../components/config/FatalErrorNotice";
import InlineErrorMessage from "../../components/mainInput/InlineErrorMessage";
import { resolveEditorContent } from "../../components/mainInput/TipTapEditor/utils/resolveEditorContent";
import { RootState } from "../../redux/store";
import {
  findChatHistoryItemByToolCallId,
  findToolCallById,
} from "../../redux/util";
import { isTerminalToolCall } from "../../util/backgroundedTerminals";
import { interruptStream } from "../../redux/thunks/cancelStream";
import { moveTerminalProcessToBackground } from "../../redux/thunks/moveTerminalProcessToBackground";
import { isLatestThought } from "../../util/latestThought";
import {
  currentWorkspaceDirs,
  lastSessionCandidates,
} from "../../util/sessionWorkspace";
import { EmptyChatBody } from "./EmptyChatBody";
import { ResumingSessionBody } from "./ResumingSessionBody";
import { ExploreDialogWatcher } from "./ExploreDialogWatcher";
import { ChatDebugLog } from "./ChatDebugLog";
import { ChatTranscript, useScrollBox } from "./ChatTranscript";
import { JumpToLatest } from "./JumpToLatest";
import { MessageErrorFallback } from "./MessageErrorFallback";
import { TranscriptMessage } from "./TranscriptMessage";
import { useAutoScroll } from "./useAutoScroll";

// Helper function to find the index of the latest conversation summary
function findLatestSummaryIndex(history: ChatHistoryItem[]): number {
  for (let i = history.length - 1; i >= 0; i--) {
    if (history[i].conversationSummary) {
      return i;
    }
  }
  return -1; // No summary found
}

function agentIsWorking(state: RootState): boolean {
  return (
    selectTurnBusy(state) ||
    selectCurrentToolCalls(state).some(
      (tc) =>
        tc.status === "calling" ||
        tc.status === "generated" ||
        tc.status === "generating",
    )
  );
}

/** Resolves true when `pred` holds, or false when `timeoutMs` passes first. */
function waitForState(
  store: {
    getState: () => RootState;
    subscribe: (listener: () => void) => () => void;
  },
  pred: (state: RootState) => boolean,
  timeoutMs: number,
): Promise<boolean> {
  if (pred(store.getState())) return Promise.resolve(true);
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      unsub();
      resolve(pred(store.getState()));
    }, timeoutMs);
    const unsub = store.subscribe(() => {
      if (pred(store.getState())) {
        clearTimeout(timer);
        unsub();
        resolve(true);
      }
    });
  });
}

const StepsDiv = styled.div`
  position: relative;
  background-color: transparent;

  & > * {
    position: relative;
  }

  .thread-message {
    margin: 0 0 0 1px;
  }
`;

export const MAIN_EDITOR_INPUT_ID = "main-editor-input";

export function Chat() {
  const hasLoop = useAppSelector((state) => !!state.session.loop);
  useApplyModeModel();
  // Planned compaction: the summary is prepared while the person is idle
  usePlannedCompaction();
  const dispatch = useAppDispatch();
  const reduxStore = useStore<RootState>();
  const onboardingCard = useOnboardingCard();
  const showSessionTabs = useAppSelector(
    (store) => store.config.config.ui?.showSessionTabs,
  );
  // Tabs come by themselves while another session is alive beside this one
  const hasHiddenSession = useAppSelector(
    (state) => Object.keys(state.runtimes.parked).length > 0,
  );
  const isStreaming = useAppSelector((state) => state.session.isStreaming);
  // A send found no model: said above the input until one is selected
  const [sentWithNoModel, setSentWithNoModel] = useState(false);
  const hasChatModel = useAppSelector(
    (state) => !!state.config.config.selectedModelByRole.chat,
  );
  useEffect(() => {
    if (hasChatModel) setSentWithNoModel(false);
  }, [hasChatModel]);
  const [stepsOpen] = useState<(boolean | undefined)[]>([]);
  const mainTextInputRef = useRef<HTMLInputElement>(null);
  const stepsDivRef = useRef<HTMLDivElement>(null);
  const scrollElement = useScrollBox(stepsDivRef);
  const tabsRef = useRef<HTMLDivElement>(null);
  const history = useAppSelector((state) => state.session.history);
  // A `system` item is not shown, so a row's place in the transcript can
  // differ from its place in the history. Nothing here writes one, but a
  // loaded session file is taken as it is, and Delete, Edit and "is last"
  // all act on the history index.
  const { transcriptItems, historyIndexOfRow } = useMemo(() => {
    const transcriptItems: typeof history = [];
    const historyIndexOfRow: number[] = [];
    history.forEach((item, index) => {
      if (item.message.role === "system") return;
      transcriptItems.push(item);
      historyIndexOfRow.push(index);
    });
    return { transcriptItems, historyIndexOfRow };
  }, [history]);
  const showChatScrollbar = useAppSelector(
    (state) => state.config.config.ui?.showChatScrollbar,
  );
  const codeToEdit = useAppSelector((state) => state.editModeState.codeToEdit);
  const isInEdit = useAppSelector((store) => store.session.isInEdit);

  const lastSessionId = useAppSelector((state) => state.session.lastSessionId);
  const lastSessionIdByWorkspace = useAppSelector(
    (state) => state.session.lastSessionIdByWorkspace,
  );
  const allSessionMetadata = useAppSelector(
    (state) => state.session.allSessionMetadata,
  );
  // "Last Session" reopens a session of this workspace (thunks/session.ts
  // loadLastSession), so it is offered only when this workspace has one
  const canReopenLastSession = useMemo(
    () =>
      lastSessionCandidates({
        byWorkspace: lastSessionIdByWorkspace,
        legacyLastSessionId: lastSessionId,
        sessions: allSessionMetadata,
        workspaceDirs: currentWorkspaceDirs(),
      }).length > 0,
    [lastSessionIdByWorkspace, lastSessionId, allSessionMetadata],
  );
  const loadingSessionId = useAppSelector(
    (state) => state.session.loadingSessionId,
  );
  const isResumingSession =
    history.length === 0 && !!loadingSessionId && !isInEdit;
  const hasDismissedExploreDialog = useAppSelector(
    (state) => state.ui.hasDismissedExploreDialog,
  );

  const { paused: autoScrollPaused, scrollToLatest } = useAutoScroll(
    stepsDivRef,
    history,
  );

  const {
    widget,
    highlights,
    open: findOpen,
  } = useFindWidget(stepsDivRef, tabsRef, isStreaming);

  const sendInput = useCallback(
    async (
      editorState: JSONContent,
      modifiers: InputModifiers,
      index?: number,
      editorToClearOnSend?: Editor,
    ) => {
      const stateSnapshot = reduxStore.getState();
      const isCurrentlyInEdit = stateSnapshot.session.isInEdit;

      // `/btw` is a side question: answer it now, even while the agent works,
      // and do not queue it or write it to the history.
      if (
        index === undefined &&
        !isCurrentlyInEdit &&
        isSideQuestion(editorState)
      ) {
        const parsed = parseSideQuestion(editorState);
        const question = parsed.kind === "question" ? parsed.question : "";
        void dispatch(askSideQuestion({ question }));
        editorToClearOnSend?.commands.clearContent(false);
        return;
      }

      // Typed while the agent works: queue it for when the turn ends, and
      // leave the running turn alone. A tool waiting for approval or already
      // running is work too, though nothing streams then: sending would
      // cancel the pending calls or start a second request beside the turn.
      if (agentIsWorking(stateSnapshot)) {
        if (index === undefined && !isCurrentlyInEdit) {
          dispatch(enqueueMessage({ editorState, modifiers }));
          editorToClearOnSend?.commands.clearContent(false);
        }
        return;
      }

      // The session on screen now: the turn goes on in it, whatever the
      // person does next (redux/thunks/sendSessionInput.ts)
      const outcome = dispatch(
        sendSessionInput(reduxStore.getState().session.id, {
          editorState,
          modifiers,
          index,
        }),
      );
      // A message that waits is cleared too: the queue holds it now
      if (outcome === "queued") {
        editorToClearOnSend?.commands.clearContent(false);
      } else if (outcome === "no-model") {
        // The editor is left as it is, so the message is not lost
        setSentWithNoModel(true);
      } else if (outcome === "sent") {
        editorToClearOnSend?.commands.clearContent(false);
      }
      if (outcome === "sent" || outcome === "edit-sent") {
        countMainTextEntry(dispatch);
      }
    },
    [dispatch, reduxStore],
  );

  // Messages queued while the agent worked (see QueuedMessages)
  const { mainEditor } = useMainEditor();
  const sendQueuedMessages = useCallback(
    async (ids?: string[]) => {
      const outcome = dispatch(
        sendQueuedSessionMessages(reduxStore.getState().session.id, ids),
      );
      if (outcome === "no-model") setSentWithNoModel(true);
      else if (outcome === "sent" || outcome === "edit-sent") {
        countMainTextEntry(dispatch);
      }
    },
    [dispatch, reduxStore],
  );

  // "Send now" while the agent works steers: the messages go in after the
  // running tool calls finish, without stopping the turn (Stop does that).
  // Otherwise, or when the reply is text with no tools, they go at turn end.
  const sendNowOrSteer = useCallback(
    (ids: string[]) => {
      const state = reduxStore.getState();
      const isAgentWorking =
        selectTurnBusy(state) ||
        selectCurrentToolCalls(state).some(
          (tc) =>
            tc.status === "generating" ||
            tc.status === "generated" ||
            tc.status === "calling",
        );
      if (isAgentWorking) {
        dispatch(steerQueuedMessages(ids));
      } else {
        void sendQueuedMessages(ids);
      }
    },
    [dispatch, reduxStore, sendQueuedMessages],
  );

  // "Steer now" while the model writes: end its reply where it is (what it
  // wrote stays, unfinished tool calls are cancelled) and send these at once,
  // instead of after the next tool round. Other queued messages keep waiting
  // for the end of the new turn. A non-terminal tool is never cut short. A
  // running terminal command is moved to the background first, then the turn
  // can take the queued message.
  const steerNow = useCallback(
    async (ids: string[]) => {
      const state = reduxStore.getState();
      const calling = selectCurrentToolCalls(state).filter(
        (tc) => tc.status === "calling",
      );
      if (calling.some((tc) => !isTerminalToolCall(tc))) {
        sendNowOrSteer(ids);
        return;
      }
      const callingTerminals = calling.filter(isTerminalToolCall);
      // Stop during the waits below pauses the queue. This path started
      // before Stop, so it must not send after that pause.
      const queuePaused = () => reduxStore.getState().session.isQueuePaused;
      if (callingTerminals.length > 0) {
        await Promise.all(
          callingTerminals.map((tc) =>
            dispatch(
              pinToShown(
                moveTerminalProcessToBackground({ toolCallId: tc.toolCallId }),
              ),
            ),
          ),
        );
        if (queuePaused()) return;
        const idsToWait = callingTerminals.map((tc) => tc.toolCallId);
        const resultsWritten = await waitForState(
          reduxStore,
          (next) =>
            next.session.isQueuePaused ||
            idsToWait.every(
              (toolCallId) =>
                findToolCallById(next.session.history, toolCallId)?.status !==
                  "calling" &&
                !!findChatHistoryItemByToolCallId(
                  next.session.history,
                  toolCallId,
                ),
            ),
          8000,
        );
        if (queuePaused()) return;
        if (!resultsWritten) {
          sendNowOrSteer(ids);
          return;
        }
        // The continuation starts the next request once the tool result is
        // in. Wait until that request is running, or until it has already
        // finished, so interrupt ends that request rather than racing it.
        const historyAfterResult = reduxStore.getState().session.history.length;
        await waitForState(
          reduxStore,
          (next) =>
            next.session.isQueuePaused ||
            next.session.isStreaming ||
            next.session.history.length > historyAfterResult,
          8000,
        );
        if (queuePaused()) return;
      } else if (!state.session.isStreaming) {
        sendNowOrSteer(ids);
        return;
      }
      if (queuePaused()) return;
      if (reduxStore.getState().session.isStreaming) {
        await dispatch(pinToShown(interruptStream()));
      }
      if (queuePaused()) return;
      await sendQueuedMessages(ids);
    },
    [dispatch, reduxStore, sendNowOrSteer, sendQueuedMessages],
  );

  // The queue is sent at the turn end by a driver (hooks/useRuntimeDrivers.tsx),
  // which runs for the session whether or not it is on screen
  const onQueuedSendNoModel = useCallback(() => setSentWithNoModel(true), []);

  const editQueuedMessage = useCallback(
    (message: QueuedMessage) => {
      if (!mainEditor) return;
      dispatch(removeQueuedMessage(message.id));
      if (mainEditor.isEmpty) {
        mainEditor.chain().setContent(message.editorState).focus("end").run();
      } else {
        // Ahead of anything already typed, as the queue was written first
        mainEditor
          .chain()
          .insertContentAt(0, message.editorState.content ?? [])
          .focus("end")
          .run();
      }
    },
    [dispatch, mainEditor],
  );

  useWebviewListener(
    "newSession",
    async () => {
      // unwrapResult(response) // errors if session creation failed
      mainTextInputRef.current?.focus?.();
    },
    [mainTextInputRef],
  );

  const isLastUserInput = useCallback(
    (index: number): boolean => {
      return !history
        .slice(index + 1)
        .some((entry) => entry.message.role === "user");
    },
    [history],
  );

  const renderChatHistoryItem = useCallback(
    (item: ChatHistoryItemWithMessageId, index: number) => {
      const {
        message,
        editorState,
        contextItems,
        appliedRules,
        toolCallStates,
      } = item;

      if (item.historyUnloaded) {
        return (
          <button
            type="button"
            className="mx-2 my-1 cursor-pointer border-none bg-transparent p-0 text-left text-xs text-description hover:underline"
            onClick={() => {
              const from = Math.max(0, index - 199);
              void dispatch(loadHistoryRange({ from, to: index + 1 }));
            }}
          >
            Load earlier messages
          </button>
        );
      }

      // Calculate once for the entire function
      const latestSummaryIndex = findLatestSummaryIndex(history);
      const isBeforeLatestSummary =
        latestSummaryIndex !== -1 && index < latestSummaryIndex;

      if (message.role === "user") {
        if (isBoundaryReport(message)) {
          return <BoundaryReportNotice text={renderChatMessage(message)} />;
        }
        if (isMcpAppTurn(message)) {
          const serverName =
            typeof message.metadata?.mcpServerName === "string"
              ? message.metadata.mcpServerName
              : "MCP app";
          return (
            <McpAppTurn
              serverName={serverName}
              text={renderChatMessage(message)}
            />
          );
        }
        return (
          <>
            <MessageTime
              at={item.createdAt}
              className="block px-2 text-right"
            />
            <ContinueInputBox
              onEnter={(editorState, modifiers) =>
                sendInput(editorState, modifiers, index)
              }
              isLastUserInput={isLastUserInput(index)}
              isMainInput={false}
              editorState={editorState ?? item.message.content}
              contextItems={contextItems}
              appliedRules={appliedRules}
              inputId={message.id}
            />
          </>
        );
      }

      if (message.role === "tool") {
        return null;
      }

      if (message.role === "assistant") {
        return (
          <>
            {/* Always render assistant content through normal path */}
            <div className="thread-message">
              <TimelineItem
                item={item}
                iconElement={
                  <ChatBubbleOvalLeftIcon width="16px" height="16px" />
                }
                open={
                  typeof stepsOpen[index] === "undefined"
                    ? true
                    : stepsOpen[index]!
                }
                onToggle={() => {}}
              >
                <StepContainer
                  index={index}
                  isLast={index === history.length - 1}
                  item={item}
                  latestSummaryIndex={latestSummaryIndex}
                />
              </TimelineItem>
            </div>

            {toolCallStates && (
              <ToolCallDiv
                toolCallStates={toolCallStates}
                historyIndex={index}
              />
            )}
          </>
        );
      }

      if (message.role === "thinking") {
        const thinkingContent = renderChatMessage(message);
        const thinkingInProgress = index === history.length - 1 && isStreaming;
        // An empty block (a model that hides its thinking) has nothing to
        // reopen once it is done; while it streams it still says "Thinking"
        if (!thinkingContent?.trim() && !thinkingInProgress) {
          return null;
        }
        return (
          <div className={isBeforeLatestSummary ? "opacity-50" : ""}>
            <ThinkingBlockPeek
              content={thinkingContent}
              redactedThinking={message.redactedThinking}
              index={index}
              prevItem={index > 0 ? history[index - 1] : null}
              inProgress={thinkingInProgress}
              signature={message.signature}
              isLatest={isLatestThought(history, index)}
            />
          </div>
        );
      }

      // Default case - regular assistant message
      return (
        <div className="thread-message">
          <TimelineItem
            item={item}
            iconElement={<ChatBubbleOvalLeftIcon width="16px" height="16px" />}
            open={
              typeof stepsOpen[index] === "undefined" ? true : stepsOpen[index]!
            }
            onToggle={() => {}}
          >
            <StepContainer
              index={index}
              isLast={index === history.length - 1}
              item={item}
              latestSummaryIndex={latestSummaryIndex}
            />
          </TimelineItem>
        </div>
      );
    },
    [sendInput, isLastUserInput, history, stepsOpen, isStreaming],
  );

  const showScrollbar = showChatScrollbar ?? window.innerHeight > 5000;
  // A part of the stack above the prompt that gives way in a short panel. It
  // starts from one row (22 px: its first line) and grows to its content
  // before the chat grows past 96 px, so it gives back all but that row
  // first; when even the row does not fit, the queue goes before the notices.
  const givesWay = (shrink: string) =>
    history.length > 0
      ? `thin-scrollbar relative max-h-max min-h-0 grow-[9999] basis-[22px] overflow-y-auto ${shrink}`
      : undefined;

  return (
    <QuestionPanelContext.Provider value={true}>
      {/* What goes on in each session without anyone looking: its queue, its Loop, its decision timers */}
      <RuntimeDrivers onNoModel={onQueuedSendNoModel} />
      {(!!showSessionTabs || hasHiddenSession) && !isInEdit && (
        <TabBar ref={tabsRef} onlyLive={!showSessionTabs} />
      )}
      {widget}

      <StepsDiv
        ref={stepsDivRef}
        role="region"
        aria-label="Conversation"
        className={`pt-[8px] ${showScrollbar ? "thin-scrollbar" : "no-scrollbar"} ${history.length > 0 ? "min-h-0 flex-[1_1_96px] overflow-y-scroll" : "shrink-0"}`}
      >
        {highlights}
        <ChatTranscript
          scrollElement={scrollElement}
          items={transcriptItems}
          stickToEnd={!autoScrollPaused && !findOpen}
          suspend={findOpen}
          itemKey={(item, index) =>
            item.message.id ?? `${item.message.role}-${index}`
          }
          renderItem={(item, row) => {
            const index = historyIndexOfRow[row] ?? row;
            return (
              <TranscriptMessage
                role={item.message.role}
                minHeight={index === history.length - 1 ? "200px" : 0}
              >
                <ErrorBoundary
                  fallbackRender={({ error }) => (
                    <MessageErrorFallback
                      error={error}
                      item={item}
                      position={row + 1}
                    />
                  )}
                >
                  {renderChatHistoryItem(item, index)}
                </ErrorBoundary>
                {index === history.length - 1 && <InlineErrorMessage />}
              </TranscriptMessage>
            );
          }}
        />
        <ResumeResponse />
        {/* Inside the scroll area, so it does not push the input down */}
        <ToolDialectNotice />
      </StepsDiv>
      <JumpToLatest paused={autoScrollPaused} scrollToLatest={scrollToLatest} />
      {/* The height budget of a short panel. With a chat on screen the parts
          below are laid out by the page itself ("contents"). The chat keeps
          96 px while these give way, in this order: what only informs, down
          to one row each, scrolling; a question, down to its answer controls
          and a line (QuestionPanel.tsx); then those rows. The approvals' list
          is sized by a sum (PendingToolCallToolbar.tsx). The prompt, the
          answer controls and the first approval's buttons do not give way. */}
      <div className={history.length > 0 ? "contents" : "relative shrink-0"}>
        <div
          data-testid="input-stack-notices"
          className={givesWay("shrink-[9999]")}
        >
          <SideQuestionNotice />
          <HiddenSessionsNotice />
          <StoppedChatsNotice />
          <PausedNotice />
          <CompactionHoldNotice />
          <CompactionPreparedNotice />
          <IdgafNotice />
          <CacheMissNotice />
          <ColdCacheNotice />
          <SessionLoadNotice />
          {sentWithNoModel && !hasChatModel && (
            <NoModelNotice onDismiss={() => setSentWithNoModel(false)} />
          )}
          <EditUndoLine />
          <InstructionFileNotice />
          <CachingOffNotice />
          <PendingToolChangesNotice />
          <SmallWindowNotice />
          <ModelConfigNotice />
          <LargeMessageNotice />
          {/* A loop shows its own plan in its panel */}
          {!hasLoop && <TaskListPanel />}
          <LoopInbox />
          <BackgroundCommandsIdleNotice />
          <AgentsList />
        </div>
        {/* An MCP server's form: oldest first, the rest wait behind it */}
        <McpElicitationPanel />
        {/* A loop asks through its Needs you tray, which holds the same questions */}
        {hasLoop ? <NeedsYouTray /> : <QuestionPanel />}
        <div
          data-testid="input-stack-queue"
          className={givesWay("shrink-[9999999]")}
        >
          <QueuedMessages
            onSendNow={sendNowOrSteer}
            onSteerNow={(ids) => void steerNow(ids)}
            onEdit={editQueuedMessage}
            onRemove={(id) => dispatch(removeQueuedMessage(id))}
            onMove={(id, to) => dispatch(moveQueuedMessage({ id, to }))}
          />
        </div>
        {/* Before a key stops the reply or a switch stops the agent */}
        <InterruptConfirm />
        <ContinueInputBox
          isMainInput
          isLastUserInput={false}
          onEnter={(editorState, modifiers, editor) =>
            sendInput(editorState, modifiers, undefined, editor)
          }
          inputId={MAIN_EDITOR_INPUT_ID}
        />

        <div
          style={{
            pointerEvents: isStreaming ? "none" : "auto",
          }}
        >
          <ChatDebugLog
            leading={
              history.length === 0 &&
              canReopenLastSession &&
              !isInEdit &&
              !isResumingSession ? (
                <NewSessionButton
                  onClick={async () => {
                    await dispatch(loadLastSession());
                  }}
                  className="flex items-center gap-2"
                >
                  <ArrowLeftIcon className="h-3 w-3" />
                  <span className="text-xs">Last Session</span>
                </NewSessionButton>
              ) : null
            }
          />
          <FatalErrorIndicator />
          {!hasDismissedExploreDialog && <ExploreDialogWatcher />}
          {isResumingSession && loadingSessionId ? (
            <ResumingSessionBody loadingSessionId={loadingSessionId} />
          ) : (
            history.length === 0 && (
              <EmptyChatBody showOnboardingCard={onboardingCard.show} />
            )
          )}
        </div>
      </div>
    </QuestionPanelContext.Provider>
  );
}
