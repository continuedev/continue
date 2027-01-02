import type { ToolDialectSetting } from "@continuedev/config-yaml";
import {
  ActionReducerMapBuilder,
  AsyncThunk,
  PayloadAction,
  createSelector,
  createSlice,
} from "@reduxjs/toolkit";
import { JSONContent } from "@tiptap/react";
import type { CompactionPlan } from "core/util/compactionPlan";
import {
  ApplyState,
  AssistantChatMessage,
  BaseSessionMetadata,
  ChatHistoryItem,
  ChatMessage,
  ContextItem,
  ContextItemWithId,
  FileCheckpoint,
  FileSymbolMap,
  InputModifiers,
  LoopState,
  McpUiState,
  MessageModes,
  PromptLog,
  PromptProgress,
  RemovedByUser,
  RetryNotice,
  RuleMetadata,
  Session,
  SessionEnvironment,
  SessionUsage,
  SubagentRunState,
  TaskPlan,
  ThinkingChatMessage,
  Tool,
  ToolArgRepair,
  ToolCallDelta,
  ToolCallState,
  TurnCheckpoint,
  TurnInterruption,
  Usage,
} from "core";
import { mergeReasoningDetails } from "core/llm/openaiTypeConverters";
import {
  isPhantomToolCall,
  matchStreamedToolCall,
} from "core/tools/streamedToolCalls";
import {
  argumentTypeRecoveries,
  toolNameRecovery,
  withRecoveries,
} from "core/tools/callRecovery";
import { arrivalRepair } from "../../util/toolCallState";
import {
  newOutputMeter,
  noteOutputMessages,
  type OutputMeter,
} from "core/llm/outputRate";
import { addRequestUsage } from "core/llm/utils/sessionUsage";
import { addFileSnapshot } from "core/util/checkpoints";
import { NEW_SESSION_TITLE } from "core/util/constants";
import {
  CHECKPOINT_TOOL_NAMES,
  checkpointIndex,
  withCheckpointIndex,
} from "core/util/historyCheckpoint";
import {
  DROPPED_PROMPT_MARKER,
  keepLatestPromptOnly,
  withoutPromptKeepingHash,
} from "core/util/promptLogs";
import { isBoundaryReport } from "core/util/boundaryReports";
import { restoreLoop } from "core/util/loopMode";
import {
  renderChatMessage,
  renderContextItems,
} from "core/util/messageContent";
import { isTaskPlan } from "core/util/taskPlan";
import { findUriInDirs, getUriPathBasename } from "core/util/uri";
import { findLastIndex } from "lodash";
import { v4 as uuidv4 } from "uuid";
import { type InlineErrorMessageType } from "../../components/mainInput/InlineErrorMessage";
import { toolCallCtxItemToCtxItemWithId } from "../../pages/gui/ToolCallDiv/utils";
import { appendLedger, type CacheLedgerEntry } from "../../util/cacheLedger";
import {
  INITIAL_PROMPT_CACHE_STATE,
  type PromptCacheKey,
  type PromptCacheMiss,
  type PromptCacheSessionState,
} from "../../util/promptCache";
import { appendFailure, type RequestFailure } from "../../util/requestFailures";
import {
  currentWorkspaceDirs,
  rememberLastSession,
  workspaceKey,
} from "../../util/sessionWorkspace";
import { markTurnCutOffOnLoad } from "../../util/resumeTurn";
import { historyKey } from "../../util/selectiveCompaction";
import { interruptSubagentRuns } from "../../util/subagents/interrupt";
import { abortLoopWorkers } from "../../util/subagents/loopWorkers";
import { addToolCallDeltaToState, isEditTool } from "../../util/toolCallState";
import { liftUnopenedThinking } from "../../util/unopenedThinking";
import { addRuntimeCases, type RunControl } from "../sessions/runtime";
import { RootState } from "../store";
import { streamResponseThunk } from "../thunks/streamResponse";
import type { ToolCheckStep } from "../thunks/toolCheck";
import { findChatHistoryItemByToolCallId, findToolCallById } from "../util";

/**
 * Helper function to filter out duplicate edit/search-replace tool calls.
 * Only keeps the first occurrence of edit tools.
 *
 * We don't support multiple parallel apply calls - see tool definitions for
 * instructions we provide to models to prevent this behavior.
 */
function filterMultipleEditToolCalls(
  toolCalls: ToolCallDelta[],
): ToolCallDelta[] {
  let hasSeenEditTool = false;

  return toolCalls.filter((toolCall) => {
    if (toolCall.function?.name && isEditTool(toolCall.function?.name)) {
      if (hasSeenEditTool) {
        return false; // Skip this duplicate edit tool
      }
      hasSeenEditTool = true;
    }

    return true;
  });
}

/**
 * Initializes tool call states for a new message containing tool calls.
 * This function is called when we receive a complete message with tool calls,
 * typically in non-streaming scenarios or when processing the first chunk
 * of a streaming message that contains tool calls.
 *
 * @param message - The chat message containing tool calls to process
 * @param lastItem - The chat history item to attach tool call states to
 */
export function handleToolCallsInMessage(
  message: ChatMessage,
  lastItem: ChatHistoryItemWithMessageId,
): void {
  if (
    (message.role === "assistant" || message.role === "thinking") &&
    message.toolCalls?.length
  ) {
    // Filter out duplicate edit/search-replace tool calls - only keep the first one
    const filteredToolCalls = filterMultipleEditToolCalls(message.toolCalls);

    // Initialize tool call states for each filtered tool call in the message
    // Each tool call gets its own state to track generation/execution progress
    lastItem.toolCallStates = filteredToolCalls.map((toolCallDelta) =>
      addToolCallDeltaToState(toolCallDelta, undefined),
    );

    // Update the message's toolCalls array to reflect the processed tool calls
    // We can safely cast because we verified the role above
    const curMessage = lastItem.message as
      AssistantChatMessage | ThinkingChatMessage;
    curMessage.toolCalls = lastItem.toolCallStates.map(
      (state) => state.toolCall,
    );
  }
}

/**
 * Applies a single tool call delta to the tool call states array.
 *
 * This function handles the core logic for OpenAI-style tool call streaming where:
 * - Initial tool calls come with full details (ID, name, arguments)
 * - Subsequent argument fragments come without IDs and need to update the most recent tool call
 * - Multiple parallel tool calls can be streamed simultaneously
 *
 * @param toolCallDelta - The incoming tool call delta from the LLM stream
 * @param toolCallStates - Array of existing tool call states (modified in place)
 */
function applyToolCallDelta(
  toolCallDelta: ToolCallDelta,
  toolCallStates: ToolCallState[],
): void {
  // By id, then by index, else a fragment of a call already open; only a
  // delta with a name starts a call (core/tools/streamedToolCalls.ts). A
  // fragment that matched nothing used to become a call with no name.
  const { at, dropId } = matchStreamedToolCall(
    toolCallDelta,
    toolCallStates.map((state) => ({
      id: state.toolCallId,
      index: state.index,
      name: state.toolCall.function.name,
    })),
  );
  const delta = dropId ? { ...toolCallDelta, id: undefined } : toolCallDelta;
  const existingState = at >= 0 ? toolCallStates[at] : undefined;
  const updatedState = addToolCallDeltaToState(delta, existingState);
  if (at >= 0) {
    toolCallStates[at] = updatedState;
  } else {
    toolCallStates.push(updatedState);
  }
}

/**
 * The calls of the item before `lastItem` (back to the person's last
 * message) that holds the open call `id`: a fragment that carries the id and
 * no name belongs to it, whatever has been put into the history since (a
 * reasoning chunk, a tool result). Undefined when no open call has the id.
 */
function openCallsHolding(
  history: ChatHistoryItemWithMessageId[] | undefined,
  lastItem: ChatHistoryItemWithMessageId,
  id: string,
): ToolCallState[] | undefined {
  if (!history || !id) return undefined;
  for (let i = history.lastIndexOf(lastItem) - 1; i >= 0; i--) {
    const item = history[i];
    if (item.message.role === "user") return undefined;
    if (
      item.toolCallStates?.some(
        (s) => s.toolCallId === id && s.status === "generating",
      )
    ) {
      return item.toolCallStates;
    }
  }
  return undefined;
}

/**
 * The tool calls already open in this reply, before `lastItem`: a reasoning
 * chunk that arrives in the middle of a call starts a new history item, and
 * the call's next fragments, which carry no name, belong to the call in the
 * item before it, not to a new call in this one.
 */
function openCallsOfReply(
  history: ChatHistoryItemWithMessageId[] | undefined,
  lastItem: ChatHistoryItemWithMessageId,
): ToolCallState[] | undefined {
  if (!history) return undefined;
  const end = history.lastIndexOf(lastItem);
  for (let i = end - 1; i >= 0; i--) {
    const item = history[i];
    const role = item.message.role;
    if (role !== "assistant" && role !== "thinking") return undefined;
    if (item.toolCallStates?.length) {
      return item.toolCallStates.some((s) => s.status === "generating")
        ? item.toolCallStates
        : undefined;
    }
  }
  return undefined;
}

/**
 * A batch of the current request's stream arrived
 * (SessionState.streamActivity). `messages` are the batch's chunks of the
 * reply: what they add is counted for the live output rate
 * (core/llm/outputRate.ts), sizes and times only.
 */
function noteStreamData(state: SessionState, messages?: ChatMessage[]): void {
  const activity = state.streamActivity;
  if (activity && activity.endedAt === undefined) {
    const now = Date.now();
    activity.lastDataAt = now;
    if (messages?.length) {
      noteOutputMessages((activity.output ??= newOutputMeter()), now, messages);
    }
  }
}

/**
 * Handles incremental updates to tool calls during streaming responses.
 * This function processes streaming deltas for tool calls, updating existing
 * tool call states or creating new ones as needed. It uses ID-based matching
 * to ensure tool call updates are applied to the correct tool call state.
 *
 * @param message - The streaming message chunk containing tool call deltas
 * @param lastItem - The chat history item containing existing tool call states
 */
export function handleStreamingToolCallUpdates(
  message: ChatMessage,
  lastItem: ChatHistoryItemWithMessageId,
  history?: ChatHistoryItemWithMessageId[],
): void {
  if (
    message.role === "assistant" &&
    message.toolCalls?.length &&
    lastItem.message.role === "assistant"
  ) {
    // Start with existing tool call states or empty array if none exist
    const existingToolCallStates = lastItem.toolCallStates || [];
    const updatedToolCallStates: ToolCallState[] = [...existingToolCallStates];

    // Filter out duplicate edit/search-replace tool calls - only keep the first one
    const filteredToolCalls = filterMultipleEditToolCalls(message.toolCalls);

    // Process each filtered tool call delta, matching by ID to update the correct state
    filteredToolCalls.forEach((toolCallDelta) => {
      if (
        !toolCallDelta.function?.name &&
        toolCallDelta.id &&
        !updatedToolCallStates.some((s) => s.toolCallId === toolCallDelta.id)
      ) {
        // By id first: the call it continues may be in an earlier item, with
        // other items (a tool result, reasoning) between
        const holder = openCallsHolding(history, lastItem, toolCallDelta.id);
        if (holder) {
          applyToolCallDelta(toolCallDelta, holder);
          const holderMessage = history!.find(
            (item) => item.toolCallStates === holder,
          )?.message;
          if (holderMessage?.role === "assistant") {
            holderMessage.toolCalls = holder.map((state) => state.toolCall);
          }
          return;
        }
      }
      if (updatedToolCallStates.length === 0 && !toolCallDelta.function?.name) {
        const earlier = openCallsOfReply(history, lastItem);
        if (earlier) {
          applyToolCallDelta(toolCallDelta, earlier);
          const earlierMessage = history!.find(
            (item) => item.toolCallStates === earlier,
          )?.message;
          if (earlierMessage?.role === "assistant") {
            earlierMessage.toolCalls = earlier.map((state) => state.toolCall);
          }
          return;
        }
      }
      applyToolCallDelta(toolCallDelta, updatedToolCallStates);
    });

    // Replace the entire tool call states array with the updated version
    lastItem.toolCallStates = updatedToolCallStates;

    // Update the message's toolCalls array to reflect current tool call states
    (lastItem.message as any).toolCalls = updatedToolCallStates.map(
      (state) => state.toolCall,
    );
  }
}

