/**
 * Messages from the extension host, and the saves of a session's queue, for
 * a window that holds more than one live session (plans/design/session-runtime.md,
 * sections 1.5 and 1.6).
 *
 * The host does not know which session is shown. A message that belongs to
 * one session and says which (a tool call id, an apply stream id) goes to the
 * runtime that owns it, shown or parked. A message that belongs to the window,
 * or to the session on screen, is left to its own listener.
 */
import type { ApplyState } from "core";
import { EDIT_MODE_STREAM_ID } from "core/edit/constants";
import { useContext, useEffect, useMemo, useRef } from "react";
import { IdeMessengerContext } from "../context/IdeMessenger";
import { useSelector, useStore } from "react-redux";
import { useAppDispatch } from "../redux/hooks";
import {
  scopeFor,
  selectLiveRuntimeIds,
  selectRuntime,
  type ScopableStore,
} from "../redux/sessions/scope";
import type { RootState } from "../redux/store";
import { handleApplyStateUpdate } from "../redux/thunks/handleApplyStateUpdate";
import { saveCurrentSession } from "../redux/thunks/session";
import { updateToolCallOutput } from "../redux/slices/sessionSlice";
import { findToolCallById } from "../redux/util";
import { useWebviewListener } from "./useWebviewListener";

/** Coalesces quick queue edits into one save */
export const QUEUE_SAVE_DELAY_MS = 250;

/**
 * The live session that owns a tool call, the shown one first, or undefined
 * when none has it.
 */
export function selectToolCallOwner(
  state: RootState,
  toolCallId: string,
): string | undefined {
  for (const id of selectLiveRuntimeIds(state)) {
    const runtime = selectRuntime(state, id);
    if (runtime && findToolCallById(runtime.history, toolCallId)) return id;
  }
  return undefined;
}

/**
 * The live session an apply update belongs to: the owner of its tool call,
 * else the one that holds a code block apply with its stream id. Undefined
 * for the edit mode stream (the window's) and for a stream nobody holds.
 */
export function selectApplyOwner(
  state: RootState,
  applyState: ApplyState,
): string | undefined {
  if (applyState.streamId === EDIT_MODE_STREAM_ID) return undefined;
  if (applyState.toolCallId) {
    const owner = selectToolCallOwner(state, applyState.toolCallId);
    if (owner) return owner;
  }
  for (const id of selectLiveRuntimeIds(state)) {
    const held = selectRuntime(state, id)?.codeBlockApplyStates.states;
    if (held?.some((s) => s.streamId === applyState.streamId)) return id;
  }
  return undefined;
}

/** `updateApplyState`: handled in the session that owns the call */
export function useApplyStateRouting() {
  const dispatch = useAppDispatch();
  const store = useStore<RootState>() as unknown as ScopableStore;
  const ideMessenger = useContext(IdeMessengerContext);
  useWebviewListener(
    "updateApplyState",
    async (applyState) => {
      const owner = selectApplyOwner(store.getState(), applyState);
      if (!owner) {
        void dispatch(handleApplyStateUpdate(applyState));
        return;
      }
      // Under the owner's scope, so what the handler goes on to do after an
      // await (accept, add output, continue the turn) lands in that session
      // even when the person has switched away meanwhile
      const scope = scopeFor(store, owner, { ideMessenger });
      void scope.dispatch(handleApplyStateUpdate(applyState) as never);
    },
    [store, dispatch, ideMessenger],
  );
}

/**
 * `toolCallPartialOutput`: a running tool's output so far, written into the
 * call in the session that owns it. Mounted where it is always mounted, so
 * the output of a parked session's call arrives while no chat is on screen.
 * A call no live session holds goes to the session on screen, as before,
 * where the reducer finds nothing to update.
 */
export function useToolCallPartialOutputRouting() {
  const dispatch = useAppDispatch();
  const store = useStore<RootState>() as unknown as ScopableStore;
  const ideMessenger = useContext(IdeMessengerContext);
  useWebviewListener(
    "toolCallPartialOutput",
    async (data) => {
      const output = updateToolCallOutput({
        toolCallId: data.toolCallId,
        contextItems: data.contextItems,
      });
      const owner = selectToolCallOwner(store.getState(), data.toolCallId);
      if (!owner) {
        dispatch(output);
        return;
      }
      scopeFor(store, owner, { ideMessenger }).dispatch(output);
    },
    [store, dispatch, ideMessenger],
  );
}

/**
 * Saves one live session's queued messages with it as soon as they change,
 * not at the end of the turn, so a reload or crash mid-turn does not lose
 * them. Mounted once per live runtime, whether shown or parked.
 */
export function useRuntimeQueueSave(sessionId: string) {
  const store = useStore<RootState>() as unknown as ScopableStore;
  const ideMessenger = useContext(IdeMessengerContext);
  const queued = useSelector(
    (state: RootState) => selectRuntime(state, sessionId)?.queuedMessages,
  );
  const last = useRef(queued);
  useEffect(() => {
    if (last.current === queued) return;
    last.current = queued;
    const timer = setTimeout(() => {
      // Read at save time: a dependency would let streaming cancel the save
      const runtime = selectRuntime(store.getState(), sessionId);
      if (!runtime || runtime.history.length === 0) return;
      const scope = scopeFor(store, sessionId, { ideMessenger });
      void scope.dispatch(
        saveCurrentSession({
          openNewSession: false,
          generateTitle: false,
        }) as never,
      );
    }, QUEUE_SAVE_DELAY_MS);
    return () => clearTimeout(timer);
  }, [queued, store, sessionId, ideMessenger]);
}

/** The ids of the sessions alive in this window, in a stable array */
export function useLiveSessionIds(): string[] {
  const key = useSelector((state: RootState) =>
    selectLiveRuntimeIds(state).filter(Boolean).join("\n"),
  );
  return useMemo(() => (key ? key.split("\n") : []), [key]);
}

/**
 * Tells core a session's fetched pages can go, when the session is closed:
 * it left the live set. A parked session is still open and keeps them.
 */
export function useWebStoreClose() {
  const ideMessenger = useContext(IdeMessengerContext);
  const live = useSelector((state: RootState) =>
    selectLiveRuntimeIds(state).filter(Boolean).join("\n"),
  );
  const previous = useRef(live);
  useEffect(() => {
    const now = new Set(live ? live.split("\n") : []);
    for (const id of previous.current ? previous.current.split("\n") : []) {
      if (!now.has(id)) {
        ideMessenger.post("web/closeSession", { sessionId: id });
      }
    }
    previous.current = live;
  }, [live, ideMessenger]);
}
