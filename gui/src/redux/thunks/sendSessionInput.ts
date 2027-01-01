import type { JSONContent } from "@tiptap/react";
import type { InputModifiers } from "core";
import {
  mergeQueuedMessages,
  queuedMessagesToSend,
} from "../../components/mainInput/util/queuedMessages";
import { scopeFor, withSession, type SessionScope } from "../sessions/scope";
import type { AppThunk } from "../sessions/thunkType";
import type { RootState } from "../store";
import {
  selectCurrentToolCalls,
  selectDoneApplyStates,
  selectPendingToolCalls,
} from "../selectors/selectToolCalls";
import { selectSelectedChatModel } from "../slices/configSlice";
import {
  cancelToolCall,
  clearQueuedMessages,
  clearQueuedMessagesSendRequest,
  enqueueMessage,
  newSession,
  pauseQueuedMessages,
  removeQueuedMessage,
  setCompactionHold,
  setEditUndo,
  setLoadingSessionId,
  setMainEditorContentTrigger,
  takeQueuedMessages,
  type QueuedMessage,
} from "../slices/sessionSlice";
import { isSideQuestion, parseSideQuestion } from "../../util/sideQuestion";
import { askSideQuestion } from "./askSideQuestion";
import { keepReplacedTurns } from "./editCopy";
import { streamEditThunk } from "./edit";
import { streamResponseThunk } from "./streamResponse";
import { selectTurnBusy } from "./turnWaits";

/**
 * What a send did, so the caller can do what only a screen can: clear the
 * editor, say that no model is selected, count the entry.
 *
 *   - `sent`: a turn was started in the session
 *   - `edit-sent`: a turn was started in Edit mode
 *   - `queued`: the agent was working, so the message waits for its turn end
 *   - `no-model`: nothing was sent; no model is selected for this send
 *   - `ignored`: nothing to do (the session is gone, or Edit has no code)
 */
export type SendOutcome =
  "sent" | "edit-sent" | "queued" | "no-model" | "ignored";

export interface SessionInput {
  editorState: JSONContent;
  modifiers: InputModifiers;
  /** An earlier message being edited and sent again */
  index?: number;
}

/** The model a send in this (scoped) state goes to, or null when none */
function modelForSend(state: RootState) {
  return state.session.isInEdit
    ? (state.config.config.selectedModelByRole.edit ??
        selectSelectedChatModel(state))
    : selectSelectedChatModel(state);
}

/**
 * Runs a thunk under the scope of the session that is on screen when it is
 * dispatched. A person's click starts a turn (approve a call, retry, resume);
 * the turn goes on in that session if the person switches away while it runs,
 * rather than writing into whichever session is shown by then.
 */
export function pinToShown<R>(thunk: AppThunk<R>): AppThunk<R> {
  return (dispatch, getState, extra) =>
    withSession(getState().session.id, thunk)(dispatch, getState, extra);
}

/**
 * Sends the person's message into session `sessionId`: the whole of what
 * `Chat.tsx` did on Enter, free of the screen so that a driver can send into
 * a session that is not shown. Dispatch it on the store (not under another
 * scope): it scopes itself, and every action it dispatches, and every thunk
 * it starts, is addressed to `sessionId`.
 *
 * One session, one screen: the same steps in the same order as before.
 */