/**
 * Planned compaction (C105): the summary of a plan's span, made in the
 * background while the person was idle (thunks/prepareCompaction.ts). It is
 * used only while `planId` is the current plan's id, so any edit to the span
 * makes it unusable.
 */
export interface PreparedCompaction {
  sessionId: string;
  planId: string;
  spanStart: number;
  spanEnd: number;
  status: "running" | "ready";
  /** The request to abort while running. */
  requestId?: string;
  /** Set when ready: what "Compact now" saves on item `spanEnd - 1`. */
  summary?: string;
  preparedAt?: number;
  /**
   * The pre-warm of the compacted prompt (C106): "done" when the local server
   * has read it, so applying the summary re-reads nothing; "skipped" with why.
   */
  prewarm?: {
    status: "running" | "done" | "skipped";
    requestId?: string;
    detail?: string;
  };
  /** "Not now": the summary is not applied at the next turn (Compact now still uses it). */
  dismissed?: boolean;
}

/**
 * The forced-path hold (C108, util/compactionHold.ts): a message that would
 * take the prompt past the force threshold with no summary ready waits here
 * until the person chooses Compact now or Continue anyway.
 */
export interface CompactionHoldState {
  /** Tells this hold apart from an earlier one in the same chat */
  id: string;
  planId: string;
  /** Tokens after the head the forced drop would read again */
  rereadTokens: number;
  /** A summary is ready: Compact now saves it with no request */
  prepared?: boolean;
  /** The last request was already pruned to fit */
  pruned?: boolean;
  /** The window the hold is a percent of. */
  contextLength?: number;
  /** The prompt, with the waiting message, as a percent of that window. */
  percent?: number;
  /** 128,000 is standing in because no window is published for this model. */
  contextLengthUnknown?: boolean;
  editorState: JSONContent;
  modifiers: InputModifiers;
  index?: number;
}

/**
 * Saves a prepared summary on item `index`, as core's compactConversation
 * does, and resets what a reloaded session starts without (loadSession,
 * newSession): the prompt cache record, the held tool list and the
 * reasoning cut. Shared by the reducer and the pre-warm (C106), so the
 * pre-warmed request and the next real one are built from the same state.
 */
export function applySummaryToSession(
  state: SessionState,
  index: number,
  summary: string,
): void {
  const item = state.history[index];
  if (!item) {
    throw new Error(`No message ${index} in this session to compact at`);
  }
  state.history[index] = {
    ...item,
    // With the results it replaced that recall still returns, as core
    // saves it (historyCheckpoint.ts)
    conversationSummary: withCheckpointIndex(
      summary,
      checkpointIndex(state.history, index, CHECKPOINT_TOOL_NAMES),
    ),
    // Reasoning minted before this point saw the summarised turns (C104)
    conversationSummaryHistoryLength: state.history.length,
  };
  state.promptCache = { ...INITIAL_PROMPT_CACHE_STATE };
  // The last request counted the conversation before this summary.
  if (state.usage?.lastRequest) {
    state.usage = { ...state.usage, lastRequest: undefined };
  }
  state.contextPercentage = undefined;
  state.sentToolList = undefined;
  state.applyToolChangesNext = undefined;
  state.toolChangeChoiceMade = undefined;
  state.thinkingCutAt = undefined;
  state.isPruned = false;
  state.contextRemovalUndo = undefined;
  state.compactionPlan = undefined;
  state.preparedCompaction = undefined;
  state.compactionHold = undefined;
}

/** The end of a call's run, for the duration shown beside it. */
function endToolCallTiming(toolCallState: { endedAt?: number }): void {
  toolCallState.endedAt ??= Date.now();
}

// We need this to handle reorderings (e.g. a mid-array deletion) of the messages array.
// The proper fix is adding a UUID to all chat messages, but this is the temp workaround.
export type ChatHistoryItemWithMessageId = ChatHistoryItem & {
  message: ChatMessage & { id: string };
};

/** What Undo after an edit of an earlier message needs (NI7). */
export interface EditUndo {
  /** The history before the edit, every item as it was */
  before: ChatHistoryItemWithMessageId[];
  /** The index of the edited message */
  index: number;
  /** How many messages the edit replaced: the edited one and every later one */
  replaced: number;
  /** The session the replaced turns were saved to, in History */
  copySessionId: string;
  copyTitle: string;
  /** Whether the copy reached the disk; "pending" until the save answers */
  saved: "pending" | "saved" | "failed";
}

/** One running compaction. `spanTokens` is absent when it was not known. */
export interface CompactionProgress {
  startedAt: number;
  spanTokens?: number;
  /** The summary request Stop aborts; absent when none was sent. */
  requestId?: string;
}

/**
 * Every field is classified as the window's or the session's in
 * `SESSION_FIELD_SCOPE` (redux/sessions/runtime.ts); a new field fails the
 * type check there until it is classified.
 */
export type SessionState = {
  /**
   * The session left last, in any window: the webview's storage is shared by
   * every window. Kept to show the reopen action; which session it reopens
   * comes from `lastSessionIdByWorkspace`.
   */
  lastSessionId?: string;
  /** The session left last in each workspace, by `workspaceKey` */
  lastSessionIdByWorkspace?: Record<string, string>;
  /**
   * The folder the open session belongs to: its saved `workspaceDirectory`,
   * or this window's first folder for a new one. Persisted with `id`, so at
   * start-up the webview can tell, before asking the IDE, whether the stored
   * session is one this window will reopen (restoreWorkspaceSession).
   */
  sessionWorkspaceDirectory?: string;
  /**
   * Set while a saved session is being fetched from the IDE. A large session
   * can take a while, and until it arrives `history` is empty, so the chat
   * shows a resuming view instead of the conversation starters. Any
   * `newSession` clears it, so a slow load the user has moved on from is
   * dropped rather than replacing what they are doing.
   */
  loadingSessionId?: string;
  /** A short note when a session could not be opened (missing, trashed) */
  sessionLoadNotice?: string;
  isSessionMetadataLoading: boolean;
  allSessionMetadata: BaseSessionMetadata[];
  history: ChatHistoryItemWithMessageId[];
  isStreaming: boolean;
  title: string;
  id: string;
  streamAborter: AbortController;
  mainEditorContentTrigger?: JSONContent | undefined;
  symbols: FileSymbolMap;
  mode: MessageModes;
  isInEdit: boolean;
  codeBlockApplyStates: {
    states: ApplyState[];
    curIndex: number;
  };
  newestToolbarPreviewForInput: Record<string, string>;
  hasReasoningEnabled?: boolean;
  /** What Auto learned about this session's pauses; see util/promptCache.ts. */
  promptCache?: PromptCacheSessionState;
  /**
   * Models seen writing a tool call as text this session, by model title. An
   * entry is added once and never replaced, so the notice shows once per model.
   */
  toolDialectNotices?: Record<
    string,
    { dialect: ToolDialectSetting; dismissed: boolean }
  >;
  /**
   * How far a local server is in reading the current request's prompt, while
   * it says so (llama.cpp's prompt_progress). Not saved.
   */
  promptProgress?: PromptProgress;
  /** The reply is held while recovery looks for a tool call written as text */
  recoveryHold?: boolean;
  /**
   * The current request failed in a way worth retrying and core waits before
   * the next try (core/llm/retryNotice.ts): which try, of how many, why, and
   * when the wait ends on this client's clock. Not saved.
   */
  retryNotice?: RetryNoticeState;
  /**
   * From Enter until the request is handed to the model: the turn can be
   * stopped, and a message typed now waits in the queue
   */
  preparing?: PreparingState;
  /** Requests to the extension that have not answered yet */
  pendingWaits?: PendingWait[];
  /**
   * The current model request's clock, for the activity line above the input
   * (util/streamActivity.ts): when it was sent, when the last batch of the
   * stream arrived and when the stream ended. Not saved.
   */
  streamActivity?: StreamActivityState;
  /**
   * For a model with routes: the account that answered the last request.
   * Not saved.
   */
  answeredRoute?: { model: string; route: string };
  isPruned?: boolean;
  contextPercentage?: number;
  /**
   * What "Choose what to keep" changed since the last request was sent, so it
   * can be undone: each changed item's marks before the first change, by
   * message id. Until the next request the prompt cache still holds the
   * conversation as it was, so undoing costs nothing. Cleared when a request
   * is sent and with the session. Not saved.
   */
  contextRemovalUndo?: ContextRemovalUndo;
  /**
   * The last edit of an earlier message (NI7): the conversation as it was
   * before the edit replaced its tail, kept for Undo, and the saved copy of
   * it in History. Cleared by the next message, a dismiss and the session.
   * Not saved: the copy is.
   */
  editUndo?: EditUndo;
  /**
   * The tool list the last request offered, before model overrides and tool
   * search, and the context it was offered in (core/tools/toolListHold.ts).
   * While the prompt cache is warm a change to the list waits and requests
   * keep offering this one (C80, C88). Not saved: a loaded session starts
   * from the current list.
   */
  sentToolList?: { key: string; tools: Tool[] };
  /**
   * On a model with preserved thinking's prefix check, the history length at
   * the last request that changed the tool list: reasoning from before it is
   * no longer sent (core/tools/toolListHold.ts, thinkingCutAfterToolChange).
   * Not saved.
   */
  thinkingCutAt?: number;
  /** "Apply now": the next request takes the current tool list. Not saved. */
  applyToolChangesNext?: boolean;
  /**
   * The pending tool changes (toolChangesId) the person chose to leave for a
   * cold cache, so the choice is not offered again for the same set. Not saved.
   */
  toolChangeChoiceMade?: string;
  /** Tokens and estimated cost of this session's requests, saved with it. */
  usage?: SessionUsage;
  inlineErrorMessage?: InlineErrorMessageType;
  /**
   * Compactions in flight, by message index: when each began and, when the
   * plan that started it said so, how many tokens it summarises. Not saved.
   */
  compactionLoading: Record<number, CompactionProgress>;
  /**
   * Planned compaction (C103): the plan for this conversation, passed back to
   * the planner so its boundary stays put. Kept by prepareCompaction while
   * nothing streams. Not saved: a loaded session plans again.
   */
  compactionPlan?: CompactionPlan;
  /** The summary prepared for `compactionPlan` (C105). Not saved. */
  preparedCompaction?: PreparedCompaction;
  /** A message held before a forced re-read (C108). Not saved. */
  compactionHold?: CompactionHoldState;
  /** The plan whose hold was answered with Continue anyway: not held again. */
  compactionHoldContinued?: string;
  /** The plan whose prepared notice said pre-warm is off: said once a session. */
  prewarmOffNoted?: string;
  /** Pre-edit file snapshots for "Restore to here"; see core/util/checkpoints.ts */
  checkpoints: TurnCheckpoint[];
  /** The agent's task list, saved with the session; see core/util/taskPlan.ts */
  taskPlan?: TaskPlan;
  /** URI of the plan file this session works from; see core/util/planFile.ts */
  planFile?: string;
  /**
   * What the model is told about the machine and workspace, gathered by core
   * once for the session and saved with it; see core/util/environmentSession.ts
   */
  environment?: SessionEnvironment;
  /**
   * Set when core answered that the environment disclosure is off
   * (`environment.detail: off`, `CONTINUOUS_ENV_DISCLOSURE=legacy`): the
   * setting that turned it off. Requests are then built as before the
   * disclosure; a saved environment is kept, not used. Not saved.
   */
  environmentOff?: string;
  /** Loop mode's state, saved with the session; see core/util/loopMode.ts */
  loop?: LoopState;
  /**
   * The person chose Loop in the mode picker. Not a mode: the turns stay
   * Plan (the first message plans) and Agent (the items). With it set, a
   * presented plan starts the loop by itself. Saved with the session.
   */
  loopRequested?: boolean;
  /** The session this one was forked from; saved with it (forkSession). */
  forkedFrom?: Session["forkedFrom"];
  /**
   * The mode picked while a loop item ran: the loop stops after the item and
   * the mode is taken then, so the item finishes in its own mode.
   */
  modeAfterLoop?: MessageModes;
  /** Messages typed while the agent was working, sent when the turn ends */
  queuedMessages: QueuedMessage[];
  /** Stop, an error or a new session pauses the queue until it is sent by hand */
  isQueuePaused: boolean;
  /** Set when a turn ends; the chat view then sends the queue and clears it */
  isQueueSendRequested: boolean;
  /** Pause, Resume and slot waits for this session (MS1). Never persisted. */
  run?: RunControl;
  /** This session's own chat model, when it has one (MS1). */
  modelTitle?: string;
};

