import type {
  ChatHistoryItem,
  ReadDedupNoteMeta,
  ToolCallRecovery,
  ToolStatus,
} from "core/index.js";
import { createHistoryItem } from "core/util/messageConversion.js";

import { loadSessionById, updateSessionHistory } from "../session.js";
import { checkpointIndex } from "../stream/checkpoint.js";
import { logger } from "../util/logger.js";

import { BaseService } from "./BaseService.js";

/**
 * State managed by the ChatHistoryService
 */
export interface ChatHistoryState {
  history: ChatHistoryItem[];
  compactionIndex: number | null;
  sessionId: string;
  isRemoteMode: boolean;
}

/**
 * Service for managing chat history as the single source of truth
 * Provides immutable updates and automatic React integration via events
 */
/**
 * How many history snapshots undo keeps. Every change pushed a copy of the
 * whole history and nothing trimmed it, so the stack grew with the square
 * of the session. Nothing in the CLI calls undo today; the cap keeps the API.
 */
export const MAX_UNDO_SNAPSHOTS = 50;

/** The statuses that end a tool call's run. */
const ENDED_STATUSES = new Set<ToolStatus>(["done", "errored", "canceled"]);

function pushBounded<T>(stack: T[], item: T): void {
  stack.push(item);
  if (stack.length > MAX_UNDO_SNAPSHOTS) {
    stack.splice(0, stack.length - MAX_UNDO_SNAPSHOTS);
  }
}

export class ChatHistoryService extends BaseService<ChatHistoryState> {
  // Simple undo/redo stacks for history snapshots, at most
  // MAX_UNDO_SNAPSHOTS each
  private past: ChatHistoryItem[][] = [];
  private future: ChatHistoryItem[][] = [];
  // Memoized snapshot for referential stability in getState()
  private _memoSnapshot: {
    stateRef: ChatHistoryState | null;
    historyRef: ChatHistoryItem[] | null;
    snapshot: ChatHistoryState | null;
  } = { stateRef: null, historyRef: null, snapshot: null };

  constructor() {
    super("ChatHistoryService", {
      history: [],
      compactionIndex: null,
      sessionId: "",
      isRemoteMode: false,
    });
    this.setMaxListeners(50);
  }

  private setHistoryInternal(
    history: ChatHistoryItem[],
    options: {
      recordUndo?: boolean;
      compactionIndex?: number | null;
      persist?: boolean; // set to false to skip persistence (rare)
    } = {},
  ): void {
    const { recordUndo = true, compactionIndex, persist } = options;
    const prev = this.currentState.history;
    if (recordUndo) {
      pushBounded(this.past, [...prev]);
      this.future = [];
    }
    this.setState({
      history: [...history],
      compactionIndex:
        compactionIndex === undefined
          ? this.findCompactionIndex(history)
          : compactionIndex,
    });

    if (this.currentState.isRemoteMode) {
      // Skip persistence in remote mode
    } else if (persist !== false) {
      updateSessionHistory(history);
    }
  }

  /**
   * Initialize the service with optional session
   * If no session is provided, we delay session creation until content is added
   */
  async doInitialize(
    session?: any,
    isRemoteMode = false,
  ): Promise<ChatHistoryState> {
    logger.debug("Initializing ChatHistoryService", {
      sessionId: session?.sessionId,
      historyLength: session?.history?.length,
      isRemoteMode,
    });

    if (session) {
      return {
        history: session.history || [],
        compactionIndex: this.findCompactionIndex(session.history || []),
        sessionId: session.sessionId,
        isRemoteMode,
      };
    }

    return {
      history: [],
      compactionIndex: null,
      sessionId: "",
      isRemoteMode,
    };
  }

  /**
   * Add a user message to the history
   */
  addUserMessage(content: string, contextItems: any[] = []): ChatHistoryItem {
    const newMessage = createHistoryItem(
      {
        role: "user",
        content,
      },
      contextItems,
    );

    const newHistory = [...this.currentState.history, newMessage];
    this.setHistoryInternal(newHistory);

    logger.debug("Added user message", {
      contentLength: content.length,
      contextItemCount: contextItems.length,
      newHistoryLength: newHistory.length,
    });

    return newMessage;
  }

