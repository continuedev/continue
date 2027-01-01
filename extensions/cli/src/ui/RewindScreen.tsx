import type { ChatHistoryItem } from "core/index.js";
import React, { useCallback, useMemo } from "react";

import {
  applyRedo,
  applyRewind,
  buildRewindEntries,
  previewFiles,
  type RewindEntry,
  type RewindOutcome,
} from "../checkpoints/rewind.js";
import { checkpointStoreFor } from "../checkpoints/sessionCheckpoints.js";
import type { CheckpointStore } from "../checkpoints/store.js";
import { services } from "../services/index.js";
import {
  forkIntoNewSession,
  getCurrentSession,
  saveSession,
} from "../session.js";
import { logger } from "../util/logger.js";

import { RewindSelector } from "./RewindSelector.js";

interface RewindScreenProps {
  chatHistory: ChatHistoryItem[];
  /** Replace the conversation (rewind or redo of the conversation) */
  onHistory: (history: ChatHistoryItem[]) => void;
  /** Close the picker and say what happened */
  onDone: (summary: string) => void;
  onExit: () => void;
  busy?: boolean;
  /** Tests pass a store in a temp folder */
  store?: CheckpointStore;
}

/** The `/rewind` picker bound to the current session's checkpoints. */
export function RewindScreen({
  chatHistory,
  onHistory,
  onDone,
  onExit,
  busy,
  store: givenStore,
}: RewindScreenProps) {
  const store = useMemo(
    () => givenStore ?? checkpointStoreFor(getCurrentSession().sessionId),
    [givenStore],
  );
  const entries = useMemo(
    () => buildRewindEntries(chatHistory, store.turns()),
    [chatHistory, store],
  );
  const redoPreview = useCallback(
    () => (store.redoRecord() ? store.planRedo() : undefined),
    [store],
  );

  const finish = (outcome: RewindOutcome | undefined) => {
    if (!outcome) {
      onDone("Nothing to redo.");
      return;
    }
    if (outcome.history) onHistory(outcome.history);
    logger.info("Rewind", { lines: outcome.lines });
    onDone(outcome.lines.join(" "));
  };

  /** The conversation before the entry's prompt has something to fork. */
  const canFork = (entry: RewindEntry) =>
    entry.historyIndex !== undefined &&
    chatHistory
      .slice(0, entry.historyIndex)
      .some((item) => item.message.role !== "system");

  /**
   * "Fork from before this prompt": a new session with the conversation before
   * the prompt (the cut "Rewind the conversation" makes, unlike the editor's
   * "Fork from here", which keeps the turn), and the CLI carries on in it.
   * The original keeps every message and no file is restored. The fork is
   * made current and adopted before `onHistory`, which saves the shorter
   * history to whichever session is current.
   */
  const fork = (entry: RewindEntry) => {
    if (entry.historyIndex === undefined || !canFork(entry)) return;
    const parent = getCurrentSession();
    try {
      // The original as it is now, so /resume finds every message of it
      saveSession();
      const forked = forkIntoNewSession(
        { ...parent, history: chatHistory },
        entry.historyIndex - 1,
      );
      services.chatHistory.adoptSession(forked.sessionId);
      onHistory(forked.history);
      logger.info("Rewind fork", {
        from: parent.sessionId,
        to: forked.sessionId,
      });
      onDone(
        `Forked from before "${entry.label}" into a new session (${forked.sessionId}); you are in the fork now. The original (${parent.sessionId}) is unchanged: /resume opens it.`,
      );
    } catch (error) {
      const reason = (error as Error).message;
      const now = getCurrentSession().sessionId;
      onDone(
        now === parent.sessionId
          ? `Fork failed: ${reason}. You are still in the original session and nothing was changed. "Rewind the conversation" in /rewind cuts this session instead, and /fork copies all of it.`
          : `Fork failed part-way: ${reason}. You are in a new session (${now}) that still shows the whole conversation. The original (${parent.sessionId}) is unchanged: /resume opens it, and "Rewind the conversation" in /rewind cuts this one.`,
      );
    }
  };

  return (
    <RewindSelector
      entries={entries}
      preview={(entry) => previewFiles(store, entry)}
      redoPreview={redoPreview}
      busy={busy}
      onRewind={(entry, mode, confirmChanged) => {
        try {
          finish(
            applyRewind(store, chatHistory, entry, mode, { confirmChanged }),
          );
        } catch (error) {
          onDone(`Rewind failed: ${(error as Error).message}`);
        }
      }}
      onRedo={(confirmChanged) => {
        try {
          finish(applyRedo(store, chatHistory, { confirmChanged }));
        } catch (error) {
          onDone(`Redo failed: ${(error as Error).message}`);
        }
      }}
      onFork={fork}
      canFork={canFork}
      onExit={onExit}
    />
  );
}
