/**
 * Glue between the checkpoint store and the running session: which store,
 * which turn, and the two calls the file tools make around a write. Neither
 * call ever throws or blocks the tool: when a checkpoint cannot be taken the
 * write goes ahead and the person is told, once per file, which file, why and
 * what to do (skipNotice.ts).
 */
import fs from "fs";
import path from "path";

import type { ChatHistoryItem } from "core/index.js";
import { getSessionFilePath } from "core/util/paths.js";

import { env } from "../env.js";
import { services } from "../services/index.js";
import { getCurrentSession } from "../session.js";
import { logger } from "../util/logger.js";
import { userNotice } from "../util/userNotice.js";

import { isLink } from "./links.js";
import { messageText, promptHash, promptLabel, type TurnRef } from "./model.js";
import { pruneOrphanedCheckpoints } from "./prune.js";
import {
  checkpointFailedNotice,
  checkpointSkipNotice,
  checkpointWriteNotRecordedNotice,
} from "./skipNotice.js";
import { CheckpointStore } from "./store.js";

/** `CONTINUOUS_CHECKPOINTS=off` turns snapshots off for the process. */
export function checkpointsEnabled(): boolean {
  const v = process.env.CONTINUOUS_CHECKPOINTS?.trim().toLowerCase();
  return !(v === "off" || v === "0" || v === "false");
}

export function checkpointsRoot(): string {
  return path.join(env.continueHome, "checkpoints");
}

let cached: CheckpointStore | undefined;
let prunedOnce = false;

export function checkpointStoreFor(sessionId: string): CheckpointStore {
  if (cached?.sessionId !== sessionId) {
    cached = new CheckpointStore(checkpointsRoot(), sessionId);
  }
  if (!prunedOnce) {
    prunedOnce = true;
    // Sessions removed by delete or `continuous clean` take their
    // checkpoints with them, once per process. Test runs keep sessions
    // elsewhere, so they never prune.
    if (!process.env.CONTINUE_CLI_TEST) {
      try {
        pruneOrphanedCheckpoints(checkpointsRoot(), (id) =>
          fs.existsSync(getSessionFilePath(id)),
        );
      } catch (error) {
        logger.debug("Checkpoint pruning failed", { error });
      }
    }
  }
  return cached;
}

/** The turn a write belongs to: the last user message in the history. */
export function turnRefFromHistory(history: ChatHistoryItem[]): TurnRef {
  for (let i = history.length - 1; i >= 0; i--) {
    const message = history[i].message;
    // A compaction's summary is a user message but not a prompt
    if (message.role === "user" && !history[i].conversationSummary) {
      const text = messageText(message.content);
      return {
        label: promptLabel(text) || "(empty prompt)",
        promptHash: promptHash(text),
        userIndex: i,
      };
    }
  }
  return { label: "(no prompt)", promptHash: promptHash(""), userIndex: -1 };
}

function currentHistory(): ChatHistoryItem[] {
  try {
    if (services.chatHistory?.isReady?.()) {
      return services.chatHistory.getHistory();
    }
  } catch {
    // fall back to the session
  }
  return getCurrentSession().history;
}

/**
 * The one spelling of a file's path that its checkpoint entry is keyed by.
 * `realpathSync.native` gives the real name: links followed, an 8.3 short name
 * (MYLONG~1) as its long name, the letter case the volume holds. Without it
 * the key kept the spelling it was given, and one file reached two ways got
 * two entries, the second snapshot taken after the first write. A file that
 * does not exist yet is keyed by its nearest existing folder, so a new file
 * under a short name and the same under the long one agree.
 */
export function canonicalKey(file: string): string {
  const absolute = path.resolve(file);
  const missing: string[] = [];
  let at = absolute;
  for (;;) {
    try {
      return path.join(fs.realpathSync.native(at), ...missing.reverse());
    } catch {
      const parent = path.dirname(at);
      if (parent === at) return absolute;
      missing.push(path.basename(at));
      at = parent;
    }
  }
}

/**
 * Whether the path goes through a link (on Windows, a junction too). Keys were
 * stored with links resolved, so a stored key that does now was replaced after
 * its snapshot: it names another file.
 */
function throughLink(file: string): boolean {
  let at = path.resolve(file);
  for (;;) {
    if (isLink(at)) return true;
    const parent = path.dirname(at);
    if (parent === at) return false;
    at = parent;
  }
}

/**
 * A store written before keys were canonical holds the spelling the agent
 * used. Keep that entry for the same file (found by its canonical form) so the
 * file still has one entry and a rewind reads its first snapshot; a file the
 * store has not seen is keyed canonically.
 */
export function pickStoredKey(
  canonical: string,
  stored: readonly string[],
  canonicalOf: (key: string) => string = canonicalKey,
): string {
  if (stored.includes(canonical)) return canonical;
  for (const key of stored) {
    try {
      // Another file's contents must not be kept under a replaced name
      if (throughLink(key)) continue;
      if (canonicalOf(key) === canonical) return key;
    } catch {
      // A key that cannot be canonicalised is not this file.
    }
  }
  return canonical;
}

function keyFor(store: CheckpointStore, file: string): string {
  return pickStoredKey(canonicalKey(file), store.storedKeys());
}

/** Before the agent writes `file`. Never throws. */
export function checkpointBeforeWrite(file: string): void {
  if (!checkpointsEnabled()) return;
  try {
    const store = checkpointStoreFor(getCurrentSession().sessionId);
    const key = keyFor(store, file);
    const snapshot = store.snapshotBefore(
      key,
      turnRefFromHistory(currentHistory()),
    );
    const notice = checkpointSkipNotice(snapshot, store.caps);
    if (notice) userNotice(notice, `checkpoint-skipped:${key}`);
  } catch (error) {
    logger.debug(`Checkpoint not taken for ${file}`, { error });
    userNotice(
      checkpointFailedNotice(file, checkpointsRoot(), error),
      `checkpoint-failed:${file}`,
    );
  }
}

/** After the agent wrote `content` to `file`. Never throws. */
export function checkpointAfterWrite(file: string, content: string): void {
  if (!checkpointsEnabled()) return;
  try {
    const store = checkpointStoreFor(getCurrentSession().sessionId);
    store.recordWrite(keyFor(store, file), content);
  } catch (error) {
    logger.debug(`Checkpoint write not recorded for ${file}`, { error });
    userNotice(
      checkpointWriteNotRecordedNotice(file, checkpointsRoot(), error),
      `checkpoint-write-not-recorded:${file}`,
    );
  }
}