export function sendSessionInput(
  sessionId: string,
  { editorState, modifiers, index }: SessionInput,
): AppThunk<SendOutcome> {
  return (rootDispatch, rootGetState, extra) => {
    const store = { getState: rootGetState, dispatch: rootDispatch };
    let scope = scopeFor(store, sessionId, extra);
    if (!scope.isLive()) return "ignored";
    const shown = rootGetState().session.id === sessionId;

    const stateSnapshot = scope.getState();
    const latestPendingToolCalls = selectPendingToolCalls(stateSnapshot);
    const latestPendingApplyStates = selectDoneApplyStates(stateSnapshot);
    const isCurrentlyInEdit = stateSnapshot.session.isInEdit;
    const codeToEditSnapshot = stateSnapshot.editModeState.codeToEdit;

    // `/btw` is a side question: answer it now and do not write history.
    if (
      index === undefined &&
      !isCurrentlyInEdit &&
      isSideQuestion(editorState)
    ) {
      const parsed = parseSideQuestion(editorState);
      void scope.dispatch(
        askSideQuestion({
          question: parsed.kind === "question" ? parsed.question : "",
        }),
      );
      return "ignored";
    }

    // Typed while the agent works: queue it for when the turn ends, and
    // leave the running turn alone. A tool waiting for approval or already
    // running is work too, though nothing streams then: sending would
    // cancel the pending calls or start a second request beside the turn.
    const isToolBusy = selectCurrentToolCalls(stateSnapshot).some(
      (tc) =>
        tc.status === "calling" ||
        tc.status === "generated" ||
        tc.status === "generating",
    );
    if (selectTurnBusy(stateSnapshot) || isToolBusy) {
      if (index === undefined && !isCurrentlyInEdit) {
        scope.dispatch(enqueueMessage({ editorState, modifiers }));
        return "queued";
      }
      return "ignored";
    }

    // Sent while a saved session is still loading: the person has moved
    // on, so the load is dropped and cannot replace what they sent. With
    // an empty chat the current id may be the session being loaded, so
    // the message goes to a fresh session rather than over it. (Typing
    // already dropped it, useDropSessionLoadOnTyping; this is the backstop.)
    // The loading mark belongs to the window, so only the session on screen
    // can be the one being loaded.
    if (shown && stateSnapshot.session.loadingSessionId && !isCurrentlyInEdit) {
      if (stateSnapshot.session.history.length === 0) {
        scope.dispatch(newSession());
        // The message goes to the session that took the screen
        scope = scopeFor(store, rootGetState().session.id, extra);
      } else {
        scope.dispatch(setLoadingSessionId(undefined));
      }
    }

    // Cancel all pending tool calls
    latestPendingToolCalls.forEach((toolCallState) => {
      scope.dispatch(
        cancelToolCall({
          toolCallId: toolCallState.toolCallId,
        }),
      );
    });

    // Reject all pending apply states
    latestPendingApplyStates.forEach((applyState) => {
      if (applyState.status !== "closed") {
        extra.ideMessenger.post("rejectDiff", applyState);
      }
    });
    const model = modelForSend(stateSnapshot);

    // The caller leaves the editor as it is, so the message is not lost
    if (!model) return "no-model";

    if (isCurrentlyInEdit && codeToEditSnapshot.length === 0) return "ignored";

    if (isCurrentlyInEdit) {
      void scope.dispatch(
        streamEditThunk({
          editorState,
          codeToEdit: codeToEditSnapshot,
        }),
      );
      return "edit-sent";
    }

    // An earlier message edited: what it replaces is kept (NI7). Any
    // other message ends the last edit's undo line.
    const before = stateSnapshot.session.history;
    if (index !== undefined && index < before.length) {
      void scope.dispatch(keepReplacedTurns({ index, before }));
    } else if (stateSnapshot.session.editUndo) {
      scope.dispatch(setEditUndo(undefined));
    }
    void scope.dispatch(
      streamResponseThunk({
        editorState,
        modifiers,
        index,
        // A new message from the input may wait before a forced re-read
        holdBeforeForcedReread: index === undefined,
      }),
    );
    return "sent";
  };
}

const delay = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });

function sameQueuedContent(
  message: { editorState: JSONContent; modifiers: InputModifiers },
  other: { editorState: JSONContent; modifiers: InputModifiers },
) {
  return (
    JSON.stringify(message.editorState) === JSON.stringify(other.editorState) &&
    JSON.stringify(message.modifiers) === JSON.stringify(other.modifiers)
  );
}

/**
 * Puts taken chips back in their original places. A refused send re-queues
 * the merged text as one new chip; that chip is dropped so the originals
 * stay separate and in order. Chips the person added after the take stay.
 */