  /**
   * Add an assistant message to the history
   */
  addAssistantMessage(
    content: string,
    toolCalls?: any[],
    usage?: any,
    reasoning?: ChatHistoryItem["reasoning"],
  ): ChatHistoryItem {
    const message: any = {
      role: "assistant",
      content,
    };

    if (toolCalls && toolCalls.length > 0) {
      message.toolCalls = toolCalls;
    }

    if (usage) {
      message.usage = usage;
    }

    const toolCallStates = toolCalls?.map((tc) => {
      const id = tc.id;
      const name = tc.function?.name ?? tc.name;
      // Prefer explicit string arguments; otherwise stringify object arguments
      let rawArgStr: string;
      if (typeof tc.arguments === "string") {
        rawArgStr = tc.arguments;
      } else if (typeof tc.function?.arguments === "string") {
        rawArgStr = tc.function.arguments;
      } else if (tc.arguments === undefined) {
        rawArgStr =
          tc.function?.arguments === undefined
            ? "{}"
            : String(tc.function.arguments);
      } else {
        rawArgStr = JSON.stringify(tc.arguments);
      }

      // parsedArgs: prefer object, else parse the string if possible
      let parsedArgs: any = {};
      if (tc && typeof tc.arguments === "object" && tc.arguments !== null) {
        parsedArgs = tc.arguments;
      } else if (typeof rawArgStr === "string") {
        try {
          parsedArgs = JSON.parse(rawArgStr);
        } catch {
          parsedArgs = {};
        }
      }

      return {
        toolCallId: id,
        toolCall: {
          id,
          type: "function" as const,
          function: {
            name,
            arguments: rawArgStr,
          },
        },
        status: "generated" as ToolStatus,
        parsedArgs,
      };
    });

    const newMessage = createHistoryItem(message, [], toolCallStates);
    if (reasoning) newMessage.reasoning = reasoning;
    const newHistory = [...this.currentState.history, newMessage];
    this.setHistoryInternal(newHistory);

    logger.debug("Added assistant message", {
      contentLength: content.length,
      toolCallCount: toolCalls?.length || 0,
      newHistoryLength: newHistory.length,
    });

    return newMessage;
  }

  /**
   * Add a system message to the history
   */
  addSystemMessage(content: string): ChatHistoryItem {
    const newMessage = createHistoryItem({
      role: "system",
      content,
    });

    const newHistory = [...this.currentState.history, newMessage];
    this.setHistoryInternal(newHistory);

    logger.debug("Added system message", {
      contentLength: content.length,
      newHistoryLength: newHistory.length,
    });

    return newMessage;
  }

  /**
   * Add a generic history item
   */
  addHistoryItem(item: ChatHistoryItem): ChatHistoryItem {
    const newHistory = [...this.currentState.history, item];
    this.setHistoryInternal(newHistory);

    logger.debug("Added history item", {
      role: item.message.role,
      newHistoryLength: newHistory.length,
    });

    return item;
  }

  /**
   * Update a tool call state within a message
   */
  updateToolCallState(
    messageIndex: number,
    toolCallId: string,
    updates: Partial<{
      status: ToolStatus;
      output: any[];
      recoveries: ToolCallRecovery[];
      startedAt: number;
      endedAt: number;
    }>,
  ): void {
    const newHistory = [...this.currentState.history];
    const message = newHistory[messageIndex];

    if (!message?.toolCallStates) {
      logger.warn("No tool call states found at message index", {
        messageIndex,
        toolCallId,
      });
      return;
    }

    const toolState = message.toolCallStates.find(
      (ts) => ts.toolCallId === toolCallId,
    );

    if (!toolState) {
      logger.warn("Tool call state not found", {
        messageIndex,
        toolCallId,
        availableIds: message.toolCallStates.map((ts) => ts.toolCallId),
      });
      return;
    }

    // The end of the call's run, kept once, as the IDE keeps it
    const ended =
      updates.status !== undefined && ENDED_STATUSES.has(updates.status)
        ? { endedAt: toolState.endedAt ?? Date.now() }
        : {};

    // Create a new message with updated tool state (immutable)
    newHistory[messageIndex] = {
      ...message,
      toolCallStates: message.toolCallStates.map((ts) =>
        ts.toolCallId === toolCallId ? { ...ts, ...ended, ...updates } : ts,
      ),
    };

    this.setHistoryInternal(newHistory);

    logger.debug("Updated tool call state", {
      messageIndex,
      toolCallId,
      updates,
    });
  }

