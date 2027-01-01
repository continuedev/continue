import { createAsyncThunk, unwrapResult } from "@reduxjs/toolkit";
import { ChatMessage, ToolCallState } from "core";
import { renderContextItems } from "core/util/messageContent";
import { mergeQueuedMessages } from "../../components/mainInput/util/queuedMessages";
import { noteAgentCut } from "../../util/chatDebugLog";
import {
  ChatHistoryItemWithMessageId,
  pauseQueuedMessages,
  removeQueuedMessage,
  requestQueuedMessagesSend,
  resetNextCodeBlockToApplyIndex,
  setActive,
  setInactive,
  setInlineErrorMessage,
  streamUpdate,
} from "../slices/sessionSlice";
import { holdAtBoundary } from "../sessions/runControl";
import {
  AppThunkDispatch,
  RootState,
  ThunkApiType,
  ThunkExtrasType,
} from "../store";
import { findAllCurToolCalls, findToolCallById } from "../util";
import { addUserInputToHistory } from "./addUserInputToHistory";
import {
  compactAtToolRound,
  explainCompactionBlocked,
  toolRoundCompactionNeed,
} from "./compactAtToolRound";
import { addItemBudgetNote } from "./loopHolds";
import { checkpointSession } from "./session";
import { streamNormalInput } from "./streamNormalInput";
import { streamThunkWrapper } from "./streamThunkWrapper";
import { STOPPED } from "./turnWaits";

/**
 * Determines if we should continue streaming based on tool call completion status.
 */
function areAllToolsDoneStreaming(
  calls: readonly ToolCallState[],
  continueAfterToolRejection: boolean | undefined,
): boolean {
  // Only continue if all tool calls are complete
  return calls.every(
    (tc) =>
      tc.status === "done" ||
      tc.status === "errored" ||
      (continueAfterToolRejection && tc.status === "canceled"),
  );
}

/**
 * The calls of the reply `toolCallId` belongs to: those of its message and of
 * every message after it up to the next person's message (a reply can be
 * split by a reasoning chunk, and a tool result can sit between its parts).
 * A call listed twice is taken as its later copy. Empty when no message has
 * the call.
 */
export function replyToolCalls(
  history: readonly ChatHistoryItemWithMessageId[],
  toolCallId: string,
): ToolCallState[] {
  const from = history.findLastIndex((item) =>
    item.toolCallStates?.some((tc) => tc.toolCallId === toolCallId),
  );
  if (from === -1) return [];
  const calls = new Map<string, ToolCallState>();
  for (let i = from; i < history.length; i++) {
    const item = history[i];
    if (item.message.role === "user") break;
    for (const tc of item.toolCallStates ?? []) calls.set(tc.toolCallId, tc);
  }
  return [...calls.values()];
}

function isFinished(status: ToolCallState["status"]): boolean {
  return status === "done" || status === "errored" || status === "canceled";
}

/** The call already has its result in the history. */
function hasResult(
  history: ChatHistoryItemWithMessageId[],
  toolCallId: string,
): boolean {
  return history.some(
    (item) =>
      item.message.role === "tool" && item.message.toolCallId === toolCallId,
  );
}

/**
 * The step after a round of tool results is recorded: steering, the Loop
 * item's budget note, compaction when the next request would not fit, then the
 * next request. The normal path and Resume (runControl.ts) are this one
 * function. A pause in force stops it before anything of that is done.
 */
