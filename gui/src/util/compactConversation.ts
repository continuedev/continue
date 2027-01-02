import { useContext } from "react";
import { useStore } from "react-redux";
import { v4 as uuidv4 } from "uuid";
import {
  IdeMessengerContext,
  type IIdeMessenger,
} from "../context/IdeMessenger";
import { useAppDispatch, useAppSelector } from "../redux/hooks";
import { selectSelectedChatModel } from "../redux/slices/configSlice";
import {
  applyPreparedSummary,
  deleteCompaction,
  setCompactionLoading,
} from "../redux/slices/sessionSlice";
import type { RootState } from "../redux/store";
import { selectRuntime, withSession } from "../redux/sessions/scope";
import {
  currentCompactionPlan,
  isLocalModel,
  summaryPrefix,
  usablePreparedCompaction,
} from "../redux/thunks/prepareCompaction";
import {
  getSession,
  saveCurrentSession,
  saveSessionNow,
} from "../redux/thunks/session";
import { summaryIndexOf } from "../redux/util/constructMessages";
import { compactionPrefix, type CompactionPrefix } from "./compactionPrefix";

/** Compact now requests in flight, and those the person asked to stop. */
const compactNowIds = new Set<string>();
const cancelledCompactIds = new Set<string>();

/** Stop the in-flight Compact now (or tool-round) summary request. */
export function abortCompactionRequest(
  ideMessenger: IIdeMessenger,
  requestId: string,
): void {
  if (compactNowIds.has(requestId)) {
    cancelledCompactIds.add(requestId);
  }
  ideMessenger.post("abort", undefined, requestId);
}

/**
 * The prefix Compact now sends with the summary request. A local server
 * caches any prefix, so it is the conversation's own request, as prepare
 * sends it. A cloud provider keeps the cache-warm rules of compactionPrefix.
 */
export function compactNowPrefix(
  state: RootState,
  index: number,
): CompactionPrefix | undefined {
  const model = selectSelectedChatModel(state);
  if (model && isLocalModel(model)) {
    // A prefix of the whole conversation only matches a compact of the last
    // item. A compact of an earlier message keeps the plain summary request.
    if (index !== state.session.history.length - 1) return undefined;
    return summaryPrefix(state, model);
  }
  return compactionPrefix(state, index, Date.now());
}

export const useCompactConversation = () => {
  const dispatch = useAppDispatch();
  const ideMessenger = useContext(IdeMessengerContext);
  const currentSessionId = useAppSelector((state) => state.session.id);
  const store = useStore<RootState>();

  return async (requestedIndex: number): Promise<boolean> => {
    if (!currentSessionId) {
      return false;
    }

    // Planned compaction: a summary prepared in the background for the
    // current plan is saved as it is, at the plan's boundary, with no request.
    // The newest turns after it stay word for word. It is saved here, as the
    // turn that applies it does (applyPreparedSummary), so the session is
    // exactly the one the pre-warm (C106) built its request from.
    const prepared = usablePreparedCompaction(store.getState(), requestedIndex);
    if (prepared) {
      dispatch(
        withSession(currentSessionId, (d) => {
          d(applyPreparedSummary(prepared));
        }),
      );
      await dispatch(
        withSession(currentSessionId, (d) =>
          d(
            saveCurrentSession({ openNewSession: false, generateTitle: false }),
          ),
        ),
      );
      return (
        summaryIndexOf(
          selectRuntime(store.getState(), currentSessionId)?.history ?? [],
        ) >= 0
      );
    }
    // Compact now on the last item, with a plan and no prepared summary,
    // still keeps the planned tail: summarise up to the plan's boundary
    const last = store.getState().session.history.length - 1;
    const planForIndex = currentCompactionPlan(store.getState());
    const index =
      requestedIndex === last && planForIndex
        ? planForIndex.spanEnd - 1
        : requestedIndex;
    const running = store.getState().session.preparedCompaction;
    if (running?.status === "running" && running.requestId) {
      ideMessenger.post("abort", undefined, running.requestId);
    }

    const requestId = uuidv4();
    compactNowIds.add(requestId);
    try {
      // Set loading state
      // The size is known only when the current plan ends at this item
      const plan = store.getState().session.compactionPlan;
      dispatch(
        setCompactionLoading({
          index,
          loading: true,
          startedAt: Date.now(),
          requestId,
          ...(plan &&
            plan.spanEnd - 1 === index && { spanTokens: plan.tokens.span }),
        }),
      );

      // Core reads the span from the saved session
      await saveSessionNow(() => store.getState(), ideMessenger);
      if (cancelledCompactIds.has(requestId)) {
        return false;
      }

      const prefix = compactNowPrefix(store.getState(), index);

      const result = await ideMessenger.request("conversation/compact", {
        index,
        sessionId: currentSessionId,
        requestId,
        ...(prefix && { prefix }),
      });
      if (cancelledCompactIds.has(requestId)) {
        // Core may already have written the summary before the abort landed
        await ideMessenger.request("history/deleteCompaction", {
          sessionId: currentSessionId,
          index,
        });
        return false;
      }
      // request() does not throw: a failure comes back as status "error".
      // Unchecked, a failed compaction reloaded the unchanged session and
      // looked like the button did nothing.
      if (result.status === "error") {
        ideMessenger.post("showToast", [
          "error",
          `Compacting failed, so the conversation was not changed: ${result.error}`,
        ]);
        return false;
      }

      // Apply the summary core saved, so the next send shrinks even if a
      // session reload would be dropped.
      const saved = await getSession(ideMessenger, currentSessionId);
      if (cancelledCompactIds.has(requestId)) {
        await ideMessenger.request("history/deleteCompaction", {
          sessionId: currentSessionId,
          index,
        });
        return false;
      }
      const summary = saved.history[index]?.conversationSummary;
      if (!summary) {
        ideMessenger.post("showToast", [
          "error",
          "Compacting failed, so the conversation was not changed: the summary was not saved.",
        ]);
        return false;
      }
      dispatch(
        withSession(currentSessionId, (d) => {
          d(applyPreparedSummary({ index, summary }));
        }),
      );
      await dispatch(
        withSession(currentSessionId, (d) =>
          d(
            saveCurrentSession({ openNewSession: false, generateTitle: false }),
          ),
        ),
      );
      return !!selectRuntime(store.getState(), currentSessionId)?.history[index]
        ?.conversationSummary;
    } catch (error) {
      if (cancelledCompactIds.has(requestId)) {
        await ideMessenger.request("history/deleteCompaction", {
          sessionId: currentSessionId,
          index,
        });
        return false;
      }
      console.error("Error compacting conversation:", error);
      ideMessenger.post("showToast", [
        "error",
        `Compacting failed, so the conversation was not changed: ${error instanceof Error ? error.message : String(error)}`,
      ]);
      return false;
    } finally {
      cancelledCompactIds.delete(requestId);
      compactNowIds.delete(requestId);
      // Clear loading state, in the session it was set in
      dispatch(
        withSession(currentSessionId, (d) => {
          d(setCompactionLoading({ index, loading: false }));
        }),
      );
    }
  };
};

export const useDeleteCompaction = () => {
  const dispatch = useAppDispatch();
  const ideMessenger = useContext(IdeMessengerContext);
  const currentSessionId = useAppSelector((state) => state.session.id);

  return (index: number) => {
    // Disk first: a later save would otherwise put the summary back
    void ideMessenger.request("history/deleteCompaction", {
      sessionId: currentSessionId,
      index,
    });
    dispatch(deleteCompaction(index));
    dispatch(
      saveCurrentSession({
        openNewSession: false,
        generateTitle: false,
      }),
    );
  };
};