  /**
   * Add a tool result to the history
   */
  addToolResult(
    toolCallId: string,
    result: string,
    status: ToolStatus = "done",
    /** Set when `result` is a read note or diff (core/tools/readDedup.ts). */
    readDedup?: ReadDedupNoteMeta,
  ): void {
    // Find the last assistant message with this tool call
    let targetIndex = -1;
    for (let i = this.currentState.history.length - 1; i >= 0; i--) {
      const item = this.currentState.history[i];
      if (item.message.role === "assistant" && item.toolCallStates) {
        const hasToolCall = item.toolCallStates.some(
          (ts) => ts.toolCallId === toolCallId,
        );
        if (hasToolCall) {
          targetIndex = i;
          break;
        }
      }
    }

    if (targetIndex >= 0) {
      this.updateToolCallState(targetIndex, toolCallId, {
        status,
        output: [
          {
            content: result,
            name: "Tool Result",
            description: "Tool execution result",
            ...(readDedup && { readDedup }),
          },
        ],
      });
    } else {
      logger.warn("Could not find message for tool result", { toolCallId });
    }
  }

  /** What was repaired or reinterpreted in a call before it ran */
  recordToolCallRecoveries(
    toolCallId: string,
    recoveries: ToolCallRecovery[],
  ): void {
    const index = this.currentState.history.findLastIndex((item) =>
      item.toolCallStates?.some((ts) => ts.toolCallId === toolCallId),
    );
    if (index >= 0) {
      this.updateToolCallState(index, toolCallId, { recoveries });
    }
  }

  /**
   * Update a tool's status (e.g., set to "calling" immediately on approval)
   */
  updateToolStatus(toolCallId: string, status: ToolStatus): void {
    // Find the last assistant message with this tool call
    let targetIndex = -1;
    for (let i = this.currentState.history.length - 1; i >= 0; i--) {
      const item = this.currentState.history[i];
      if (item.message.role === "assistant" && item.toolCallStates) {
        const hasToolCall = item.toolCallStates.some(
          (ts) => ts.toolCallId === toolCallId,
        );
        if (hasToolCall) {
          targetIndex = i;
          break;
        }
      }
    }

    if (targetIndex >= 0) {
      // A running call is timed from here
      this.updateToolCallState(targetIndex, toolCallId, {
        status,
        ...(status === "calling" ? { startedAt: Date.now() } : {}),
      });
    } else {
      logger.warn("Could not find message for tool status update", {
        toolCallId,
        status,
      });
    }
  }

  /**
   * Perform compaction on the history
   */
  compact(newHistory: ChatHistoryItem[], compactionIndex: number): void {
    this.setHistoryInternal(newHistory, { compactionIndex });

    logger.debug("Compacted history", {
      oldLength: this.currentState.history.length,
      newLength: newHistory.length,
      compactionIndex,
    });
  }

  /**
   * Clear the chat history
   */
  clear(): void {
    this.setHistoryInternal([], { compactionIndex: null });

    logger.debug("Cleared chat history");
  }

  /**
   * Load a session into the service
   */
  async loadSession(sessionId: string): Promise<void> {
    const session = loadSessionById(sessionId);
    if (session) {
      // Load new history without recording undo; set sessionId separately
      this.setHistoryInternal(session.history, { recordUndo: false });
      this.setState({ sessionId: session.sessionId });

      logger.debug("Loaded session", {
        sessionId,
        historyLength: session.history.length,
      });
    } else {
      logger.warn("Session not found", { sessionId });
    }
  }