export async function continueAfterTools({
  dispatch,
  getState,
  extra,
  lastCallId,
  depth,
}: {
  dispatch: AppThunkDispatch;
  getState: () => RootState;
  extra: ThunkExtrasType;
  /** The last call of the round, for the Loop item's budget note */
  lastCallId: string | undefined;
  depth: number;
}): Promise<void> {
  // Capture the turn's signal now. Stop's abortStream() installs a fresh
  // controller, so a later read of streamAborter would see a live signal
  // and start the next request after Stop.
  const turnSignal = getState().session.streamAborter.signal;
  // Busy before the next request's own setActive(), so Stop in this gap
  // calls cancelStream(). Resume already does this for the same reason.
  // Auto-approved tools leave streaming on, so this is only for the gap
  // after approval, when nothing streams.
  if (!getState().session.isStreaming) dispatch(setActive());
  try {
    if (turnSignal.aborted) return;

    // Pause: the tools are done and recorded; no request, not even the
    // compaction's, starts. Resume runs this function again from here.
    if (await holdAtBoundary({ dispatch, getState, extra }, "after-tools")) {
      return;
    }
    if (turnSignal.aborted) return;

    // Steering: messages sent with "Send now" while the tools ran go in
    // here, after the tool results and before the next request, so the
    // model reads them in this turn. The providers merge the tool
    // results and this text into one user turn.
    const steered = (getState().session.queuedMessages ?? []).filter(
      (m) => m.steer,
    );
    const merged = mergeQueuedMessages(steered);
    if (merged) {
      steered.forEach((m) => dispatch(removeQueuedMessage(m.id)));
      const added = await addUserInputToHistory({
        ...merged,
        index: getState().session.history.length,
        dispatch,
        getState,
        ideMessenger: extra.ideMessenger,
        signal: turnSignal,
      });
      if (added === STOPPED || turnSignal.aborted) return;
    }
    if (turnSignal.aborted) return;
    // Loop mode: an item at 80% of a limit of its own is told, in the
    // last tool result, so it can wrap up
    if (lastCallId) {
      addItemBudgetNote(dispatch, getState, lastCallId);
    }
    // Past the force threshold the next request would drop the oldest
    // block: a summary is saved instead, with nobody asked (C117)
    const need = toolRoundCompactionNeed(getState());
    if (need) {
      const compacted = await compactAtToolRound({
        need,
        dispatch,
        getState,
        extra,
        signal: turnSignal,
      });
      if (compacted === "aborted") {
        noteAgentCut(
          "Compaction was aborted before the next request, so the agent did not continue.",
        );
        if (getState().session.isStreaming) {
          dispatch(setInactive());
          dispatch(
            setInlineErrorMessage({
              kind: "out-of-context",
              detail:
                "The agent stopped because compaction was aborted before the next request. Nothing was sent after that.",
            }),
          );
        }
        if (getState().session.queuedMessages.length) {
          dispatch(pauseQueuedMessages());
        }
        return;
      }
      if (compacted === "failed" || compacted === "none") {
        explainCompactionBlocked(dispatch, compacted, need, getState);
        return;
      }
    }
    if (turnSignal.aborted) return;
    unwrapResult(await dispatch(streamNormalInput({ depth: depth + 1 })));
  } finally {
    // Do not end a request that started after Stop: abortStream() installs a
    // fresh controller, and that request owns the turn now.
    if (
      turnSignal.aborted &&
      getState().session.isStreaming &&
      getState().session.streamAborter.signal === turnSignal
    ) {
      dispatch(setInactive());
    }
  }
}

/** Calls whose result is being written and sent on at this moment */
const answering = new Set<string>();

function toolsStillOut(state: RootState): boolean {
  return findAllCurToolCalls(state.session.history).some(
    (tc) =>
      tc.status === "calling" ||
      tc.status === "generated" ||
      tc.status === "generating",
  );
}

export const streamResponseAfterToolCall = createAsyncThunk<
  void,
  /** endTurn: record the tool result but do not send it to the model yet */
  { toolCallId: string; depth?: number; endTurn?: boolean },
  ThunkApiType
