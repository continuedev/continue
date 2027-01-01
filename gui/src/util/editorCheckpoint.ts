import type { FileCheckpoint, TurnCheckpoint } from "core";
import {
  checkpointSkipNotice,
  judgeCheckpointFile,
  snapshotFile,
  type CheckpointJudgement,
} from "core/util/checkpoints";
import type { IIdeMessenger } from "../context/IdeMessenger";

/**
 * The editor's side of checkpoints for the files an agent edit tool changes.
 *
 * - The chat page has no file system, so it cannot tell an 8.3 short name that
 *   exists (MYLONG~1) from one that does not. Whether a checkpoint copies a
 *   file is asked of core (`checkpoints/judgeFile`); the page's own guess
 *   (never an expansion, so a short name is always "secret") is used only when
 *   core cannot be reached, which errs toward not copying.
 * - A file that gets no checkpoint is said once in each chat, as the editor's
 *   own toast, with the reason and what to do, before the change it cannot
 *   undo.
 */

const announced = new Set<string>();
/** The oldest notices are forgotten past this; one may then be said again. */
export const MAX_ANNOUNCED = 500;

/** True when this notice of this chat has not been said; remembers it. */
function firstTime(sessionId: string, key: string): boolean {
  const id = `${sessionId}|${key}`;
  if (announced.has(id)) return false;
  announced.add(id);
  if (announced.size > MAX_ANNOUNCED) {
    announced.delete(announced.values().next().value!);
  }
  return true;
}

/** For tests: forget which files were already announced. */
export function forgetCheckpointNotices(): void {
  announced.clear();
}

function announce(
  ideMessenger: Pick<IIdeMessenger, "post">,
  sessionId: string,
  key: string,
  text: string | undefined,
): void {
  if (!text || !firstTime(sessionId, key)) return;
  ideMessenger.post("showToast", ["warning", text]);
}

/** Capture one file before an edit, and say so when no copy was kept. */
export async function snapshotForEditor(
  ideMessenger: Pick<IIdeMessenger, "ide" | "request" | "post">,
  uri: string,
  sessionId: string,
): Promise<FileCheckpoint> {
  let judged: CheckpointJudgement | undefined;
  const judge = async (u: string): Promise<CheckpointJudgement> => {
    try {
      const res = await ideMessenger.request("checkpoints/judgeFile", {
        uri: u,
      });
      judged = res.status === "success" ? res.content : judgeCheckpointFile(u);
    } catch {
      judged = judgeCheckpointFile(u);
    }
    return judged;
  };
  const file = await snapshotFile(ideMessenger.ide, uri, judge);
  announce(
    ideMessenger,
    sessionId,
    `${file.uri}|${file.skipped}`,
    checkpointSkipNotice(file, { shortName: judged?.shortName === true }),
  );
  return file;
}

/**
 * A file whose earlier copy was dropped to keep the session under its limit is
 * said once too: the person is told before a restore finds it missing.
 */
export function announceEvictedCheckpoints(
  turns: readonly TurnCheckpoint[],
  say: (text: string) => void,
  sessionId: string,
): void {
  for (const turn of turns) {
    for (const file of turn.files) {
      if (file.skipped !== "evicted") continue;
      if (!firstTime(sessionId, `${file.uri}|evicted`)) continue;
      say(checkpointSkipNotice(file)!);
    }
  }
}
