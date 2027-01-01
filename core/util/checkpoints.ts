import type { FileCheckpoint, IDE, TurnCheckpoint } from "..";
import { BuiltInToolNames } from "../tools/builtIn";
import {
  protectedPathHit,
  type ProtectedHit,
} from "../tools/permissions/protected";
import {
  inferResolvedUriFromRelativePath,
  resolveRelativePathInDir,
  type ResolveOptions,
  uniqueOpenFileInWorkspace,
} from "./ideUtils";

/*
  Checkpoints for agent file edits.

  Before an agent edit tool runs we snapshot the prior contents of the file it
  is about to change. Snapshots are grouped by "turn" (one user message and
  everything the assistant does in reply) and persisted with the session.
  "Restore to here" rewinds every file touched from that turn onwards to the
  state it had before that turn started.

  Everything goes through the IDE interface (readFile / writeFile /
  removeFile), so it works in VS Code and JetBrains and needs no version control.

  Out of scope: files changed by terminal commands (run_terminal_command) are
  not tracked, because we cannot know in advance which files a command touches.
*/

/** Tools whose calls can change a file and so get a snapshot first. */
export const CHECKPOINT_TOOL_NAMES: string[] = [
  BuiltInToolNames.EditExistingFile,
  BuiltInToolNames.SingleFindAndReplace,
  BuiltInToolNames.MultiEdit,
  BuiltInToolNames.CreateNewFile,
];

/**
 * Largest file we snapshot. IDE readFile implementations truncate at about
 * 100,000 bytes (VS Code returns the first 100 KB, or "" above 1 MB), so a
 * larger file cannot be captured faithfully and is skipped instead of stored
 * truncated, which would corrupt it on restore.
 */
export const MAX_CHECKPOINT_FILE_BYTES = 90_000;

/** Cap on stored characters across a whole session; oldest contents go first. */
export const MAX_CHECKPOINT_SESSION_CHARS = 4_000_000;

/** Work out which file(s) a tool call is about to change. Never throws. */
export async function resolveCheckpointTargets(
  toolName: string,
  args: any,
  ide: IDE,
  options?: ResolveOptions,
): Promise<string[]> {
  try {
    if (!CHECKPOINT_TOOL_NAMES.includes(toolName)) {
      return [];
    }
    let filepath = args?.filepath;
    if (typeof filepath !== "string" || !filepath) {
      return [];
    }
    if (toolName === BuiltInToolNames.CreateNewFile) {
      return [
        await inferResolvedUriFromRelativePath(
          filepath,
          ide,
          undefined,
          options,
        ),
      ];
    }
    // Mirrors how the edit tools resolve their target
    if (filepath.startsWith("./")) {
      filepath = filepath.slice(2);
    }
    const resolved = await resolveRelativePathInDir(
      filepath,
      ide,
      undefined,
      options,
    );
    if (resolved) {
      return [resolved];
    }
    const open = await uniqueOpenFileInWorkspace(filepath, ide);
    if (open) {
      return [open];
    }
  } catch (e) {
    console.warn("Failed to resolve checkpoint target", e);
  }
  return [];
}

/** UTF-8 size. The IDE truncates reads by bytes, not by UTF-16 code units. */
export function utf8ByteLength(content: string): number {
  return new TextEncoder().encode(content).length;
}

/** Path form used by the secret-path check. File URIs are decoded first. */
function pathForSecretCheck(uri: string): string {
  if (uri.startsWith("file:")) {
    try {
      // The page has no node:url, so decode by hand. A drive path keeps no
      // leading slash: /C:/x -> C:/x.
      const decoded = decodeURIComponent(new URL(uri).pathname);
      return decoded.replace(/^\/([a-zA-Z]:)/, "$1");
    } catch {
      return uri;
    }
  }
  return uri;
}

/**
 * Secret files are not copied into the session JSON. Restore leaves them as
 * they are; the snapshot only records that they existed.
 */
export function checkpointHoldsSecret(uri: string): boolean {
  return checkpointSecretHit(uri) !== undefined;
}

/**
 * Why a checkpoint does not copy this file, for the line that tells the
 * person: the path as it was judged, and `shortName` when the only reason is
 * an 8.3 short name that could not be expanded.
 */
export function checkpointSecretHit(uri: string): ProtectedHit | undefined {
  return protectedPathHit(pathForSecretCheck(uri), ["secret"]);
}

/**
 * What the check for "does a checkpoint copy this file" says. The chat webview
 * has no file system, so it cannot expand an 8.3 short name; core can, and the
 * webview asks it (`checkpoints/judgeFile`) instead of guessing.
 */
export interface CheckpointJudgement {
  secret: boolean;
  /** The only reason is a short name that was not matched to a full name. */
  shortName?: true;
}

/** Judge one file with the file system of this process. */
export function judgeCheckpointFile(uri: string): CheckpointJudgement {
  const hit = checkpointSecretHit(uri);
  if (!hit) return { secret: false };
  return hit.shortName ? { secret: true, shortName: true } : { secret: true };
}

