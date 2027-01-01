import {
  ArrowLeftIcon,
  ChatBubbleOvalLeftIcon,
} from "@heroicons/react/24/outline";
import { Editor, JSONContent } from "@tiptap/react";
import { ChatHistoryItem, InputModifiers } from "core";
import { renderChatMessage } from "core/util/messageContent";
import {
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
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
import { useLoopDriver } from "../../hooks/useLoopDriver";
import { LargeMessageNotice } from "../../components/mainInput/LargeMessageNotice";
import { PendingToolChangesNotice } from "../../components/mainInput/PendingToolChangesNotice";
import { SideQuestionNotice } from "../../components/mainInput/SideQuestionNotice";
import { QueuedMessages } from "../../components/mainInput/QueuedMessages";
import { useMainEditor } from "../../components/mainInput/TipTapEditor";
import {
  mergeQueuedMessages,
  queuedMessagesToSend,
} from "../../components/mainInput/util/queuedMessages";
import { useOnboardingCard } from "../../components/OnboardingCard";
import StepContainer from "../../components/StepContainer";
import { TabBar } from "../../components/TabBar/TabBar";
import { IdeMessengerContext } from "../../context/IdeMessenger";
import { useApplyModeModel } from "../../hooks/useApplyModeModel";
import { usePlannedCompaction } from "../../redux/thunks/prepareCompaction";
import { useWebviewListener } from "../../hooks/useWebviewListener";
import { useAppDispatch, useAppSelector } from "../../redux/hooks";
import {
  selectCurrentToolCalls,
  selectDoneApplyStates,
  selectPendingToolCalls,
} from "../../redux/selectors/selectToolCalls";
import {
  cancelToolCall,
  ChatHistoryItemWithMessageId,
  clearQueuedMessagesSendRequest,
  enqueueMessage,
  newSession,
  pauseQueuedMessages,
  QueuedMessage,
  moveQueuedMessage,
  removeQueuedMessage,
  setEditUndo,
  setLoadingSessionId,
  setQueuePaused,
  steerQueuedMessages,
  takeQueuedMessages,
  updateToolCallOutput,
} from "../../redux/slices/sessionSlice";
import { streamEditThunk } from "../../redux/thunks/edit";
import { loadLastSession } from "../../redux/thunks/session";
import { streamResponseThunk } from "../../redux/thunks/streamResponse";
import { askSideQuestion } from "../../redux/thunks/askSideQuestion";
import { isSideQuestion, parseSideQuestion } from "../../util/sideQuestion";
import { keepReplacedTurns } from "../../redux/thunks/editCopy";
import ResumeResponse from "../../components/StepContainer/ResumeResponse";
import { ToolCallDiv } from "./ToolCallDiv";
import { McpAppTurn } from "./ToolCallDiv/McpAppTurn";
import { isMcpAppTurn } from "./ToolCallDiv/mcpAppTurnContent";

import { useStore } from "react-redux";
import FeedbackDialog from "../../components/dialogs/FeedbackDialog";

import { FatalErrorIndicator } from "../../components/config/FatalErrorNotice";
import InlineErrorMessage from "../../components/mainInput/InlineErrorMessage";
import { resolveEditorContent } from "../../components/mainInput/TipTapEditor/utils/resolveEditorContent";
import { setDialogMessage, setShowDialog } from "../../redux/slices/uiSlice";
import { RootState } from "../../redux/store";
import {
  findChatHistoryItemByToolCallId,
  findToolCallById,
} from "../../redux/util";
import { isTerminalToolCall } from "../../util/backgroundedTerminals";
import { interruptStream } from "../../redux/thunks/cancelStream";
import { moveTerminalProcessToBackground } from "../../redux/thunks/moveTerminalProcessToBackground";
import { getLocalStorage, setLocalStorage } from "../../util/localStorage";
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

/** Whether a send from the queue started a turn, parked, or was refused. */
type SendInputOutcome = "queued" | "started" | "held" | "rejected";

function agentIsWorking(state: RootState): boolean {
  return (
    state.session.isStreaming ||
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

/**
 * Resolves when streamResponseThunk has accepted the message (history grew
 * or a stream started), parked it in the compaction hold, or returned
 * without starting a turn. Does not wait for the reply to finish.
 */
function waitForSendOutcome(
  store: {
    getState: () => RootState;
    subscribe: (listener: () => void) => () => void;
  },
  thunkPromise: Promise<unknown>,
  historyLengthBefore: number,
): Promise<SendInputOutcome> {
  const read = (): SendInputOutcome | undefined => {
    const session = store.getState().session;
    if (session.compactionHold) return "held";
    if (session.isStreaming || session.history.length > historyLengthBefore) {
      return "started";
    }
    return undefined;
  };
  const immediate = read();
  if (immediate) return Promise.resolve(immediate);

  return new Promise((resolve) => {
    let settled = false;
    const finish = (outcome: SendInputOutcome) => {
      if (settled) return;
      settled = true;
      unsub();
      resolve(outcome);
    };
    const unsub = store.subscribe(() => {
      const outcome = read();
      if (outcome) finish(outcome);
    });
    void thunkPromise.finally(() => {
      finish(read() ?? "rejected");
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
  // Loop mode: take the next step whenever nothing is running
  useLoopDriver();
  const hasLoop = useAppSelector((state) => !!state.session.loop);
  useApplyModeModel();
  // Planned compaction: the summary is prepared while the person is idle
  usePlannedCompaction();
  const dispatch = useAppDispatch();
  const ideMessenger = useContext(IdeMessengerContext);
  const reduxStore = useStore<RootState>();
  const onboardingCard = useOnboardingCard();
  const showSessionTabs = useAppSelector(
    (store) => store.config.config.ui?.showSessionTabs,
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
    ): Promise<SendInputOutcome> => {
      const stateSnapshot = reduxStore.getState();
      const latestPendingToolCalls = selectPendingToolCalls(stateSnapshot);
      const latestPendingApplyStates = selectDoneApplyStates(stateSnapshot);
      const isCurrentlyInEdit = stateSnapshot.session.isInEdit;
      const codeToEditSnapshot = stateSnapshot.editModeState.codeToEdit;
      const selectedModelByRole =
        stateSnapshot.config.config.selectedModelByRole;
      const currentMode = stateSnapshot.session.mode;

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
        return "started";
      }

      // Typed while the agent works: queue it for when the turn ends, and
      // leave the running turn alone. A tool waiting for approval or already
      // running is work too, though nothing streams then: sending would
      // cancel the pending calls or start a second request beside the turn.
      if (agentIsWorking(stateSnapshot)) {
        if (index === undefined && !isCurrentlyInEdit) {
          dispatch(enqueueMessage({ editorState, modifiers }));
          editorToClearOnSend?.commands.clearContent(false);
          return "queued";
        }
        return "rejected";
      }

      // Sent while a saved session is still loading: the person has moved
      // on, so the load is dropped and cannot replace what they sent. With
      // an empty chat the current id may be the session being loaded, so
      // the message goes to a fresh session rather than over it. (Typing
      // already dropped it, useDropSessionLoadOnTyping; this is the backstop.)
      if (stateSnapshot.session.loadingSessionId && !isCurrentlyInEdit) {
        if (stateSnapshot.session.history.length === 0) {
          dispatch(newSession());
        } else {
          dispatch(setLoadingSessionId(undefined));
        }
      }

      // Cancel all pending tool calls
      latestPendingToolCalls.forEach((toolCallState) => {
        dispatch(
          cancelToolCall({
            toolCallId: toolCallState.toolCallId,
          }),
        );
      });

      // Reject all pending apply states
      latestPendingApplyStates.forEach((applyState) => {
        if (applyState.status !== "closed") {
          ideMessenger.post("rejectDiff", applyState);
        }
      });
      const model = isCurrentlyInEdit
        ? (selectedModelByRole.edit ?? selectedModelByRole.chat)
        : selectedModelByRole.chat;

      if (!model) {
        // The editor is left as it is, so the message is not lost
        setSentWithNoModel(true);
        return "rejected";
      }

      if (isCurrentlyInEdit && codeToEditSnapshot.length === 0) {
        return "rejected";
      }

      let outcome: SendInputOutcome = "started";
      if (isCurrentlyInEdit) {
        void dispatch(
          streamEditThunk({
            editorState,
            codeToEdit: codeToEditSnapshot,
          }),
        );
      } else {
        // An earlier message edited: what it replaces is kept (NI7). Any
        // other message ends the last edit's undo line.
        const before = stateSnapshot.session.history;
        if (index !== undefined && index < before.length) {
          void dispatch(keepReplacedTurns({ index, before }));
        } else if (stateSnapshot.session.editUndo) {
          dispatch(setEditUndo(undefined));
        }
        const historyLengthBefore =
          reduxStore.getState().session.history.length;
        const pending = dispatch(
          streamResponseThunk({
            editorState,
            modifiers,
            index,
            // A new message from the input may wait before a forced re-read
            holdBeforeForcedReread: index === undefined,
          }),
        );
        outcome = await waitForSendOutcome(
          reduxStore,
          pending,
          historyLengthBefore,
        );

        if (editorToClearOnSend && outcome !== "rejected") {
          editorToClearOnSend.commands.clearContent(false);
        }
      }

      // Increment localstorage counter for popup
      const currentCount = getLocalStorage("mainTextEntryCounter");
      if (currentCount) {
        setLocalStorage("mainTextEntryCounter", currentCount + 1);
        if (currentCount === 300) {
          dispatch(setDialogMessage(<FeedbackDialog />));
          dispatch(setShowDialog(true));
        }
      } else {
        setLocalStorage("mainTextEntryCounter", 1);
      }
      return outcome;
    },
    [dispatch, ideMessenger, reduxStore],
  );

  // Messages queued while the agent worked (see QueuedMessages)
  const { mainEditor } = useMainEditor();
  const isQueueSendRequested = useAppSelector(
    (state) => state.session.isQueueSendRequested,
  );
  const isQueuePaused = useAppSelector((state) => state.session.isQueuePaused);
  const compactionHold = useAppSelector(
    (state) => state.session.compactionHold,
  );
  // Queue chips kept while a compaction hold shows the same text
  const heldQueueIdsRef = useRef<string[] | null>(null);

  const sendQueuedMessages = useCallback(
    async (ids?: string[]) => {
      // Loop answers are steered into the item's run (or kept for its next
      // one by the loop), never sent as a turn of their own. Without ids one
      // message goes and the rest wait for the end of its turn.
      const all = reduxStore.getState().session.queuedMessages;
      const chosen = queuedMessagesToSend(all, ids);
      const merged = mergeQueuedMessages(chosen);
      if (!merged) return;

      const outcome = await sendInput(merged.editorState, merged.modifiers);
      if (outcome === "started") {
        if (chosen.length === all.length) {
          dispatch(takeQueuedMessages());
        } else {
          chosen.forEach((m) => dispatch(removeQueuedMessage(m.id)));
          // This request is answered; the end of the turn it starts asks again
          dispatch(clearQueuedMessagesSendRequest());
        }
        return;
      }
      // Busy, no model, or a compaction hold: keep the chips. The hold also
      // carries the text until Compact now or Continue anyway starts the turn.
      dispatch(clearQueuedMessagesSendRequest());
      dispatch(pauseQueuedMessages());
      if (outcome === "held") {
        heldQueueIdsRef.current = chosen.map((m) => m.id);
      }
    },
    [dispatch, reduxStore, sendInput],
  );

  // "Send now" while the agent works steers: the messages go in after the
  // running tool calls finish, without stopping the turn (Stop does that).
  // Otherwise, or when the reply is text with no tools, they go at turn end.
  const sendNowOrSteer = useCallback(
    (ids: string[]) => {
      const state = reduxStore.getState();
      const isAgentWorking =
        state.session.isStreaming ||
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
      if (callingTerminals.length > 0) {
        await Promise.all(
          callingTerminals.map((tc) =>
            dispatch(
              moveTerminalProcessToBackground({ toolCallId: tc.toolCallId }),
            ),
          ),
        );
        const idsToWait = callingTerminals.map((tc) => tc.toolCallId);
        const resultsWritten = await waitForState(
          reduxStore,
          (next) =>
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
            next.session.isStreaming ||
            next.session.history.length > historyAfterResult,
          8000,
        );
      } else if (!state.session.isStreaming) {
        sendNowOrSteer(ids);
        return;
      }
      if (reduxStore.getState().session.isStreaming) {
        await dispatch(interruptStream());
      }
      await sendQueuedMessages(ids);
    },
    [dispatch, reduxStore, sendNowOrSteer, sendQueuedMessages],
  );

  useEffect(() => {
    if (isQueuePaused || !isQueueSendRequested || isStreaming) return;
    // Approval wait and a running tool are not a turn end: sending would
    // cancel pending calls or start a second request
    if (agentIsWorking(reduxStore.getState())) return;
    void sendQueuedMessages();
  }, [
    isQueuePaused,
    isQueueSendRequested,
    isStreaming,
    sendQueuedMessages,
    reduxStore,
  ]);

  // Hold took the queued text; once Compact now or Continue anyway starts
  // the turn, those chips can leave the queue
  useEffect(() => {
    const ids = heldQueueIdsRef.current;
    if (!ids || compactionHold || !isStreaming) return;
    ids.forEach((id) => dispatch(removeQueuedMessage(id)));
    heldQueueIdsRef.current = null;
    if (reduxStore.getState().session.queuedMessages.length === 0) {
      dispatch(takeQueuedMessages());
    } else {
      dispatch(setQueuePaused(false));
    }
  }, [compactionHold, isStreaming, dispatch, reduxStore]);

  const editQueuedMessage = useCallback(
    (message: QueuedMessage) => {
      dispatch(removeQueuedMessage(message.id));
      if (!mainEditor) return;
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

  // Handle partial tool call output for streaming updates
  useWebviewListener(
    "toolCallPartialOutput",
    async (data) => {
      // Update tool call output in Redux store
      dispatch(
        updateToolCallOutput({
          toolCallId: data.toolCallId,
          contextItems: data.contextItems,
        }),
      );
    },
    [dispatch],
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

      // Calculate once for the entire function
      const latestSummaryIndex = findLatestSummaryIndex(history);
      const isBeforeLatestSummary =
        latestSummaryIndex !== -1 && index < latestSummaryIndex;

      if (message.role === "user") {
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
      {!!showSessionTabs && !isInEdit && <TabBar ref={tabsRef} />}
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