export interface ContextRemovalUndo {
  /** Marks before the first change since the last request; null for none. */
  previous: Record<string, RemovedByUser | null>;
  /** Estimated tokens taken out of the context (negative when put back). */
  removedTokens: number;
}

export interface QueuedMessage {
  id: string;
  editorState: JSONContent;
  modifiers: InputModifiers;
  /**
   * "Send now" while the agent works: delivered after the tool calls that are
   * running finish, before the next model request, instead of at turn end.
   */
  steer?: boolean;
  /**
   * Loop mode: this is the person's answer to a question of the running item
   * (LoopAnswer.id). It is only ever steered in; the turn-end send skips it.
   */
  loopAnswerId?: string;
}

/** See SessionState.retryNotice */
export interface RetryNoticeState extends RetryNotice {
  /** When the wait ends (client clock): the notice's arrival plus `waitMs` */
  deadline: number;
  /**
   * The webview itself waits, between two requests (streamThunkWrapper): the
   * turn is not streaming, Stop ends the wait and "Retry now" cuts it short
   */
  local?: boolean;
}

/** A request to the extension the turn waits on (thunks/turnWaits.ts) */
export interface PendingWait {
  /** The tool call's id, or "compile" */
  id: string;
  kind: "compile" | "call";
  /** When the person is next told that it has not answered (client clock) */
  askAt: number;
}

/** See SessionState.preparing */
export interface PreparingState {
  since: number;
  /** The person's message is in the history, so Stop takes it back from there */
  messageAdded?: boolean;
}

/** See SessionState.streamActivity */
export interface StreamActivityState {
  /** The request was handed to the IDE (client clock) */
  sentAt: number;
  /** The last batch of the stream arrived: text, a tool call or prompt progress */
  lastDataAt?: number;
  /** The stream ended; tool calls may still be checked or run */
  endedAt?: number;
  /**
   * What the reply has delivered, for the live output rate on the activity
   * line (core/llm/outputRate.ts): counts and arrival times of the last few
   * seconds, never text
   */
  output?: OutputMeter;
  /**
   * The provider sends a tool call only once it is complete (Ollama, Gemini),
   * so a long call shows nothing until it arrives
   */
  toolCallsArriveWhole?: boolean;
  /** How long the stream may stay silent before the turn ends (streamDeadline) */
  silenceLimitMs?: number;
  /**
   * After the stream ended: the step of the tool calls' check that is
   * running, and since when (thunks/toolCheck.ts), for the activity line
   */
  checkStep?: { step: ToolCheckStep; since: number };
}

export const INITIAL_SESSION_STATE: SessionState = {
  isSessionMetadataLoading: false,
  allSessionMetadata: [],
  history: [],
  isStreaming: false,
  title: NEW_SESSION_TITLE,
  id: uuidv4(),
  streamAborter: new AbortController(),
  symbols: {},
  mode: "agent",
  isInEdit: false,
  codeBlockApplyStates: {
    states: [],
    curIndex: 0,
  },
  lastSessionId: undefined,
  newestToolbarPreviewForInput: {},
  compactionLoading: {},
  checkpoints: [],
  promptCache: { ...INITIAL_PROMPT_CACHE_STATE },
  queuedMessages: [],
  isQueuePaused: false,
  isQueueSendRequested: false,
};