export type CheckpointJudge = (
  uri: string,
) => CheckpointJudgement | Promise<CheckpointJudgement>;

/** Capture the current state of one file. Never throws. */
export async function snapshotFile(
  ide: IDE,
  uri: string,
  judge: CheckpointJudge = judgeCheckpointFile,
): Promise<FileCheckpoint> {
  try {
    if (!(await ide.fileExists(uri))) {
      return { uri, existed: false };
    }
    if ((await judge(uri)).secret) {
      return { uri, existed: true, skipped: "secret" };
    }
    let size: number | undefined;
    try {
      size = (await ide.getFileStats([uri]))?.[uri]?.size;
    } catch {
      // fall through to the length check below
    }
    if (size !== undefined && size >= MAX_CHECKPOINT_FILE_BYTES) {
      return { uri, existed: true, skipped: "too_large" };
    }
    const content = await ide.readFile(uri);
    // Character length under-counts UTF-8. A file of multi-byte text can be
    // past the byte cap the IDE truncates at while still looking small here.
    if (utf8ByteLength(content) >= MAX_CHECKPOINT_FILE_BYTES) {
      return { uri, existed: true, skipped: "too_large" };
    }
    return { uri, existed: true, content };
  } catch {
    return { uri, existed: true, skipped: "unreadable" };
  }
}

const NO_UNDO =
  "Restoring to an earlier message will leave this file as it is now.";

/**
 * The line a person gets when a file the agent is about to change is not
 * copied into the checkpoint, said before the change instead of at "Restore".
 * Undefined when the file was kept or did not exist yet.
 */
export function checkpointSkipNotice(
  file: FileCheckpoint,
  options: { shortName?: boolean } = {},
): string | undefined {
  if (!file.skipped) return undefined;
  let why: string;
  switch (file.skipped) {
    case "secret":
      why = options.shortName
        ? "its path holds an 8.3 short name (like PROGRA~1) that was not matched to a full name, so it could be another spelling of a credential file, and a checkpoint never copies those. If a folder or file in it has a longer name, open the project using that name. Either way, you can copy the file aside yourself before the agent edits it again."
        : "its name or folder marks it as a file that can hold credentials (.env, keys, a credentials folder), and a checkpoint never copies those. To be able to undo the agent's changes to it, copy it aside yourself before the agent edits it again.";
      break;
    case "too_large":
      why = `a checkpoint copies only files under ${MAX_CHECKPOINT_FILE_BYTES} bytes, and this one is larger. To be able to undo the agent's changes to it, commit it or copy it aside before the agent edits it again.`;
      break;
    case "evicted":
      why = `this session's checkpoints are over their limit of ${MAX_CHECKPOINT_SESSION_CHARS} characters, so its earlier copy was dropped to make room. Commit it or copy it aside before the agent edits it again.`;
      break;
    default:
      why =
        "it could not be read (another program may hold it open, or your account may not be allowed to read it). Close that program or fix the permission, or copy the file aside yourself.";
  }
  return `No checkpoint was kept for ${file.uri}: ${why} ${NO_UNDO}`;
}

function storedChars(checkpoints: TurnCheckpoint[]): number {
  let total = 0;
  for (const turn of checkpoints) {
    for (const file of turn.files) {
      total += file.content?.length ?? 0;
    }
  }
  return total;
}

/**
 * Record a snapshot for a turn. Only the first snapshot of a file within a
 * turn is kept, since that is the state before the turn. Returns a new array.
 */
export function addFileSnapshot(
  checkpoints: TurnCheckpoint[],
  turnId: string,
  file: FileCheckpoint,
  now: number = Date.now(),
  maxChars: number = MAX_CHECKPOINT_SESSION_CHARS,
): TurnCheckpoint[] {
  const existing = checkpoints.find((c) => c.turnId === turnId);
  if (existing?.files.some((f) => f.uri === file.uri)) {
    return checkpoints;
  }
  let next: TurnCheckpoint[] = existing
    ? checkpoints.map((c) =>
        c === existing ? { ...c, files: [...c.files, file] } : c,
      )
    : [...checkpoints, { turnId, createdAt: now, files: [file] }];

  // Evict the oldest stored contents once over the cap. The evicted file is
  // marked, so a restore reports it instead of silently using a later snapshot.
  let total = storedChars(next);
  if (total > maxChars) {
    next = next.map((c) => ({ ...c, files: [...c.files] }));
    outer: for (const turn of next) {
      for (let i = 0; i < turn.files.length; i++) {
        const f = turn.files[i];
        if (f.content === undefined || f === file) {
          continue;
        }
        total -= f.content.length;
        turn.files[i] = { uri: f.uri, existed: f.existed, skipped: "evicted" };
        if (total <= maxChars) {
          break outer;
        }
      }
    }
  }
  return next;
}