  /**
   * Get an immutable copy of the current history
   */
  getHistory(): ChatHistoryItem[] {
    return [...this.currentState.history];
  }

  /**
   * Get history for LLM (considering compaction)
   */
  getHistoryForLLM(compactionIndex?: number | null): ChatHistoryItem[] {
    const index = compactionIndex ?? this.currentState.compactionIndex;
    const full = this.currentState.history;
    if (index === null || index === undefined || index >= full.length) {
      return this.getHistory();
    }
    const systemMessage = full[0]?.message?.role === "system" ? full[0] : null;
    const messagesFromCompaction = full.slice(index);
    return systemMessage && index > 0
      ? [systemMessage, ...messagesFromCompaction]
      : messagesFromCompaction;
  }

  /**
   * Set the entire history (for remote mode or special cases)
   */
  setHistory(history: ChatHistoryItem[]): void {
    this.setHistoryInternal(history);
    logger.debug("Set entire history", {
      historyLength: history.length,
    });
  }

  /**
   * Update compaction index
   */
  setCompactionIndex(index: number | null): void {
    this.setState({
      compactionIndex: index,
    });

    logger.debug("Updated compaction index", { index });
  }

  /**
   * Find compaction index in history
   */
  private findCompactionIndex(history: ChatHistoryItem[]): number | null {
    // The newest: a second compaction continues from the first
    const idx = checkpointIndex(history);
    return idx === -1 ? null : idx;
  }

  // Undo/Redo API
  canUndo(): boolean {
    return this.past.length > 0;
  }

  canRedo(): boolean {
    return this.future.length > 0;
  }

  undo(): void {
    if (!this.canUndo()) return;
    const prev = this.past.pop()!;
    pushBounded(this.future, [...this.currentState.history]);
    this.setHistoryInternal(prev, { recordUndo: false });
  }

  redo(): void {
    if (!this.canRedo()) return;
    const next = this.future.pop()!;
    pushBounded(this.past, [...this.currentState.history]);
    this.setHistoryInternal(next, { recordUndo: false });
  }

  /**
   * Carry on in another session that holds the same history, as /fork does:
   * the history stays, later changes are saved to that session.
   */
  adoptSession(sessionId: string): void {
    this.setState({ sessionId });
  }

  /**
   * Get current session ID
   */
  getSessionId(): string {
    return this.currentState.sessionId;
  }

  /**
   * Check if in remote mode
   */
  isRemoteMode(): boolean {
    return this.currentState.isRemoteMode;
  }

  /**
   * Set remote mode
   */
  setRemoteMode(isRemote: boolean): void {
    this.setState({
      isRemoteMode: isRemote,
    });
  }

  /**
   * Override getState to ensure deep immutability for history array
   */
  getState(): ChatHistoryState {
    const stateRef = this.currentState;
    const historyRef = stateRef.history;

    // If neither the state object nor the history reference changed,
    // return the same memoized snapshot to preserve referential stability
    if (
      this._memoSnapshot.snapshot &&
      this._memoSnapshot.stateRef === stateRef &&
      this._memoSnapshot.historyRef === historyRef
    ) {
      return this._memoSnapshot.snapshot;
    }

    // Build a memoized snapshot object with getters to:
    // - keep the outer object reference stable when unchanged
    // - return a fresh copy of history on each access to prevent external mutation
    const snapshot = {} as ChatHistoryState;
    Object.defineProperties(snapshot, {
      history: {
        enumerable: true,
        get: () => [...stateRef.history],
      },
      compactionIndex: {
        enumerable: true,
        get: () => stateRef.compactionIndex,
      },
      sessionId: {
        enumerable: true,
        get: () => stateRef.sessionId,
      },
      isRemoteMode: {
        enumerable: true,
        get: () => stateRef.isRemoteMode,
      },
    });

    this._memoSnapshot = { stateRef, historyRef, snapshot };
    return snapshot;
  }
}