export const sessionSlice = createSlice({
  name: "session",
  // Each store gets its own stream aborter: the one in INITIAL_SESSION_STATE
  // is a single object, and a Stop in one store (or the webview's load, which
  // cancels) would leave every store made after it with an aborted first stream
  initialState: (): SessionState => ({
    ...INITIAL_SESSION_STATE,
    streamAborter: new AbortController(),
  }),
  reducers: {
    addPromptCompletionPair: (
      state,
      { payload }: PayloadAction<PromptLog[]>,
    ) => {
      if (!state.history.length) {
        return;
      }

      const lastMessage = state.history[state.history.length - 1];

      // Only the newest request keeps its full prompt (core/util/promptLogs):
      // every prompt repeats the whole conversation, so keeping them all grew
      // the session with the square of its length until the window ran out
      // of memory. Only a log that still holds a prompt is replaced, so the
      // items that are already small stay the same objects.
      for (const item of state.history) {
        if (
          item.promptLogs?.some((log) => log.prompt !== DROPPED_PROMPT_MARKER)
        ) {
          item.promptLogs = item.promptLogs.map(withoutPromptKeepingHash);
        }
      }
      const added = payload.map((log, i) =>
        i === payload.length - 1 ? log : withoutPromptKeepingHash(log),
      );
      lastMessage.promptLogs = lastMessage.promptLogs
        ? lastMessage.promptLogs.concat(added)
        : added;

      // Inactive thinking for reasoning models when '</think>' tag is not received on request completion
      if (lastMessage.reasoning?.active) {
        lastMessage.reasoning.active = false;
        lastMessage.reasoning.endAt = Date.now();
      }
    },
    setActive: (state) => {
      state.isStreaming = true;
    },
    setIsGatheringContext: (state, { payload }: PayloadAction<boolean>) => {
      const curMessage = state.history.at(-1);
      if (curMessage) {
        curMessage.isGatheringContext = payload;
      }
    },
    /**
     * A failed request is being sent again as it was (retryFailedRequest):
     * the turn is no longer marked for Resume.
     */
    clearTurnInterruption: (state) => {
      const lastUser = findLastIndex(
        state.history,
        (item) => item.message.role === "user",
      );
      for (let i = Math.max(lastUser, 0); i < state.history.length; i++) {
        delete state.history[i].interrupted;
      }
    },
    clearDanglingMessages: (
      state,
      action: PayloadAction<TurnInterruption | "steered" | "retry" | undefined>,
    ) => {
      // This is used during cancellation
      // After the last user or tool message, we can have thinking and or valid assitant message (content or generated tool calls) OR nothing.
      // The only thing allowed after the last assistant message that has either content or generated tool calls
      // is a user or tool message
      if (state.history.length < 2) {
        return;
      }
      // Stop or a failed request (not a retry or a steer) marks the turn it
      // ended, so the chat can offer Resume
      //
      // "steered" is "Steer now": the reply ends where it is and the person's
      // next message goes after it. It is not stored, and it marks nothing. What
      // is in flight stays: the message they sent and any thought. A retry
      // (undefined) is the opposite: the turn restarts, so the message is
      // dropped and sent again. Both used to pass no marker, so a steer was
      // treated as a retry and took the person's message out of the history.
      const steered = action?.payload === "steered";
      // "retry" is a retry too, sent from the transcript: the message is
      // not put back in the input, where it could be sent a second time
      const retried = action?.payload === "retry";
      const interruption =
        action?.payload === "steered" || action?.payload === "retry"
          ? undefined
          : action?.payload;

      const lastUserOrToolIdx = findLastIndex(
        state.history,
        (item) => item.message.role === "tool" || item.message.role === "user",
      );

      let validAssistantMessageIdx = -1;
      for (let i = state.history.length - 1; i > lastUserOrToolIdx; i--) {
        const message = state.history[i];
        const hasGeneratedMsg = message.toolCallStates?.some(
          (toolCallState) => toolCallState.status !== "generating",
        );
        // Reasoning is not an answer: a turn stopped while the model was
        // still thinking has nothing to send back as an assistant turn
        if (
          (message.message.role !== "thinking" && message.message.content) ||
          hasGeneratedMsg
        ) {
          validAssistantMessageIdx = i;
          // Cancel any tool calls that are dangling and generated
          if (message.toolCallStates) {
            message.toolCallStates.forEach((toolCallState) => {
              if (
                toolCallState.status === "generated" ||
                toolCallState.status === "generating"
              ) {
                toolCallState.status = "canceled";
              }
            });
          }
          break;
        }
      }

      if (validAssistantMessageIdx === -1) {
        // Reasoning the model wrote before it was stopped stays on screen:
        // keep the turn up to it, marked. It is never sent (constructMessages
        // leaves out reasoning with no answer after it).
        const lastThinkingIdx = findLastIndex(
          state.history,
          (item) =>
            item.message.role === "thinking" &&
            !!(
              renderChatMessage(item.message).trim() ||
              item.reasoning?.text?.trim()
            ),
        );
        if ((interruption || steered) && lastThinkingIdx > lastUserOrToolIdx) {
          state.history = state.history.slice(0, lastThinkingIdx + 1);
          const thinking = state.history[lastThinkingIdx];
          if (interruption) thinking.interrupted = interruption;
          if (thinking.reasoning?.active) {
            thinking.reasoning.active = false;
            thinking.reasoning.endAt = Date.now();
          }
          return;
        }
        if (steered) {
          // Nothing was written yet: keep the message that was sent
          state.history = state.history.slice(0, lastUserOrToolIdx + 1);
          return;
        }
        const lastMsg = state.history[lastUserOrToolIdx];
        const lastRole = lastMsg.message.role as "user" | "tool";
        if (lastRole === "user") {
          if (!retried) state.mainEditorContentTrigger = lastMsg.editorState;
          state.history = state.history.slice(0, lastUserOrToolIdx);
        } else {
          state.history = state.history.slice(0, lastUserOrToolIdx + 1);
          if (interruption) lastMsg.interrupted = interruption;
        }
      } else {
        state.history = state.history.slice(0, validAssistantMessageIdx + 1);
        if (interruption) {
          state.history[validAssistantMessageIdx].interrupted = interruption;
        }
      }
    },
    // Trigger value picked up by editor with isMainInput to set its content
    setMainEditorContentTrigger: (
      state,
      action: PayloadAction<JSONContent | undefined>,
    ) => {
      state.mainEditorContentTrigger = action.payload;
    },
    updateFileSymbols: (state, action: PayloadAction<FileSymbolMap>) => {
      state.symbols = {
        ...state.symbols,
        ...action.payload,
      };
    },
    setContextItemsAtIndex: (
      state,
      {
        payload: { index, contextItems },
      }: PayloadAction<{
        index: number;
        contextItems: ChatHistoryItem["contextItems"];
      }>,
    ) => {
      if (state.history[index]) {
        state.history[index].contextItems = contextItems;
      }
    },
    submitEditorAndInitAtIndex: (
      state,
      {
        payload,
      }: PayloadAction<{
        index: number;
        editorState: JSONContent;
      }>,
    ) => {
      const { index, editorState } = payload;

      if (state.history.length && index < state.history.length) {
        // Resubmission - update input message, truncate history after resubmit with new empty response message
        if (index % 2 === 1) {
          console.warn(
            "Corrupted history: resubmitting at odd index, shouldn't happen",
          );
        }
        const historyItem = state.history[index];

        historyItem.message.content = ""; // IMPORTANT - this is quickly updated by resolveEditorContent based on editor state prior to streaming
        historyItem.editorState = payload.editorState;
        historyItem.contextItems = [];
        // The marks point into the old context items
        historyItem.removedByUser = undefined;
        historyItem.createdAt = Date.now();

        state.history = state.history.slice(0, index + 1).concat({
          message: {
            id: uuidv4(),
            role: "assistant",
            content: "", // IMPORTANT - this is subsequently updated by response streaming
          },
          contextItems: [],
          createdAt: Date.now(),
        });
      } else {
        // New input/response messages
        state.history = state.history.concat([
          {
            message: {
              id: uuidv4(),
              role: "user",
              content: "", // IMPORTANT - this is quickly updated by resolveEditorContent based on editor state prior to streaming
            },
            contextItems: [],
            editorState,
            createdAt: Date.now(),
          },
          {
            message: {
              id: uuidv4(),
              role: "assistant",
              content: "", // IMPORTANT - this is subsequently updated by response streaming
            },
            contextItems: [],
            createdAt: Date.now(),
          },
        ]);
      }

      state.isStreaming = true;
      if (state.preparing) state.preparing.messageAdded = true;
    },
    truncateHistoryToMessage: (
      state,
      {
        payload,
      }: PayloadAction<{
        index: number;
      }>,
    ) => {
      const { index } = payload;

      if (state.history.length && index < state.history.length) {
        state.codeBlockApplyStates.curIndex = 0;
        state.history = state.history.slice(0, index + 1).concat({
          message: {
            id: uuidv4(),
            role: "assistant",
            content: "", // IMPORTANT - this is subsequently updated by response streaming
          },
          contextItems: [],
          createdAt: Date.now(),
        });
        state.inlineErrorMessage = undefined;
        state.isPruned = false;
        state.contextPercentage = undefined;
      }
    },
    deleteMessage: (state, action: PayloadAction<number>) => {
      // Deletes the current assistant message and the previous user message
      state.history.splice(action.payload - 1, 2);
      state.inlineErrorMessage = undefined;
      state.isPruned = false;
      state.contextPercentage = undefined;
    },
    addCheckpointSnapshot: (
      state,
      { payload }: PayloadAction<{ turnId: string; file: FileCheckpoint }>,
    ) => {
      state.checkpoints = addFileSnapshot(
        state.checkpoints,
        payload.turnId,
        payload.file,
      );
    },
    setCheckpoints: (state, { payload }: PayloadAction<TurnCheckpoint[]>) => {
      state.checkpoints = payload;
    },
    setTaskPlan: (state, { payload }: PayloadAction<TaskPlan | undefined>) => {
      state.taskPlan = payload?.items.length ? payload : undefined;
    },
    setPlanFile: (state, { payload }: PayloadAction<string | undefined>) => {
      state.planFile = payload || undefined;
    },
    setEnvironmentOff: (
      state,
      { payload }: PayloadAction<string | undefined>,
    ) => {
      state.environmentOff = payload;
    },
    /**
     * A report for the agent (core/util/boundaryReports.ts): a new user
     * message at the start of the next request. It goes before the person's
     * message that is about to be sent (which has not been sent yet), or
     * after the tool results, and always before the empty reply placeholder.
     */
    addBoundaryReport: (
      state,
      {
        payload,
      }: PayloadAction<{
        content: string;
        metadata: Record<string, unknown>;
      }>,
    ) => {
      const at = boundaryReportIndex(state.history);
      state.history.splice(at, 0, {
        message: {
          id: uuidv4(),
          role: "user",
          content: payload.content,
          metadata: payload.metadata,
        },
        contextItems: [],
        createdAt: Date.now(),
      });
    },
    /**
     * The agent was idle and is woken by a report just added: the empty reply
     * it streams into, and the stream state a request starts from.
     */
    startReportTurn: (state) => {
      state.history.push({
        message: { id: uuidv4(), role: "assistant", content: "" },
        contextItems: [],
        createdAt: Date.now(),
      });
      state.isStreaming = true;
    },
    setSessionEnvironment: (
      state,
      { payload }: PayloadAction<SessionEnvironment | undefined>,
    ) => {
      // A frozen snapshot with readonly lists, stored as it is
      state.environment = payload as never;
    },
    /**
     * A tool call cut off at the output limit: drop its partial arguments. The
     * history is sent back with every request, and invalid JSON there can fail
     * a provider's template, besides re-sending text that was never used.
     */
    clearToolCallArguments: (
      state,
      { payload }: PayloadAction<{ toolCallId: string }>,
    ) => {
      for (let i = state.history.length - 1; i >= 0; i--) {
        const item = state.history[i];
        const toolCallState = item.toolCallStates?.find(
          (tc) => tc.toolCallId === payload.toolCallId,
        );
        if (!toolCallState) continue;
        // What the model sent stays readable in the card's Arguments view
        toolCallState.sentArguments ??=
          toolCallState.toolCall.function.arguments;
        toolCallState.toolCall.function.arguments = "{}";
        toolCallState.parsedArgs = {};
        if (item.message.role === "assistant") {
          for (const call of item.message.toolCalls ?? []) {
            if (call.id === payload.toolCallId && call.function) {
              call.function.arguments = "{}";
            }
          }
        }
        return;
      }
    },
    setLoop: (state, { payload }: PayloadAction<LoopState | undefined>) => {
      const wasActive = !!state.loop && state.loop.status !== "stopped";
      state.loop = payload;
      if (!wasActive || (payload && payload.status !== "stopped")) return;
      // The loop ended: take the mode picked while it ran, or, still in
      // Loop, plan again so the next message proposes the next plan
      if (state.modeAfterLoop) {
        state.mode = state.modeAfterLoop;
        state.modeAfterLoop = undefined;
      } else if (state.loopRequested) {
        state.mode = "plan";
      }
    },
    setLoopRequested: (state, { payload }: PayloadAction<boolean>) => {
      state.loopRequested = payload || undefined;
    },
    setModeAfterLoop: (
      state,
      { payload }: PayloadAction<MessageModes | undefined>,
    ) => {
      state.modeAfterLoop = payload;
    },
    /**
     * Set the "Choose what to keep" marks of the given items (by message id;
     * null clears them), remembering the marks they replace for Undo.
     */
    applyContextRemovals: (
      state,
      {
        payload,
      }: PayloadAction<{
        marks: Record<string, RemovedByUser | null>;
        removedTokens: number;
      }>,
    ) => {
      const undo: ContextRemovalUndo = state.contextRemovalUndo ?? {
        previous: {},
        removedTokens: 0,
      };
      state.history.forEach((item, i) => {
        const id = historyKey(item, i);
        if (!(id in payload.marks)) return;
        if (!(id in undo.previous)) {
          undo.previous[id] = item.removedByUser ?? null;
        }
        item.removedByUser = payload.marks[id] ?? undefined;
      });
      undo.removedTokens += payload.removedTokens;
      state.contextRemovalUndo = undo;
    },
    /** Put back what "Choose what to keep" changed since the last request. */
    undoContextRemovals: (state) => {
      const undo = state.contextRemovalUndo;
      if (!undo) return;
      state.history.forEach((item, i) => {
        const id = historyKey(item, i);
        if (id in undo.previous) {
          item.removedByUser = undo.previous[id] ?? undefined;
        }
      });
      state.contextRemovalUndo = undefined;
    },
    clearContextRemovalUndo: (state) => {
      state.contextRemovalUndo = undefined;
    },
    deleteCompaction: (state, action: PayloadAction<number>) => {
      // Removes the conversation summary from the specified message
      const historyItem = state.history[action.payload];
      if (historyItem?.conversationSummary) {
        state.history[action.payload] = {
          ...historyItem,
          conversationSummary: undefined,
        };
      }
    },
    fillHistoryRange: (
      state,
      { payload }: PayloadAction<{ from: number; items: ChatHistoryItem[] }>,
    ) => {
      payload.items.forEach((item, offset) => {
        const index = payload.from + offset;
        if (!state.history[index]?.historyUnloaded) return;
        state.history[index] = item as ChatHistoryItemWithMessageId;
      });
    },
    updateHistoryItemAtIndex: (
      state,
      {
        payload,
      }: PayloadAction<{
        index: number;
        updates: Partial<ChatHistoryItemWithMessageId>;
      }>,
    ) => {
      const { index, updates } = payload;
      if (index !== 0 && !state.history[index]) {
        console.error(
          `attempting to update history item at nonexistent index ${index}`,
          updates,
        );
        return;
      }
      state.history[index] = {
        ...state.history[index],
        ...updates,
      };
    },
    addContextItemsAtIndex: (
      state,
      {
        payload,
      }: PayloadAction<{
        index: number;
        contextItems: ContextItemWithId[];
      }>,
    ) => {
      const historyItem = state.history[payload.index];

      if (!historyItem) {
        return;
      }

      historyItem.contextItems = [
        ...historyItem.contextItems,
        ...payload.contextItems,
      ];
    },
    setAppliedRulesAtIndex: (
      state,
      {
        payload,
      }: PayloadAction<{
        index: number;
        appliedRules: RuleMetadata[];
      }>,
    ) => {
      if (state.history[payload.index]) {
        state.history[payload.index].appliedRules = payload.appliedRules;
      }
    },
    enqueueMessage: (
      state,
      {
        payload,
      }: PayloadAction<{
        editorState: JSONContent;
        modifiers: InputModifiers;
        steer?: boolean;
        loopAnswerId?: string;
      }>,
    ) => {
      state.queuedMessages.push({ id: uuidv4(), ...payload });
    },
    removeQueuedMessage: (state, { payload }: PayloadAction<string>) => {
      state.queuedMessages = state.queuedMessages.filter(
        (m) => m.id !== payload,
      );
    },
    /**
     * Move a queued message to another place in the queue, which is the
     * order they are merged and sent in. `to` is clamped to the queue.
     */
    moveQueuedMessage: (
      state,
      { payload }: PayloadAction<{ id: string; to: number }>,
    ) => {
      const from = state.queuedMessages.findIndex((m) => m.id === payload.id);
      if (from < 0) return;
      const to = Math.max(
        0,
        Math.min(state.queuedMessages.length - 1, payload.to),
      );
      if (to === from) return;
      const [message] = state.queuedMessages.splice(from, 1);
      state.queuedMessages.splice(to, 0, message);
    },
    clearQueuedMessages: (state) => {
      state.queuedMessages = [];
      state.isQueuePaused = false;
      state.isQueueSendRequested = false;
    },
    setQueuePaused: (state, { payload }: PayloadAction<boolean>) => {
      state.isQueuePaused = payload;
      if (payload) state.isQueueSendRequested = false;
    },
    /**
     * Stop, an error, or blocked compaction: wait until the person sends.
     * Steering ends with the turn. An empty queue is left unpaused.
     */
    pauseQueuedMessages: (state) => {
      if (!state.queuedMessages.length) return;
      state.isQueuePaused = true;
      state.isQueueSendRequested = false;
      for (const m of state.queuedMessages) {
        m.steer = undefined;
      }
    },
    /** The asked-for send was done; the next turn end asks again. */
    clearQueuedMessagesSendRequest: (state) => {
      state.isQueueSendRequested = false;
    },
    requestQueuedMessagesSend: (state) => {
      // Pause is a hard gate: nothing auto-sends until the person says so
      if (state.isQueuePaused) {
        state.isQueueSendRequested = false;
        return;
      }
      // Loop answers are only steered in, never sent as a turn of their own
      state.isQueueSendRequested = state.queuedMessages.some(
        (m) => !m.loopAnswerId,
      );
    },
    /** Deliver these at the next tool boundary (see QueuedMessage.steer) */
    steerQueuedMessages: (state, { payload }: PayloadAction<string[]>) => {
      for (const m of state.queuedMessages) {
        if (payload.includes(m.id)) m.steer = true;
      }
    },
    /** Exactly these are steered; [] after Stop, which cancels steering */
    setSteeredMessages: (state, { payload }: PayloadAction<string[]>) => {
      for (const m of state.queuedMessages) {
        m.steer = payload.includes(m.id) || undefined;
      }
    },
    takeQueuedMessages: (state) => {
      state.queuedMessages = [];
      state.isQueuePaused = false;
      state.isQueueSendRequested = false;
    },
    setInactive: (state) => {
      const curMessage = state.history.at(-1);

      if (curMessage) {
        curMessage.isGatheringContext = false;
      }

      state.isStreaming = false;
      // Stopped or failed while the prompt was still being read
      state.promptProgress = undefined;
      state.recoveryHold = undefined;
      state.retryNotice = undefined;
      state.streamActivity = undefined;
      state.preparing = undefined;
    },
    /** A model request was sent: the activity line starts its clock */
    noteStreamSent: (
      state,
      {
        payload,
      }: PayloadAction<
        Omit<StreamActivityState, "lastDataAt" | "endedAt" | "output">
      >,
    ) => {
      state.streamActivity = { ...payload };
      state.preparing = undefined;
    },
    startPreparing: (state) => {
      state.preparing = { since: Date.now() };
    },
    endPreparing: (state) => {
      state.preparing = undefined;
    },
    /** The webview waits before it sends the turn again */
    startRetryWait: (state, { payload }: PayloadAction<RetryNotice>) => {
      state.retryNotice = {
        ...payload,
        deadline: Date.now() + payload.waitMs,
        local: true,
      };
    },
    endRetryWait: (state) => {
      state.retryNotice = undefined;
    },
    startWait: (state, { payload }: PayloadAction<PendingWait>) => {
      state.pendingWaits = [
        ...(state.pendingWaits ?? []).filter((w) => w.id !== payload.id),
        payload,
      ];
    },
    endWait: (state, { payload }: PayloadAction<string>) => {
      state.pendingWaits = state.pendingWaits?.filter((w) => w.id !== payload);
    },
    /** "Keep waiting": asked again after another whole bound */
    keepWaiting: (
      state,
      { payload }: PayloadAction<{ id: string; askAt: number }>,
    ) => {
      const wait = state.pendingWaits?.find((w) => w.id === payload.id);
      if (wait) wait.askAt = payload.askAt;
    },
    /** The tool calls' check moved to a step, or ended (undefined) */
    noteToolCheckStep: (
      state,
      { payload }: PayloadAction<ToolCheckStep | undefined>,
    ) => {
      if (!state.streamActivity) return;
      if (payload) {
        state.streamActivity.checkStep = { step: payload, since: Date.now() };
      } else {
        delete state.streamActivity.checkStep;
      }
    },
    /** The model request's stream ended (done, stopped or failed) */
    noteStreamEnded: (state) => {
      if (state.streamActivity && state.streamActivity.endedAt === undefined) {
        state.streamActivity.endedAt = Date.now();
      }
    },
    /**
     * A turn that never reached the model (compaction could not free room,
     * or the prompt does not fit) must not sit there as a blank reply.
     */
    dropTrailingEmptyAssistant: (state) => {
      const last = state.history.at(-1);
      const content = last?.message.content;
      const blank =
        typeof content === "string"
          ? content.trim() === ""
          : Array.isArray(content)
            ? content.every(
                (part) =>
                  !part ||
                  typeof part !== "object" ||
                  !("text" in part) ||
                  typeof part.text !== "string" ||
                  part.text.trim() === "",
              )
            : true;
      if (
        last?.message.role === "assistant" &&
        !last.message.toolCalls?.length &&
        !last.toolCallStates?.length &&
        blank
      ) {
        state.history.pop();
      }
    },
    /**
     * A reply cut short because the server had no room (capacityRecovery.ts)
     * is asked for again after a compaction: what it streamed goes, so it is
     * neither shown twice nor left as a tool call that never ran. After the
     * person's message an empty answer is put back for the retry to stream
     * into, as a new message has.
     */
    discardPartialReply: (state) => {
      const last = findLastIndex(
        state.history,
        (item) => item.message.role === "tool" || item.message.role === "user",
      );
      if (last === -1) return;
      state.history = state.history.slice(0, last + 1);
      if (state.history[last].message.role === "user") {
        state.history.push({
          message: { id: uuidv4(), role: "assistant", content: "" },
          contextItems: [],
          createdAt: Date.now(),
        });
      }
    },
    abortStream: (state) => {
      state.streamAborter.abort();
      state.streamAborter = new AbortController();
    },
    streamUpdate: (state, action: PayloadAction<ChatMessage[]>) => {
      noteStreamData(state, action.payload);
      if (state.history.length) {
        for (const message of action.payload) {
          let lastItem = state.history[state.history.length - 1];
          let lastMessage = lastItem.message;

          if (message.role === "thinking" && message.redactedThinking) {
            state.history.push({
              message: {
                role: "thinking",
                content: "internal reasoning is hidden due to safety reasons",
                redactedThinking: message.redactedThinking,
                id: uuidv4(),
              },
              contextItems: [],
              createdAt: Date.now(),
            });
            continue;
          }

          const messageContent = message.content
            ? renderChatMessage(message)
            : "";

          // OpenAI-compatible models in agent mode sometimes send
          // all of their data in one message, so we handle that case early.
          if (messageContent && message.role !== "tool") {
            const thinkMatches = messageContent.match(
              /<think>([\s\S]*)<\/think>([\s\S]*)/,
            );
            if (thinkMatches) {
              // The order that they seem to consistently use is:
              //
              // <think>Thinking text</think>
              // Text to show to the user

              lastItem.reasoning = {
                text: thinkMatches[1].trim(),
                startAt: Date.now(),
                endAt: Date.now(),
                active: false,
              };

              // This is the chat message that we should show to the user.
              // We always need to push this even if it is empty,
              // because we cannot attach tool calls to a Thinking message.
              // That would break `messageHasToolCallId`.
              state.history.push({
                message: {
                  role: "assistant",
                  content: thinkMatches[2].trim(),
                  id: uuidv4(),
                },
                contextItems: [],
                createdAt: Date.now(),
              });
              lastItem = state.history[state.history.length - 1];
              lastMessage = lastItem.message;

              handleToolCallsInMessage(message, lastItem);

              return;
            }
          }

          // The remainder of this function handles streaming messages
          if (
            lastMessage.role !== message.role ||
            message.role === "tool" // Tool messages should always create new messages
          ) {
            // Create a new message
            const historyItem: ChatHistoryItemWithMessageId = {
              message: {
                ...message,
                content: "", // Start with empty content, let accumulation logic handle it
                id: uuidv4(),
              },
              contextItems: [],
              createdAt: Date.now(),
            };
            state.history.push(historyItem);
            lastItem = state.history[state.history.length - 1];
            lastMessage = lastItem.message;
          }

          // Add to the existing message. Text and tool calls can share a chunk,
          // so a tool-call update is not an alternative to appending text.
          if (messageContent) {
            if (messageContent.includes("<think>") && message.role !== "tool") {
              lastItem.reasoning = {
                startAt: Date.now(),
                active: true,
                text: messageContent.replace("<think>", "").trim(),
              };
            } else if (
              lastItem.reasoning?.active &&
              messageContent.includes("</think>")
            ) {
              const [reasoningEnd, answerStart] =
                messageContent.split("</think>");
              lastItem.reasoning.text += reasoningEnd.trimEnd();
              lastItem.reasoning.active = false;
              lastItem.reasoning.endAt = Date.now();
              lastMessage.content += answerStart.trimStart();
            } else if (lastItem.reasoning?.active) {
              if (
                lastItem.reasoning.text.length > 0 ||
                messageContent.trim().length > 0
              ) {
                lastItem.reasoning.text += messageContent;
              }
            } else {
              const lifted =
                message.role === "assistant" &&
                !lastItem.reasoning &&
                typeof lastMessage.content === "string"
                  ? liftUnopenedThinking(lastMessage.content, messageContent)
                  : undefined;
              if (lifted) {
                lastItem.reasoning = {
                  text: lifted.reasoning,
                  startAt: lastItem.createdAt ?? Date.now(),
                  endAt: Date.now(),
                  active: false,
                };
                lastMessage.content = lifted.answer;
              } else if (
                // Note this only works because new message above
                // was already rendered from parts to string
                lastMessage.content.length > 0 ||
                messageContent.trim().length > 0
              ) {
                lastMessage.content += messageContent;
              }
            }
          } else if (message.role === "thinking" && message.signature) {
            if (lastMessage.role === "thinking") {
              lastMessage.signature = message.signature;
            }
          }
          if (
            message.role === "assistant" &&
            message.toolCalls?.length &&
            lastMessage.role === "assistant"
          ) {
            handleStreamingToolCallUpdates(message, lastItem, state.history);
          }

          // Attach Responses API output item id to the current assistant message if present
          // fromResponsesChunk sets message.metadata.responsesOutputItemId when it sees output_item.added for messages
          if (
            message.role === "assistant" &&
            lastMessage.role === "assistant" &&
            message.metadata?.responsesOutputItemId
          ) {
            lastMessage.metadata = lastMessage.metadata || {};
            // Accumulate fc_ IDs for parallel tool calls (OpenAI Responses API)
            if (!lastMessage.metadata.responsesOutputItemIds) {
              lastMessage.metadata.responsesOutputItemIds = [];
            }
            (lastMessage.metadata.responsesOutputItemIds as string[]).push(
              message.metadata.responsesOutputItemId as string,
            );
            // Also keep singular for backwards compatibility
            lastMessage.metadata.responsesOutputItemId = message.metadata
              .responsesOutputItemId as string;
          }

          if (
            message.role === "thinking" &&
            message.reasoning_details &&
            lastMessage.role === "thinking"
          ) {
            lastMessage.reasoning_details = mergeReasoningDetails(
              lastMessage.reasoning_details,
              message.reasoning_details,
            );
          }
        }
      }
    },
    newSession: (state, { payload }: PayloadAction<Session | undefined>) => {
      state.lastSessionId = state.id;
      state.loadingSessionId = undefined;
      state.sessionLoadNotice = undefined;
      state.sessionWorkspaceDirectory = payload
        ? payload.workspaceDirectory
        : (currentWorkspaceDirs()[0] ?? "");
      // Only a session with messages is saved, so only one can be reopened
      if (state.history.length > 0) {
        state.lastSessionIdByWorkspace = rememberLastSession(
          state.lastSessionIdByWorkspace,
          workspaceKey(currentWorkspaceDirs()),
          state.id,
        );
      }

      state.streamAborter.abort();
      state.streamAborter = new AbortController();
      // A loop's wave belongs to the session that started it: its workers
      // end with it (their worktrees go as each one settles), and a loop
      // loaded mid-wave comes back stopped (restoreLoop)
      abortLoopWorkers("The session changed", state.id);

      state.isStreaming = false;
      state.streamActivity = undefined;
      state.retryNotice = undefined;
      state.preparing = undefined;
      state.pendingWaits = undefined;
      state.symbols = {};
      // The queue belongs to its session and is saved with it. A loaded
      // session (including the one reopened after a reload or crash) brings
      // its queue back paused: nothing is sent until the person says so.
      // Steering belongs to the turn that was running, so it is not kept.
      // A loop answer waiting to be steered is kept on the loop instead
      // (LoopAnswer.delivered), which gives it to the item's next run.
      state.queuedMessages = (payload?.queuedMessages ?? [])
        .filter((m: QueuedMessage) => !m.loopAnswerId)
        .map(({ id, editorState, modifiers }) => ({
          id,
          editorState,
          modifiers,
        }));
      state.isQueuePaused = state.queuedMessages.length > 0;
      state.isQueueSendRequested = false;

      state.inlineErrorMessage = undefined;
      state.isPruned = false;
      state.contextPercentage = undefined;
      state.contextRemovalUndo = undefined;
      state.editUndo = undefined;
      state.answeredRoute = undefined;
      // A new session, a loaded one or a compacted one (which is reloaded)
      // builds its prompt from scratch: tool changes that waited apply now
      state.sentToolList = undefined;
      state.applyToolChangesNext = undefined;
      state.toolChangeChoiceMade = undefined;
      state.thinkingCutAt = undefined;
      // A plan and its summary belong to the conversation they were made for
      state.compactionPlan = undefined;
      state.preparedCompaction = undefined;
      state.compactionHold = undefined;
      state.compactionHoldContinued = undefined;
      state.prewarmOffNoted = undefined;
      // The saved fill counted the prompt as it was sent. A reload rebuilds
      // the system message and tools, so the planner must not scale from it.
      state.usage = payload?.usage
        ? { ...payload.usage, lastRequest: undefined }
        : payload?.usage;
      // A different conversation shares nothing with the cached one: its size,
      // timing, misses and what Auto learned all start over. Each conversation
      // starts on the 5-minute lifetime and earns the 1-hour one from its own
      // requests (carrying the flag over cost 0.8% in a replay of a week of
      // real traffic, cancelling the saving from the request count). A saved
      // session brings back its own record, so resuming it after a break can
      // say the cache has expired and keeps counting from where it was.
      const saved = payload?.promptCache;
      state.promptCache = {
        ...INITIAL_PROMPT_CACHE_STATE,
        ...(saved?.lastRequestAt !== undefined && {
          lastRequestAt: saved.lastRequestAt,
          lastInputTokens: saved.lastInputTokens,
          lastTtl: saved.lastTtl,
          ...(saved.requests !== undefined && { requests: saved.requests }),
          ...(saved.escalated && {
            escalated: true,
            escalatedBy: saved.escalatedBy,
          }),
        }),
        // The failures saved with it, so the record goes on from them
        ...(payload?.requestFailures?.length && {
          failures: payload.requestFailures,
        }),
      };

      if (payload) {
        state.history = keepLatestPromptOnly(payload.history) as any;
        // A subagent cannot outlive the window that ran it: one saved while
        // running is shown as interrupted, not spinning forever.
        interruptSubagentRuns(state.history);
        // A turn the window closed on is offered Resume (reads the tool
        // calls' saved status, so it runs before they are ended below)
        markTurnCutOffOnLoad(state.history);
        // A session saved mid-turn (the queue saves it at once) can hold a
        // tool call that was running or still being generated. Nothing
        // finishes it after a reload or crash, and a tool that looks running
        // holds the input in the queue, so end it as interrupted.
        for (const item of state.history) {
          for (const toolCall of item.toolCallStates ?? []) {
            if (toolCall.status === "generating") {
              toolCall.status = "canceled";
            } else if (toolCall.status === "calling") {
              toolCall.status = "errored";
              toolCall.output = [
                {
                  icon: "problems",
                  name: "Interrupted",
                  description: "The tool's run was interrupted",
                  content:
                    "The tool was running when the window closed or reloaded, so its result is unknown.",
                },
              ];
            }
          }
        }
        state.title = payload.title;
        state.id = payload.sessionId;
        state.checkpoints = payload.checkpoints ?? [];
        state.taskPlan = isTaskPlan(payload.taskPlan)
          ? payload.taskPlan
          : undefined;
        state.planFile =
          typeof payload.planFile === "string" ? payload.planFile : undefined;
        state.environment =
          payload.environment && typeof payload.environment === "object"
            ? (payload.environment as never)
            : undefined;
        state.environmentOff = undefined;
        state.loop = restoreLoop(payload.loop);
        state.loopRequested = payload.loopRequested === true || undefined;
        state.forkedFrom = payload.forkedFrom;
        state.modeAfterLoop = undefined;
        if (payload.mode) {
          state.mode = payload.mode;
        }
      } else {
        state.history = [];
        state.title = NEW_SESSION_TITLE;
        state.id = uuidv4();
        state.checkpoints = [];
        state.taskPlan = undefined;
        state.planFile = undefined;
        state.environment = undefined;
        state.environmentOff = undefined;
        state.loop = undefined;
        state.loopRequested = undefined;
        state.forkedFrom = undefined;
        state.modeAfterLoop = undefined;
      }
    },
    updateSessionTitle: (state, { payload }: PayloadAction<string>) => {
      state.title = payload;
    },
    setLoadingSessionId: (
      state,
      { payload }: PayloadAction<string | undefined>,
    ) => {
      state.loadingSessionId = payload;
    },
    setSessionLoadNotice: (
      state,
      { payload }: PayloadAction<string | undefined>,
    ) => {
      state.sessionLoadNotice = payload;
    },
    setEditUndo: (state, { payload }: PayloadAction<EditUndo | undefined>) => {
      state.editUndo = payload;
    },
    /** Undo of an edit: the conversation before it comes back as it was. */
    restoreHistoryBeforeEdit: (
      state,
      { payload }: PayloadAction<ChatHistoryItemWithMessageId[]>,
    ) => {
      state.history = payload;
      state.editUndo = undefined;
      state.codeBlockApplyStates.curIndex = 0;
      state.inlineErrorMessage = undefined;
    },
    setIsSessionMetadataLoading: (
      state,
      { payload }: PayloadAction<boolean>,
    ) => {
      state.isSessionMetadataLoading = payload;
    },
    setAllSessionMetadata: (
      state,
      { payload }: PayloadAction<BaseSessionMetadata[]>,
    ) => {
      state.allSessionMetadata = payload;
    },
    //////////////////////////////////////////////////////////////////////////////////
    // These are for optimistic session metadata updates, especially for History page
    addSessionMetadata: (
      state,
      { payload }: PayloadAction<BaseSessionMetadata>,
    ) => {
      state.allSessionMetadata = [...state.allSessionMetadata, payload];
    },
    updateSessionMetadata: (
      state,
      {
        payload,
      }: PayloadAction<
        {
          sessionId: string;
        } & Partial<BaseSessionMetadata>
      >,
    ) => {
      state.allSessionMetadata = state.allSessionMetadata.map((session) =>
        session.sessionId === payload.sessionId
          ? {
              ...session,
              ...payload,
            }
          : session,
      );
      if (payload.title && payload.sessionId === state.id) {
        state.title = payload.title;
      }
    },
    deleteSessionMetadata: (state, { payload }: PayloadAction<string>) => {
      // Note, should not be allowed to delete current session from chat session
      state.allSessionMetadata = state.allSessionMetadata.filter(
        (session) => session.sessionId !== payload,
      );
    },
    //////////////////////////////////////////////////////////////////////////////////
    addHighlightedCode: (
      state,
      {
        payload,
      }: PayloadAction<{ rangeInFileWithContents: any; edit: boolean }>,
    ) => {
      let contextItems =
        state.history[state.history.length - 1].contextItems ?? [];

      contextItems = contextItems.map((item) => {
        return { ...item, editing: false };
      });

      const { relativePathOrBasename } = findUriInDirs(
        payload.rangeInFileWithContents.filepath,
        window.workspacePaths ?? [],
      );
      const fileName = getUriPathBasename(
        payload.rangeInFileWithContents.filepath,
      );

      const lineNums = `(${
        payload.rangeInFileWithContents.range.start.line + 1
      }-${payload.rangeInFileWithContents.range.end.line + 1})`;

      contextItems.push({
        name: `${fileName} ${lineNums}`,
        description: relativePathOrBasename,
        id: {
          providerTitle: "code",
          itemId: uuidv4(),
        },
        content: payload.rangeInFileWithContents.contents,
        editing: true,
        editable: true,
        uri: {
          type: "file",
          value: payload.rangeInFileWithContents.filepath,
        },
      });

      state.history[state.history.length - 1].contextItems = contextItems;
    },
    updateApplyState: (state, { payload }: PayloadAction<ApplyState>) => {
      const applyState = state.codeBlockApplyStates.states.find(
        (state) => state.streamId === payload.streamId,
      );

      if (!applyState) {
        state.codeBlockApplyStates.states.push(payload);
      } else {
        applyState.status = payload.status ?? applyState.status;
        applyState.numDiffs = payload.numDiffs ?? applyState.numDiffs;
        applyState.filepath = payload.filepath ?? applyState.filepath;
        applyState.fileContent = payload.fileContent ?? applyState.fileContent;
        applyState.originalFileContent =
          payload.originalFileContent ?? applyState.originalFileContent;
        // Said of one close: a later status (a retry's diff) is not failed
        if (payload.status) applyState.failed = payload.failed;
        // Kept: the diff's second close may not carry it
        if (payload.partlyRejected) applyState.partlyRejected = true;
        applyState.createsFile = payload.createsFile ?? applyState.createsFile;
        // The last close decides: an earlier one does not vouch for it
        if (payload.status === "closed") {
          applyState.fileWritten = payload.fileWritten;
        }
      }

      if (payload.status === "done") {
        state.codeBlockApplyStates.curIndex++;
      }
    },
    resetNextCodeBlockToApplyIndex: (state) => {
      state.codeBlockApplyStates.curIndex = 0;
    },

    // TOOL CALL STATE
    setToolGenerated: (
      state,
      action: PayloadAction<{
        toolCallId: string;
        tools: Tool[];
      }>,
    ) => {
      const toolCallState = findToolCallById(
        state.history,
        action.payload.toolCallId,
      );

      if (toolCallState) {
        toolCallState.status = "generated";

        const tool = action.payload.tools.find(
          (t) => t.function.name === toolCallState.toolCall.function.name,
        );
        if (tool) {
          toolCallState.tool = tool;
        }
      }
    },
    // Calls of the reply being written that came with no name and no
    // arguments (a stray delta, core/tools/streamedToolCalls.ts): removed
    // from the call states and from the assistant message, so nothing answers
    // them, nothing counts them as failed and the next request does not
    // carry them. A reply left with no call is a reply with no tool call.
    dropPhantomToolCalls: (state) => {
      for (let i = state.history.length - 1; i >= 0; i--) {
        const item = state.history[i];
        const role = item.message.role;
        if (role !== "assistant" && role !== "thinking") return;
        if (!item.toolCallStates?.length) continue;
        const kept = item.toolCallStates.filter(
          (s) =>
            s.status !== "generating" ||
            !isPhantomToolCall(
              s.toolCall.function.name,
              s.toolCall.function.arguments,
            ),
        );
        if (kept.length === item.toolCallStates.length) return;
        item.toolCallStates = kept;
        if (item.message.role === "assistant") {
          if (kept.length > 0) {
            item.message.toolCalls = kept.map((s) => s.toolCall);
          } else {
            delete item.message.toolCalls;
          }
        }
        return;
      }
    },
    // A call made under the name another surface uses for a tool on offer
    // here (core/tools/unknownTool): it becomes a call to that tool, in the
    // call's state and in the assistant message, so every later check, the
    // run and the next request see the tool that ran
    // The evidence record of a malformed reply (core/tools/toolCallEvidence.ts),
    // kept on the calls that survived it so their cards can offer "Copy details"
    setToolCallEvidence: (
      state,
      { payload }: PayloadAction<{ toolCallIds: string[]; evidence: string }>,
    ) => {
      const ids = new Set(payload.toolCallIds);
      for (let i = state.history.length - 1; i >= 0; i--) {
        const states = state.history[i].toolCallStates;
        if (!states) continue;
        let found = false;
        for (const tc of states) {
          if (ids.has(tc.toolCallId)) {
            tc.evidence = payload.evidence;
            found = true;
          }
        }
        if (found) return;
      }
    },
    renameToolCall: (
      state,
      {
        payload,
      }: PayloadAction<{
        toolCallId: string;
        name: string;
        args: Record<string, any>;
        tool?: Tool;
      }>,
    ) => {
      for (let i = state.history.length - 1; i >= 0; i--) {
        const item = state.history[i];
        const toolCallState = item.toolCallStates?.find(
          (tc) => tc.toolCallId === payload.toolCallId,
        );
        if (!toolCallState) continue;
        const argumentsText = JSON.stringify(payload.args);
        // What the model sent stays readable in the card's Arguments view
        if (toolCallState.toolCall.function.arguments !== argumentsText) {
          toolCallState.sentArguments ??=
            toolCallState.toolCall.function.arguments;
        }
        toolCallState.recoveries = withRecoveries(toolCallState.recoveries, [
          toolNameRecovery(toolCallState.toolCall.function.name, payload.name),
        ]);
        toolCallState.toolCall.function.name = payload.name;
        toolCallState.toolCall.function.arguments = argumentsText;
        toolCallState.parsedArgs = payload.args;
        if (payload.tool) toolCallState.tool = payload.tool;
        if (item.message.role === "assistant") {
          for (const call of item.message.toolCalls ?? []) {
            if (call.id === payload.toolCallId && call.function) {
              call.function.name = payload.name;
              call.function.arguments = argumentsText;
            }
          }
        }
        return;
      }
    },
    updateToolCallOutput: (
      state,
      action: PayloadAction<{
        toolCallId: string;
        contextItems: ContextItem[];
        mcpUiState?: McpUiState;
      }>,
    ) => {
      // Update tool call state and corresponding tool output message
      const toolCallState = findToolCallById(
        state.history,
        action.payload.toolCallId,
      );
      if (toolCallState) {
        toolCallState.output = action.payload.contextItems;
        toolCallState.mcpUiState = action.payload.mcpUiState;
      }
      const toolItem = findChatHistoryItemByToolCallId(
        state.history,
        action.payload.toolCallId,
      );
      if (toolItem) {
        toolItem.message.content = renderContextItems(
          action.payload.contextItems,
        );
        toolItem.contextItems = action.payload.contextItems.map((item) =>
          toolCallCtxItemToCtxItemWithId(item, action.payload.toolCallId),
        );
      }
    },
    setProcessedToolCallArgs: (
      state,
      action: PayloadAction<{
        toolCallId: string;
        newArgs: Record<string, any>;
      }>,
    ) => {
      const toolCallState = findToolCallById(
        state.history,
        action.payload.toolCallId,
      );
      if (toolCallState) {
        toolCallState.processedArgs = action.payload.newArgs;
      }
    },
    // Arguments core read as the tool's schema declares them (a string sent
    // for an array, boolean or number), with what was changed
    setRepairedToolCallArgs: (
      state,
      action: PayloadAction<{
        toolCallId: string;
        args: Record<string, any>;
        repairs: ToolArgRepair[];
      }>,
    ) => {
      const toolCallState = findToolCallById(
        state.history,
        action.payload.toolCallId,
      );
      if (toolCallState) {
        toolCallState.parsedArgs = action.payload.args;
        toolCallState.argRepairs = action.payload.repairs;
        toolCallState.recoveries = withRecoveries(
          toolCallState.recoveries,
          argumentTypeRecoveries(action.payload.repairs),
        );
      }
    },
    /**
     * A call that has arrived whole, before anything checks it. Argument text
     * that is not valid JSON is replaced by what the parser read from it, so
     * that the permission check, the card and the tool all get the same
     * arguments (core reads the text again when it runs the call, and read
     * nothing from broken text). A call made from text is noted as one. Text
     * that stops part-way is left alone: that call is refused, not repaired.
     */
    noteArrivedToolCall: (
      state,
      { payload }: PayloadAction<{ toolCallId: string }>,
    ) => {
      for (let i = state.history.length - 1; i >= 0; i--) {
        const item = state.history[i];
        const toolCallState = item.toolCallStates?.find(
          (tc) => tc.toolCallId === payload.toolCallId,
        );
        if (!toolCallState) continue;
        const { recoveries, repaired } = arrivalRepair(toolCallState);
        if (repaired) {
          const { argumentsText, args } = repaired;
          const call = toolCallState.toolCall;
          toolCallState.sentArguments ??= call.function.arguments;
          call.function.arguments = argumentsText;
          toolCallState.parsedArgs = args;
          if (item.message.role === "assistant") {
            for (const sent of item.message.toolCalls ?? []) {
              if (sent.id === payload.toolCallId && sent.function) {
                sent.function.arguments = argumentsText;
              }
            }
          }
        }
        if (recoveries.length > 0) {
          toolCallState.recoveries = withRecoveries(
            toolCallState.recoveries,
            recoveries,
          );
        }
        return;
      }
    },
    cancelToolCall: (
      state,
      action: PayloadAction<{
        toolCallId: string;
      }>,
    ) => {
      const toolCallState = findToolCallById(
        state.history,
        action.payload.toolCallId,
      );
      if (toolCallState) {
        toolCallState.status = "canceled";
        endToolCallTiming(toolCallState);
      }
    },
    errorToolCall: (
      state,
      action: PayloadAction<{
        toolCallId: string;
        output?: ContextItem[]; // optional for convenience
      }>,
    ) => {
      const toolCallState = findToolCallById(
        state.history,
        action.payload.toolCallId,
      );
      if (toolCallState) {
        toolCallState.status = "errored";
        endToolCallTiming(toolCallState);
        if (action.payload.output) {
          toolCallState.output = action.payload.output;
        }
      }
    },
    acceptToolCall: (
      state,
      action: PayloadAction<{
        toolCallId: string;
      }>,
    ) => {
      const toolCallState = findToolCallById(
        state.history,
        action.payload.toolCallId,
      );
      if (toolCallState && toolCallState.status !== "canceled") {
        toolCallState.status = "done";
        endToolCallTiming(toolCallState);
      }
    },
    /** Merge progress into the subagent run a tool call started. */
    updateSubagentRun: (
      state,
      action: PayloadAction<{
        toolCallId: string;
        run: Partial<SubagentRunState>;
      }>,
    ) => {
      const toolCallState = findToolCallById(
        state.history,
        action.payload.toolCallId,
      );
      if (!toolCallState) return;
      // Loading the session ended the run (see interruptSubagentRuns): a run
      // still winding down in this window must not overwrite that result.
      if (toolCallState.subagent?.status === "interrupted") return;
      const previous = toolCallState.subagent ?? {
        agent: "",
        prompt: "",
        status: "queued" as const,
        toolCalls: [],
        text: "",
      };
      toolCallState.subagent = { ...previous, ...action.payload.run };
    },
    setToolCallCalling: (
      state,
      action: PayloadAction<{
        toolCallId: string;
      }>,
    ) => {
      const toolCallState = findToolCallById(
        state.history,
        action.payload.toolCallId,
      );
      if (toolCallState) {
        toolCallState.status = "calling";
        toolCallState.startedAt ??= Date.now();
      }
    },
    setToolCallPolicyNote: (
      state,
      action: PayloadAction<{
        toolCallId: string;
        note: string;
        rule?: string;
        source?: string;
      }>,
    ) => {
      const toolCallState = findToolCallById(
        state.history,
        action.payload.toolCallId,
      );
      if (toolCallState) {
        toolCallState.policyNote = action.payload.note;
        if (action.payload.rule) toolCallState.policyRule = action.payload.rule;
        if (action.payload.source) {
          toolCallState.policySource = action.payload.source;
        }
      }
    },
    setToolCallChangedNote: (
      state,
      action: PayloadAction<{ toolCallId: string; note?: string }>,
    ) => {
      const toolCallState = findToolCallById(
        state.history,
        action.payload.toolCallId,
      );
      if (toolCallState) toolCallState.changedNote = action.payload.note;
    },
    setToolCallTimer: (
      state,
      action: PayloadAction<{
        toolCallId: string;
        timer: ToolCallState["askTimer"];
      }>,
    ) => {
      const toolCallState = findToolCallById(
        state.history,
        action.payload.toolCallId,
      );
      if (toolCallState) toolCallState.askTimer = action.payload.timer;
    },
    setToolCallDecision: (
      state,
      action: PayloadAction<{
        toolCallId: string;
        decision: NonNullable<ToolCallState["decision"]>;
      }>,
    ) => {
      const toolCallState = findToolCallById(
        state.history,
        action.payload.toolCallId,
      );
      if (toolCallState) {
        toolCallState.decision = action.payload.decision;
      }
    },
    setMode: (state, action: PayloadAction<MessageModes>) => {
      state.mode = action.payload;
    },
    setIsInEdit: (state, action: PayloadAction<boolean>) => {
      state.isInEdit = action.payload;
    },
    setHasReasoningEnabled: (
      state,
      action: PayloadAction<boolean | undefined>,
    ) => {
      state.hasReasoningEnabled = action.payload;
    },
    setPromptCacheState: (
      state,
      action: PayloadAction<PromptCacheSessionState>,
    ) => {
      state.promptCache = action.payload;
    },
    /** What a request offered; it also settles an "Apply now". */
    setSentToolList: (
      state,
      action: PayloadAction<{
        key: string;
        tools: Tool[];
        thinkingCut?: number;
      }>,
    ) => {
      const { thinkingCut, ...sent } = action.payload;
      state.sentToolList = sent;
      state.thinkingCutAt = thinkingCut;
      state.applyToolChangesNext = undefined;
    },
    applyToolChangesNow: (state) => {
      state.applyToolChangesNext = true;
    },
    /** "Apply when the cache goes cold" for this set of changes */
    keepToolChangesQueued: (state, action: PayloadAction<string>) => {
      state.toolChangeChoiceMade = action.payload;
    },
    setPromptProgress: (
      state,
      action: PayloadAction<PromptProgress | undefined>,
    ) => {
      state.promptProgress = action.payload;
      if (action.payload) noteStreamData(state);
    },
    setRecoveryHold: (state, action: PayloadAction<boolean>) => {
      state.recoveryHold = action.payload || undefined;
      if (action.payload) noteStreamData(state);
    },
    /**
     * A retry notice arrived, or (undefined) the next try started. The wait
     * is not stream data: the silence hint keeps measuring from the last
     * real batch.
     */
    setRetryNotice: (state, action: PayloadAction<RetryNotice | undefined>) => {
      state.retryNotice = action.payload
        ? { ...action.payload, deadline: Date.now() + action.payload.waitMs }
        : undefined;
    },
    setAnsweredRoute: (
      state,
      action: PayloadAction<{ model: string; route: string } | undefined>,
    ) => {
      state.answeredRoute = action.payload;
    },
    setPromptCacheInputTokens: (state, action: PayloadAction<number>) => {
      state.promptCache = {
        ...(state.promptCache ?? INITIAL_PROMPT_CACHE_STATE),
        lastInputTokens: action.payload,
      };
    },
    /**
     * When the last request to a local model server started. Models with
     * cache control get it from resolvePromptCache; a local server's cache
     * has no control, so this is what says it may still be warm.
     */
    setPromptCacheRequestAt: (state, action: PayloadAction<number>) => {
      state.promptCache = {
        ...(state.promptCache ?? INITIAL_PROMPT_CACHE_STATE),
        lastRequestAt: action.payload,
      };
    },
    /** A local server's last reported prompt-reading speed (tokens/s). */
    setPromptReadSpeed: (state, action: PayloadAction<number>) => {
      state.promptCache = {
        ...(state.promptCache ?? INITIAL_PROMPT_CACHE_STATE),
        promptTokensPerSecond: action.payload,
      };
    },
    setPromptCacheKey: (state, action: PayloadAction<PromptCacheKey>) => {
      state.promptCache = {
        ...(state.promptCache ?? INITIAL_PROMPT_CACHE_STATE),
        lastKey: action.payload,
      };
    },
    recordCacheRequest: (state, action: PayloadAction<CacheLedgerEntry>) => {
      const current = state.promptCache ?? INITIAL_PROMPT_CACHE_STATE;
      state.promptCache = {
        ...current,
        ledger: appendLedger(current.ledger, action.payload),
      };
    },
    recordRequestFailure: (state, action: PayloadAction<RequestFailure>) => {
      const current = state.promptCache ?? INITIAL_PROMPT_CACHE_STATE;
      state.promptCache = {
        ...current,
        failures: appendFailure(current.failures, action.payload),
      };
    },
    recordCacheMiss: (state, action: PayloadAction<PromptCacheMiss>) => {
      const current = state.promptCache ?? INITIAL_PROMPT_CACHE_STATE;
      state.promptCache = {
        ...current,
        misses: (current.misses ?? 0) + 1,
        lastMiss: action.payload,
      };
    },
    acknowledgeCacheMisses: (state) => {
      const current = state.promptCache ?? INITIAL_PROMPT_CACHE_STATE;
      state.promptCache = { ...current, missesAcknowledged: current.misses };
    },
    dismissColdCacheNotice: (state, action: PayloadAction<number>) => {
      const current = state.promptCache ?? INITIAL_PROMPT_CACHE_STATE;
      state.promptCache = { ...current, dismissedColdFor: action.payload };
    },
    markTextToolCallNotRun: (state) => {
      const last = state.history.at(-1);
      if (last?.message.role === "assistant") last.textToolCallNotRun = true;
    },
    noteToolDialectLeak: (
      state,
      action: PayloadAction<{ model: string; dialect: ToolDialectSetting }>,
    ) => {
      const notices = state.toolDialectNotices ?? {};
      if (notices[action.payload.model]) return;
      state.toolDialectNotices = {
        ...notices,
        [action.payload.model]: {
          dialect: action.payload.dialect,
          dismissed: false,
        },
      };
    },
    dismissToolDialectNotice: (state, action: PayloadAction<string>) => {
      const entry = state.toolDialectNotices?.[action.payload];
      if (entry) entry.dismissed = true;
    },
    dismissCachingOffNotice: (state) => {
      const current = state.promptCache ?? INITIAL_PROMPT_CACHE_STATE;
      state.promptCache = { ...current, dismissedCachingOff: true };
    },
    setNewestToolbarPreviewForInput: (
      state,
      {
        payload,
      }: PayloadAction<{
        inputId: string;
        contextItemId: string;
      }>,
    ) => {
      state.newestToolbarPreviewForInput[payload.inputId] =
        payload.contextItemId;
    },
    setCompactionPlan: (
      state,
      { payload }: PayloadAction<CompactionPlan | undefined>,
    ) => {
      state.compactionPlan = payload;
    },
    setPreparedCompaction: (
      state,
      { payload }: PayloadAction<PreparedCompaction | undefined>,
    ) => {
      state.preparedCompaction = payload;
    },
    /** Saves a prepared summary at once, with no request (C105, C108). */
    applyPreparedSummary: (
      state,
      { payload }: PayloadAction<{ index: number; summary: string }>,
    ) => {
      applySummaryToSession(state, payload.index, payload.summary);
    },
    /** Puts the conversation back when the applied summary could not be saved. */
    restoreAppliedSummary: (
      state,
      {
        payload,
      }: PayloadAction<{
        index: number;
        item: ChatHistoryItemWithMessageId;
        usage: SessionState["usage"];
        promptCache: SessionState["promptCache"];
        contextPercentage: SessionState["contextPercentage"];
        sentToolList: SessionState["sentToolList"];
        applyToolChangesNext: SessionState["applyToolChangesNext"];
        toolChangeChoiceMade: SessionState["toolChangeChoiceMade"];
        thinkingCutAt: SessionState["thinkingCutAt"];
        isPruned: SessionState["isPruned"];
        contextRemovalUndo: SessionState["contextRemovalUndo"];
        compactionPlan: SessionState["compactionPlan"];
        preparedCompaction: SessionState["preparedCompaction"];
        compactionHold: SessionState["compactionHold"];
      }>,
    ) => {
      if (!state.history[payload.index]) return;
      state.history[payload.index] = payload.item;
      state.usage = payload.usage;
      state.promptCache = payload.promptCache;
      state.contextPercentage = payload.contextPercentage;
      state.sentToolList = payload.sentToolList;
      state.applyToolChangesNext = payload.applyToolChangesNext;
      state.toolChangeChoiceMade = payload.toolChangeChoiceMade;
      state.thinkingCutAt = payload.thinkingCutAt;
      state.isPruned = payload.isPruned;
      state.contextRemovalUndo = payload.contextRemovalUndo;
      state.compactionPlan = payload.compactionPlan;
      state.preparedCompaction = payload.preparedCompaction;
      state.compactionHold = payload.compactionHold;
    },
    /** "Not now" on the prepared notice. */
    dismissPreparedCompaction: (state) => {
      if (state.preparedCompaction) state.preparedCompaction.dismissed = true;
    },
    setCompactionHold: (
      state,
      { payload }: PayloadAction<CompactionHoldState | undefined>,
    ) => {
      state.compactionHold = payload;
    },
    /** The prepared notice said pre-warm is off, for this plan. */
    notePrewarmOff: (state, { payload }: PayloadAction<string>) => {
      state.prewarmOffNoted ??= payload;
    },
    /** Continue anyway: the plan's later turns are not held again. */
    continueAfterCompactionHold: (
      state,
      { payload }: PayloadAction<string>,
    ) => {
      state.compactionHoldContinued = payload;
      state.compactionHold = undefined;
    },
    setCompactionLoading: (
      state,
      action: PayloadAction<
        | {
            index: number;
            loading: true;
            startedAt: number;
            spanTokens?: number;
            requestId?: string;
          }
        | { index: number; loading: false }
      >,
    ) => {
      const { index } = action.payload;
      if (action.payload.loading) {
        const { startedAt, spanTokens, requestId } = action.payload;
        state.compactionLoading[index] = {
          startedAt,
          ...(spanTokens !== undefined && { spanTokens }),
          ...(requestId !== undefined && { requestId }),
        };
      } else {
        delete state.compactionLoading[index];
      }
    },
    setInlineErrorMessage: (
      state,
      action: PayloadAction<SessionState["inlineErrorMessage"]>,
    ) => {
      state.inlineErrorMessage = action.payload;
    },
    setIsPruned: (state, action: PayloadAction<boolean>) => {
      state.isPruned = action.payload;
    },
    setContextPercentage: (state, action: PayloadAction<number>) => {
      state.contextPercentage = action.payload;
    },
    addRequestUsageToSession: (
      state,
      action: PayloadAction<{ provider: string; model: string; usage: Usage }>,
    ) => {
      const { provider, model, usage } = action.payload;
      state.usage = addRequestUsage(state.usage, provider, model, usage);
    },
  },
  selectors: {
    selectIsGatheringContext: (state) => {
      const curHistoryItem = state.history.at(-1);
      return curHistoryItem?.isGatheringContext || false;
    },
  },
  extraReducers: (builder) => {
    addPassthroughCases(builder, [streamResponseThunk]);
    // Last: it adds a matcher, and the builder takes no case after one
    addRuntimeCases(builder);
  },
});