function restoreTakenQueuedMessages(
  scope: SessionScope,
  original: QueuedMessage[],
  takenIds: Set<string>,
  merged: { editorState: JSONContent; modifiers: InputModifiers },
  pause = true,
) {
  if (!scope.isLive()) return;
  const current = scope.getState().session.queuedMessages;
  const originalIds = new Set(original.map((m) => m.id));
  const stillThere = new Map(
    current.filter((m) => originalIds.has(m.id)).map((m) => [m.id, m]),
  );
  const newcomers = current.filter(
    (m) => !originalIds.has(m.id) && !sameQueuedContent(m, merged),
  );
  const rebuilt: QueuedMessage[] = [];
  for (const message of original) {
    if (takenIds.has(message.id)) rebuilt.push(message);
    else if (stillThere.has(message.id))
      rebuilt.push(stillThere.get(message.id)!);
  }
  rebuilt.push(...newcomers);
  scope.dispatch(clearQueuedMessages());
  for (const message of rebuilt) {
    scope.dispatch(
      enqueueMessage({
        editorState: message.editorState,
        modifiers: message.modifiers,
        steer: message.steer,
        loopAnswerId: message.loopAnswerId,
      }),
    );
  }
  if (pause) scope.dispatch(pauseQueuedMessages());
}

/**
 * `sendSessionInput` reports `sent` as soon as the stream thunk is started.
 * The thunk can still refuse, hold for compaction, or put the text on the
 * editor before the message is in history. Watch for those and put the
 * original chips back.
 */
async function restoreQueuedSendIfBounced(
  scope: SessionScope,
  original: QueuedMessage[],
  takenIds: Set<string>,
  merged: { editorState: JSONContent; modifiers: InputModifiers },
  historyBefore: number,
) {
  const originalIds = new Set(original.map((m) => m.id));
  for (let i = 0; i < 400; i++) {
    if (!scope.isLive()) return;
    const session = scope.getState().session;
    if (session.history.length > historyBefore) return;
    if (session.compactionHold) {
      restoreTakenQueuedMessages(scope, original, takenIds, merged);
      scope.dispatch(setCompactionHold(undefined));
      return;
    }
    if (session.mainEditorContentTrigger) {
      restoreTakenQueuedMessages(scope, original, takenIds, merged);
      scope.dispatch(setMainEditorContentTrigger(undefined));
      return;
    }
    const requeued = session.queuedMessages.some((m) => !originalIds.has(m.id));
    if (requeued && !session.isStreaming) {
      restoreTakenQueuedMessages(scope, original, takenIds, merged);
      return;
    }
    await delay(25);
  }
}

/**
 * Sends what is queued in session `sessionId`: without `ids` one message goes
 * and the rest wait for the end of its turn; `ids` is "Send now". Loop answers are steered into the item's run, or
 * kept for its next one by the loop, never sent as a turn of their own.
 * Returns what the send did, or undefined when there was nothing to send.
 */
export function sendQueuedSessionMessages(
  sessionId: string,
  ids?: string[],
): AppThunk<SendOutcome | undefined> {
  return (rootDispatch, rootGetState, extra) => {
    const scope = scopeFor(
      { getState: rootGetState, dispatch: rootDispatch },
      sessionId,
      extra,
    );
    if (!scope.isLive()) return undefined;
    // Turn-end auto-send: Stop pauses the queue until the person sends
    if (ids === undefined && scope.getState().session.isQueuePaused) {
      return undefined;
    }
    const all = scope.getState().session.queuedMessages;
    const chosen = queuedMessagesToSend(all, ids);
    const merged = mergeQueuedMessages(chosen);
    if (!merged) return undefined;
    // No model: keep the chips. The screen says that no model is selected.
    if (!modelForSend(scope.getState())) {
      return "no-model";
    }

    const historyBefore = scope.getState().session.history.length;
    const takenIds = new Set(chosen.map((m) => m.id));
    if (chosen.length === all.length) {
      scope.dispatch(takeQueuedMessages());
    } else {
      chosen.forEach((m) => scope.dispatch(removeQueuedMessage(m.id)));
      // This request is answered; the end of the turn it starts asks again
      scope.dispatch(clearQueuedMessagesSendRequest());
    }
    const outcome = sendSessionInput(sessionId, merged)(
      rootDispatch,
      rootGetState,
      extra,
    );
    if (outcome !== "sent" && outcome !== "edit-sent") {
      // Still working: put the chips back and leave the queue running so
      // the turn end can send them. Any other refusal waits for the person.
      restoreTakenQueuedMessages(
        scope,
        all,
        takenIds,
        merged,
        outcome !== "queued",
      );
      return outcome;
    }
    void restoreQueuedSendIfBounced(
      scope,
      all,
      takenIds,
      merged,
      historyBefore,
    );
    return outcome;
  };
}
