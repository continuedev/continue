import { createAsyncThunk, unwrapResult } from "@reduxjs/toolkit";
import { JSONContent } from "@tiptap/core";
import { InputModifiers } from "core";
import { v4 as uuidv4 } from "uuid";

import { noteAgentCut } from "../../util/chatDebugLog";
import { compactionHoldFor, draftTokens } from "../../util/compactionHold";
import { selectSelectedChatModel } from "../slices/configSlice";
import {
  enqueueMessage,
  pauseQueuedMessages,
  setCompactionHold,
  setInactive,
  setInlineErrorMessage,
  setMainEditorContentTrigger,
  startPreparing,
} from "../slices/sessionSlice";
import { ThunkApiType } from "../store";
import { addUserInputToHistory } from "./addUserInputToHistory";
import {
  compactAtToolRound,
  explainCompactionBlocked,
  toolRoundCompactionNeed,
} from "./compactAtToolRound";
import { applyPreparedCompactionForTurn } from "./prepareCompaction";
import { checkpointSession } from "./session";
import {
  ensureSessionEnvironment,
  needsSessionEnvironment,
} from "./sessionEnvironment";
import { streamNormalInput } from "./streamNormalInput";
import { streamThunkWrapper } from "./streamThunkWrapper";
import { STOPPED, untilStopped } from "./turnWaits";

export const streamResponseThunk = createAsyncThunk<
  void,
  {
    editorState: JSONContent;
    modifiers: InputModifiers;
    index?: number;
    /**
     * The person's own message from the chat input: it may wait before a
     * forced re-read (util/compactionHold.ts). Loops and resumed turns are
     * never held.
     */
    holdBeforeForcedReread?: boolean;
  },
  ThunkApiType
>(
  "chat/streamResponse",
  async (
    { editorState, modifiers, index, holdBeforeForcedReread },
    { dispatch, extra, getState },
  ) => {
    const atEnd =
      index === undefined || index >= getState().session.history.length;
    try {
      const busy = await extra.ideMessenger.request("llm/sessionBusy", {
        sessionId: getState().session.id,
      });
      if (busy.status === "success" && busy.content) {
        extra.ideMessenger.post("showToast", [
          "warning",
          "This chat is still finishing a request. Send again when that request has stopped.",
        ]);
        // The queue may already have taken these chips. Put the message
        // back and pause, so a refused send does not lose it.
        if (index === undefined) {
          dispatch(enqueueMessage({ editorState, modifiers }));
          dispatch(pauseQueuedMessages());
        }
        return;
      }
    } catch {
      // Core did not answer: the send still goes ahead
    }
    if (holdBeforeForcedReread && atEnd) {
      const hold = compactionHoldFor(
        getState(),
        draftTokens(editorState, selectSelectedChatModel(getState())?.model),
      );
      if (hold) {
        dispatch(
          setCompactionHold({
            id: uuidv4(),
            planId: hold.plan.id,
            rereadTokens: hold.rereadTokens,
            prepared: hold.prepared,
            ...(hold.pruned && { pruned: true }),
            contextLength: hold.contextLength,
            percent: hold.percent,
            ...(hold.contextLengthUnknown && { contextLengthUnknown: true }),
            editorState,
            modifiers,
            ...(index !== undefined && { index }),
          }),
        );
        return;
      }
    }
    // A summary prepared for this conversation is saved before the message
    // is added, so this turn is the switch-over (C105, C106, D3)
    if (atEnd) applyPreparedCompactionForTurn(dispatch, getState);
    // The person's message starts a new turn: the last one's turn-scoped
    // pages (no-store, credentialed, non-public) leave the web content store
    extra.ideMessenger.post("web/endTurn", {
      sessionId: getState().session.id,
    });

    await dispatch(
      streamThunkWrapper(async () => {
        const state = getState();
        const selectedChatModel = selectSelectedChatModel(state);
        const inputIndex = index ?? state.session.history.length; // Either given index or concat to end

        if (!selectedChatModel) {
          throw new Error("No chat model selected");
        }
        // Named on the activity line, with Stop, until the request is sent
        const turnSignal = getState().session.streamAborter.signal;
        dispatch(startPreparing());
        // Before the turn's other work, so its order is the same with or
        // without the environment (core gathers it once per session)
        if (needsSessionEnvironment(getState())) {
          const gathered = await untilStopped(
            turnSignal,
            ensureSessionEnvironment(getState, dispatch, extra.ideMessenger),
          );
          if (gathered === STOPPED) {
            // Not in the history yet, so Stop could not put it back
            dispatch(setMainEditorContentTrigger(editorState));
            return;
          }
        }
        const added = await addUserInputToHistory({
          editorState,
          modifiers,
          index: inputIndex,
          dispatch,
          getState,
          ideMessenger: extra.ideMessenger,
          signal: turnSignal,
        });
        if (added === STOPPED) return;
        const { legacyCommandWithInput, selectedContextItems, selectedCode } =
          added;
        // On disk before the answer starts: a window that dies mid-turn
        // reopens with the message and Resume (STOR6)
        void checkpointSession(getState, extra.ideMessenger);
        // A turn nobody is held for (a loop's, a resumed one) compacts
        // instead of dropping the oldest block, as a tool round does (C117)
        const need =
          atEnd && !holdBeforeForcedReread
            ? toolRoundCompactionNeed(getState())
            : undefined;
        if (need) {
          const compacted = await compactAtToolRound({
            need,
            dispatch,
            getState,
            extra,
            signal: getState().session.streamAborter.signal,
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
        unwrapResult(
          await dispatch(
            streamNormalInput({
              legacySlashCommandData: legacyCommandWithInput
                ? {
                    command: legacyCommandWithInput.command,
                    contextItems: selectedContextItems,
                    historyIndex: inputIndex,
                    input: legacyCommandWithInput.input,
                    selectedCode,
                  }
                : undefined,
            }),
          ),
        );
      }),
    );
  },
);