function addPassthroughCases(
  builder: ActionReducerMapBuilder<SessionState>,
  thunks: AsyncThunk<any, any, any>[],
) {
  thunks.forEach((thunk) => {
    builder
      .addCase(thunk.fulfilled, (_state, _action) => {})
      .addCase(thunk.rejected, (_state, _action) => {})
      .addCase(thunk.pending, (_state, _action) => {});
  });
}

export const selectApplyStateByStreamId = createSelector(
  [
    (state: RootState) => state.session.codeBlockApplyStates.states,
    (_state: RootState, streamId?: string) => streamId,
  ],
  (states, streamId) => {
    return states.find((state) => state.streamId === streamId);
  },
);

export const selectApplyStateByToolCallId = createSelector(
  [
    (state: RootState) => state.session.codeBlockApplyStates.states,
    (_state: RootState, toolCallId?: string) => toolCallId,
  ],
  (states, toolCallId) => {
    if (toolCallId) {
      return states.find((state) => state.toolCallId === toolCallId);
    }
  },
);

/** An assistant item that has no text and no call yet: the place a reply streams into. */
function isReplyPlaceholder(item: ChatHistoryItem): boolean {
  const m = item.message;
  if (m.role !== "assistant") return false;
  if (m.toolCalls?.length || item.toolCallStates?.length) return false;
  return renderChatMessage(m).trim() === "";
}