>(
  "chat/streamAfterToolCall",
  async ({ toolCallId, depth = 0, endTurn }, { dispatch, extra, getState }) => {
    // One result and one next request per call. A failed apply is reported
    // twice (the thunk's own "closed" and the editor's), and a second run here
    // starts a second agent loop writing into the same replies.
    const answered = getState().session.history.some(
      (item) =>
        item.message.role === "tool" && item.message.toolCallId === toolCallId,
    );
    if (answered || answering.has(toolCallId)) return;
    answering.add(toolCallId);
    // Busy from here until the next request starts or the turn ends: Stop
    // in that gap must see selectTurnBusy and call cancelStream().
    const turnSignal = getState().session.streamAborter.signal;
    const sentAtAtStart = getState().session.streamActivity?.sentAt;
    if (!getState().session.isStreaming) dispatch(setActive());
    const continuation = dispatch(
      streamThunkWrapper(async () => {
        const state = getState();
        // Anywhere in the history, not only the latest reply's last message: a
        // reply can be split into several messages, and a call that ends
        // late (a command that runs for a minute) is then in an earlier one
        const toolCallState = findToolCallById(
          state.session.history,
          toolCallId,
        );

        if (!toolCallState) {
          return; // in cases where edit tool is cancelled mid apply, this will be triggered
        }
        // Another call's answer wrote this result while this one waited
        if (hasResult(state.session.history, toolCallId)) return;

        const toolOutput = toolCallState.output ?? [];

        dispatch(resetNextCodeBlockToApplyIndex());

        // Create and dispatch the tool message
        const newMessage: ChatMessage = {
          role: "tool",
          content: renderContextItems(toolOutput),
          toolCallId,
        };
        dispatch(streamUpdate([newMessage]));
        // The tool ran: its result is saved now, not at the turn's end (STOR6)
        void checkpointSession(getState, extra.ideMessenger);
        if (endTurn) {
          // The turn ends here (e.g. a plan awaiting Build): the queue goes
          // now, as at any other turn end
          if (!turnSignal.aborted) dispatch(requestQueuedMessagesSend());
          dispatch(setInactive());
          return;
        }

        // Check if we should continue streaming based on tool call completion
        const history = getState().session.history;
        const replyCalls = replyToolCalls(history, toolCallId);

        if (replyCalls.length === 0) return;

        if (
          areAllToolsDoneStreaming(
            replyCalls,
            state.config.config.ui?.continueAfterToolRejection,
          )
        ) {
          // Every call of the reply is answered before the request goes, by
          // this answer: a call's result can be written long after the call
          // ended (an edit waits for the editor), and the answer of a call
          // that ended first would send the request without it, then this
          // one would send a second request beside it.
          for (const tc of replyCalls) {
            if (
              !hasResult(getState().session.history, tc.toolCallId) &&
              isFinished(tc.status)
            ) {
              dispatch(
                streamUpdate([
                  {
                    role: "tool",
                    content: renderContextItems(tc.output ?? []),
                    toolCallId: tc.toolCallId,
                  },
                ]),
              );
            }
          }
          if (turnSignal.aborted) return;
          await continueAfterTools({
            dispatch,
            getState,
            extra,
            lastCallId: replyCalls.at(-1)?.toolCallId,
            depth,
          });
        } else if (
          !replyCalls.some(
            (tc) =>
              tc.status === "generating" ||
              tc.status === "generated" ||
              tc.status === "calling",
          )
        ) {
          // A rejected tool ends the turn without another request: the
          // queue goes now, as at any other turn end. Stop keeps the chips.
          if (!turnSignal.aborted) dispatch(requestQueuedMessagesSend());
          dispatch(setInactive());
        }
      }),
    );
    try {
      await continuation;
    } finally {
      answering.delete(toolCallId);
      // Early returns (no call, result already written) must not leave the
      // turn streaming. Approval wait still has generated calls, so it stays.
      // A request started after Stop owns a fresh aborter and is left alone.
      // The wrapper saves after the continuation returns: a Loop item can
      // already be preparing or streaming by then, and ending that turn
      // cuts its reply ("streaming was already off").
      const now = getState().session;
      if (
        !toolsStillOut(getState()) &&
        now.isStreaming &&
        now.streamAborter.signal === turnSignal &&
        !now.preparing &&
        now.streamActivity?.sentAt === sentAtAtStart
      ) {
        dispatch(setInactive());
      }
    }
  },
);