/**
 * The shape the turn-planning functions below need. The IDE stores
 * `TurnCheckpoint` with contents inline; the terminal agent stores the same
 * turns with content-addressed blobs (extensions/cli/src/checkpoints), and
 * both share this planning.
 */
export interface CheckpointTurnLike<F extends { uri: string }> {
  turnId: string;
  files: F[];
}

/** Index of the first checkpoint belonging to the target turn or a later one. */
function firstAffectedIndex(
  checkpoints: readonly { turnId: string }[],
  turnOrder: string[],
  targetTurnId: string,
): number {
  const targetIdx = turnOrder.indexOf(targetTurnId);
  if (targetIdx === -1) {
    return -1;
  }
  const affected = new Set(turnOrder.slice(targetIdx));
  return checkpoints.findIndex((c) => affected.has(c.turnId));
}

/** Whether restoring to this turn would have anything to undo. */
export function hasCheckpointsFrom(
  checkpoints: readonly { turnId: string }[],
  turnOrder: string[],
  targetTurnId: string,
): boolean {
  return firstAffectedIndex(checkpoints, turnOrder, targetTurnId) !== -1;
}

/**
 * For each file touched in the target turn or later, the snapshot taken
 * before its first change in that range, i.e. its state before the target turn.
 * `turnOrder` is the user message ids in conversation order.
 */
export function planRestore<F extends { uri: string } = FileCheckpoint>(
  checkpoints: readonly CheckpointTurnLike<F>[],
  turnOrder: string[],
  targetTurnId: string,
): F[] {
  const start = firstAffectedIndex(checkpoints, turnOrder, targetTurnId);
  if (start === -1) {
    return [];
  }
  const earliest = new Map<string, F>();
  for (const turn of checkpoints.slice(start)) {
    for (const file of turn.files) {
      if (!earliest.has(file.uri)) {
        earliest.set(file.uri, file);
      }
    }
  }
  return [...earliest.values()];
}

/**
 * Checkpoints that remain valid after restoring to the target turn.
 * `keepUris` are files that failed to restore: their snapshots stay so the
 * person can try again. Everything else from the target turn onward is dropped.
 */
export function pruneCheckpointsFrom<
  T extends CheckpointTurnLike<{ uri: string }> = TurnCheckpoint,
>(
  checkpoints: T[],
  turnOrder: string[],
  targetTurnId: string,
  keepUris?: ReadonlySet<string>,
): T[] {
  const start = firstAffectedIndex(checkpoints, turnOrder, targetTurnId);
  if (start === -1) {
    return checkpoints;
  }
  if (!keepUris || keepUris.size === 0) {
    return checkpoints.slice(0, start);
  }
  const retained = checkpoints.slice(start).flatMap((turn) => {
    const files = turn.files.filter((file) => keepUris.has(file.uri));
    return files.length === 0 ? [] : [{ ...turn, files }];
  });
  return [...checkpoints.slice(0, start), ...retained];
}

export type RestoreAction =
  /** The file exists but differs; overwrite with the snapshot */
  | "restore"
  /** The agent (or the user) deleted the file; write it back */
  | "recreate"
  /** The agent created the file; remove it */
  | "delete"
  /** No stored contents; the file is left alone */
  | "unrestorable";

export interface RestoreItem {
  uri: string;
  action: RestoreAction;
  snapshot: FileCheckpoint;
}

/** Compare the plan with the files as they are now; only changes are returned. */
export async function previewRestore(
  ide: IDE,
  plan: FileCheckpoint[],
): Promise<RestoreItem[]> {
  const items: RestoreItem[] = [];
  for (const snapshot of plan) {
    const { uri } = snapshot;
    if (snapshot.existed && snapshot.content === undefined) {
      items.push({ uri, action: "unrestorable", snapshot });
      continue;
    }
    const existsNow = await ide.fileExists(uri);
    if (!snapshot.existed) {
      if (existsNow) {
        items.push({ uri, action: "delete", snapshot });
      }
    } else if (!existsNow) {
      items.push({ uri, action: "recreate", snapshot });
    } else if ((await ide.readFile(uri)) !== snapshot.content) {
      items.push({ uri, action: "restore", snapshot });
    }
  }
  return items;
}

export interface RestoreResult {
  restored: string[];
  deleted: string[];
  failed: { uri: string; error: string }[];
}

export async function applyRestore(
  ide: IDE,
  items: RestoreItem[],
): Promise<RestoreResult> {
  const result: RestoreResult = { restored: [], deleted: [], failed: [] };
  for (const { uri, action, snapshot } of items) {
    try {
      if (action === "delete") {
        await ide.removeFile(uri);
        result.deleted.push(uri);
      } else if (action === "restore" || action === "recreate") {
        await ide.writeFile(uri, snapshot.content ?? "");
        result.restored.push(uri);
      }
    } catch (e) {
      result.failed.push({
        uri,
        error: e instanceof Error ? e.message : String(e),
      });
    }
  }
  return result;
}