/**
 * Where a boundary report goes: before the person's message that is about to
 * be sent, else after the tool results; never after the reply placeholder.
 */
export function boundaryReportIndex(
  history: readonly ChatHistoryItem[],
): number {
  let end = history.length;
  while (end > 0 && isReplyPlaceholder(history[end - 1])) end--;
  const last = history[end - 1];
  if (last?.message.role === "user" && !isBoundaryReport(last.message)) {
    return end - 1;
  }
  return end;
}

export const {
  enqueueMessage,
  removeQueuedMessage,
  moveQueuedMessage,
  clearQueuedMessages,
  setQueuePaused,
  pauseQueuedMessages,
  requestQueuedMessagesSend,
  clearQueuedMessagesSendRequest,
  steerQueuedMessages,
  setSteeredMessages,
  takeQueuedMessages,
  updateFileSymbols,
  setContextItemsAtIndex,
  addContextItemsAtIndex,
  setAppliedRulesAtIndex,
  setInactive,
  dropTrailingEmptyAssistant,
  discardPartialReply,
  streamUpdate,
  noteStreamSent,
  noteStreamEnded,
  noteToolCheckStep,
  newSession,
  updateSessionTitle,
  setLoadingSessionId,
  setSessionLoadNotice,
  setEditUndo,
  restoreHistoryBeforeEdit,
  addHighlightedCode,
  addPromptCompletionPair,
  setActive,
  startPreparing,
  endPreparing,
  startRetryWait,
  endRetryWait,
  startWait,
  endWait,
  keepWaiting,
  submitEditorAndInitAtIndex,
  truncateHistoryToMessage,
  fillHistoryRange,
  updateHistoryItemAtIndex,
  clearDanglingMessages,
  clearTurnInterruption,
  setMainEditorContentTrigger,
  deleteMessage,
  deleteCompaction,
  applyContextRemovals,
  undoContextRemovals,
  clearContextRemovalUndo,
  addCheckpointSnapshot,
  setCheckpoints,
  setTaskPlan,
  setPlanFile,
  setSessionEnvironment,
  addBoundaryReport,
  startReportTurn,
  setEnvironmentOff,
  clearToolCallArguments,
  setLoop,
  setLoopRequested,
  setModeAfterLoop,
  setIsGatheringContext,
  resetNextCodeBlockToApplyIndex,
  updateApplyState,
  abortStream,
  setToolCallCalling,
  updateSubagentRun,
  setToolCallPolicyNote,
  setToolCallChangedNote,
  setToolCallDecision,
  setToolCallTimer,
  cancelToolCall,
  errorToolCall,
  acceptToolCall,
  setToolGenerated,
  dropPhantomToolCalls,
  setToolCallEvidence,
  renameToolCall,
  noteArrivedToolCall,
  updateToolCallOutput,
  setProcessedToolCallArgs,
  setRepairedToolCallArgs,
  setMode,
  setIsSessionMetadataLoading,
  setAllSessionMetadata,
  addSessionMetadata,
  updateSessionMetadata,
  deleteSessionMetadata,
  setNewestToolbarPreviewForInput,
  setIsInEdit,
  setHasReasoningEnabled,
  setPromptCacheState,
  setPromptCacheInputTokens,
  setPromptCacheRequestAt,
  setPromptReadSpeed,
  setPromptProgress,
  setRecoveryHold,
  setRetryNotice,
  setAnsweredRoute,
  addRequestUsageToSession,
  setPromptCacheKey,
  recordCacheMiss,
  recordCacheRequest,
  recordRequestFailure,
  acknowledgeCacheMisses,
  dismissColdCacheNotice,
  dismissCachingOffNotice,
  setSentToolList,
  applyToolChangesNow,
  keepToolChangesQueued,
  markTextToolCallNotRun,
  noteToolDialectLeak,
  dismissToolDialectNotice,
  setInlineErrorMessage,
  setIsPruned,
  setContextPercentage,
  setCompactionLoading,
  setCompactionPlan,
  setPreparedCompaction,
  applyPreparedSummary,
  restoreAppliedSummary,
  dismissPreparedCompaction,
  setCompactionHold,
  continueAfterCompactionHold,
  notePrewarmOff,
} = sessionSlice.actions;

export const { selectIsGatheringContext } = sessionSlice.selectors;

export default sessionSlice.reducer;
