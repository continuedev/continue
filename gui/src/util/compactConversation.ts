import { useContext } from "react";
import { useStore } from "react-redux";
import { IdeMessengerContext } from "../context/IdeMessenger";
import { useAppDispatch, useAppSelector } from "../redux/hooks";
import {
  applyPreparedSummary,
  deleteCompaction,
  setCompactionLoading,
} from "../redux/slices/sessionSlice";
import type { RootState } from "../redux/store";
import { usablePreparedCompaction } from "../redux/thunks/prepareCompaction";
import { withSession } from "../redux/sessions/scope";
import { reloadSession, saveCurrentSession } from "../redux/thunks/session";
import { compactionPrefix } from "./compactionPrefix";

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
      dispatch(applyPreparedSummary(prepared));
      await dispatch(
        saveCurrentSession({ openNewSession: false, generateTitle: false }),
      );
      return true;
    }
    const index = requestedIndex;

    try {
      // Set loading state
      // The size is known only when the current plan ends at this item
      const plan = store.getState().session.compactionPlan;
      dispatch(
        setCompactionLoading({
          index,
          loading: true,
          startedAt: Date.now(),
          ...(plan &&
            plan.spanEnd - 1 === index && { spanTokens: plan.tokens.span }),
        }),
      );

      // While the prompt cache is warm, the summary request is the conversation
      // plus the summary prompt, so it reads the cache. Otherwise it is sent
      // as it always was.
      const prefix = compactionPrefix(store.getState(), index, Date.now());

      const result = await ideMessenger.request("conversation/compact", {
        index,
        sessionId: currentSessionId,
        ...(prefix && { prefix }),
      });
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

      // Reload the current session to refresh the conversation state. Awaited,
      // so a message sent next (the forced-path hold) goes on the summary
      await dispatch(reloadSession({ sessionId: currentSessionId }));
      return true;
    } catch (error) {
      console.error("Error compacting conversation:", error);
      ideMessenger.post("showToast", [
        "error",
        `Compacting failed, so the conversation was not changed: ${error instanceof Error ? error.message : String(error)}`,
      ]);
      return false;
    } finally {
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

  return (index: number) => {
    // Update local state and save to persistence
    dispatch(deleteCompaction(index));
    dispatch(
      saveCurrentSession({
        openNewSession: false,
        generateTitle: false,
      }),
    );
  };
};
