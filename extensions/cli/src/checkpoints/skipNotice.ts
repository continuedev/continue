/**
 * The line a person gets when a file the agent is about to change is not
 * copied into the checkpoint store. It used to be found out at `/rewind`,
 * after the change could no longer be undone. Said once per file
 * (util/userNotice.ts): which file, why, and what to do about it.
 */
import { checkpointSecretHit } from "core/util/checkpoints.js";

import type { CheckpointCaps, FileSnapshot } from "./model.js";

const UNDO =
  "/rewind cannot put this file back to how it was before this change.";

function why(snapshot: FileSnapshot, caps: CheckpointCaps): string {
  switch (snapshot.skipped) {
    case "secret":
      return checkpointSecretHit(snapshot.uri)?.shortName
        ? "its path holds an 8.3 short name (like PROGRA~1) that was not matched to a full name, so it could be another spelling of a credential file, and a checkpoint never copies those. If a folder or file in it has a longer name, start continuous using that name. Either way, you can copy the file aside yourself before the agent edits it again."
        : "its name or folder marks it as a file that can hold credentials (.env, keys, a credentials folder), and a checkpoint never copies those. To be able to undo the agent's changes to it, copy it aside yourself before the agent edits it again.";
    case "too_large":
      return `it is ${snapshot.bytes ?? "too many"} bytes, and a checkpoint copies only files under ${caps.maxFileBytes} bytes. To be able to undo the agent's changes to it, commit it or copy it aside before the agent edits it again.`;
    case "session_cap":
      return `this session's checkpoints are over their limit of ${caps.maxSessionBytes} bytes. Files copied earlier can still be restored; for this one, commit it or copy it aside before the agent edits it again.`;
    case "not_a_file":
      return "it is not a regular file (a folder, or a device). Nothing is copied for it, so keep your own copy if it matters.";
    default:
      return "it could not be read (another program may hold it open, or your account may not be allowed to read it). Close that program or fix the permission, or copy the file aside yourself.";
  }
}

/** Undefined when the snapshot was taken, or the file did not exist yet. */
export function checkpointSkipNotice(
  snapshot: FileSnapshot | undefined,
  caps: CheckpointCaps,
): string | undefined {
  if (!snapshot?.skipped) return undefined;
  return `No checkpoint was kept for ${snapshot.uri}: ${why(snapshot, caps)} ${UNDO}`;
}

/** The store itself failed (a full disk, a folder that cannot be written). */
export function checkpointFailedNotice(
  file: string,
  storeDir: string,
  error: unknown,
): string {
  const detail = error instanceof Error ? error.message : String(error);
  return `No checkpoint was kept for ${file}: the checkpoint store could not be written (${detail}). ${UNDO} Check that ${storeDir} can be written and has free space, or set CONTINUOUS_CHECKPOINTS=off to stop keeping checkpoints.`;
}

/** The write went through but was not recorded. */
export function checkpointWriteNotRecordedNotice(
  file: string,
  storeDir: string,
  error: unknown,
): string {
  const detail = error instanceof Error ? error.message : String(error);
  return `The agent's write to ${file} was not recorded in the checkpoint store (${detail}), so /rewind will list the file as changed outside the agent and ask before it restores it. Check that ${storeDir} can be written and has free space.`;
}
