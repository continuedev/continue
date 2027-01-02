import * as fs from "fs";
import * as path from "path";

import {
  BaseSessionMetadata,
  Session,
  SessionBackground,
  SessionRunFields,
  SessionStatus,
  SessionStorage,
} from "../index.js";
import { ListHistoryOptions } from "../protocol/core.js";

import { writeFileAtomicSync } from "./atomicWrite.js";
import { NEW_SESSION_TITLE } from "./constants.js";
import { withFileLockSync } from "./fileLock.js";
import {
  getGlobalDirPath,
  getSessionBlobFolderPath,
  getSessionDataFolderPath,
  getSessionFilePath,
  getSessionLogFilePath,
  getSessionsFolderPath,
  getSessionsListPath,
} from "./paths.js";
import { withoutPrompts } from "./promptLogs.js";
import { stripPromptsFromSessionBytes } from "./promptLogsFile.js";
import {
  formatFileSize,
  isOverSessionBudget,
  serializeSession,
  SESSION_FILE_BUDGET_BYTES,
  sessionBudgetWarning,
  SLOW_SESSION_SAVE_MS,
} from "./sessionFile.js";
import {
  closeSession as closeSessionLease,
  forgetSessionOpen,
  markSessionOpen,
  openSession as openSessionLease,
  openSessions,
  ownOpenSessions,
} from "./sessionLeases.js";
import {
  blobReader,
  replaySessionLog,
  SESSION_LOG_VERSION,
  SESSION_RUN_FIELDS,
  sessionFromReplay,
  SessionLogWriter,
  type ReplayResult,
  type SessionDelta,
  type SessionDivergedEvent,
  type SessionSaveResult,
} from "./sessionLog.js";
import { normalizeSessionTitle } from "./sessionTitle.js";
import {
  deleteFromTrash,
  emptyTrash,
  isSafeSessionId,
  listTrash,
  liveSessionExists,
  moveSessionToTrash,
  purgeExpiredTrash,
  restoreSessionFromTrash,
  type TrashedSession,
} from "./sessionTrash.js";
import {
  checkpointsOfHistory,
  clampRange,
  decodeReplayRange,
  historyHasUnloaded,
  partialHistoryForOpen,
  sliceHistoryRange,
  summariesOfDecodedItems,
  summariesOfEncodedItems,
  type CompactionCheckpoint,
  type ItemSummary,
  type SessionHistoryRange,
} from "./sessionRange.js";
import { slimHistory, slimItem } from "./slimHistory.js";

export type { TrashedSession } from "./sessionTrash.js";

/** What `HistoryManager.trash` did. */
export type TrashSessionResult =
  | {
      status: "trashed";
      sessionId: string;
      deletedAt: number;
      purgeAfter: number;
    }
  | {
      /** Open in another running process: nothing was moved. */
      status: "open-elsewhere";
      sessionId: string;
      pid: number;
      host: string;
      at: number;
    };

/** One session of `HistoryManager.lookup`. */
export interface SessionLookup {
  entry: BaseSessionMetadata;
  /** Another running process has it open and may be running it. */
  openElsewhere: boolean;
}

const TRASH_PURGE_EVERY_MS = 10 * 60 * 1000;

function safeParseArray<T>(
  value: string,
  errorMessage: string = "Error parsing array",
): T[] | undefined {
  try {
    return JSON.parse(value) as T[];
  } catch (e: any) {
    console.warn(`${errorMessage}: ${e}`);
    return undefined;
  }
}

/** Session files are private to the person: 0600 when first written. */
function writeAtomic(file: string, contents: string): void {
  writeFileAtomicSync(file, contents, { mode: 0o600, fallbackInPlace: false });
}

const QUARANTINE_MARK = ".corrupt-";

/** True for a damaged session file that was set aside (`<id>.corrupt-<time>.json`). */
export function isQuarantinedSessionFile(name: string): boolean {
  return path.basename(name).includes(QUARANTINE_MARK);
}

/**
 * Moves a damaged session file aside as `<id>.corrupt-<time>.json` in the
 * same folder and returns the new path. The bytes are kept so they can be
 * repaired by hand; nothing later writes to that name. Throws when the file
 * can be neither renamed nor copied.
 */
export function quarantineSessionFile(file: string): string {
  const ext = file.endsWith(".jsonl") ? ".jsonl" : ".json";
  const base = file.endsWith(ext) ? file.slice(0, -ext.length) : file;
  let kept = `${base}${QUARANTINE_MARK}${Date.now()}${ext}`;
  for (let n = 1; fs.existsSync(kept); n++) {
    kept = `${base}${QUARANTINE_MARK}${Date.now()}-${n}${ext}`;
  }
  try {
    fs.renameSync(file, kept);
  } catch {
    // Windows refuses to rename a file that is open elsewhere; a copy keeps
    // the bytes just as well.
    fs.copyFileSync(file, kept, fs.constants.COPYFILE_EXCL);
  }
  return kept;
}

/** What `loadWithStatus` found. */
export interface SessionLoadResult {
  session: Session;
  /**
   * Set when the session file existed and could not be used. `keptAt` is
   * where its bytes are now; `reason` never holds file contents.
   */
  damaged?: { keptAt: string; reason: string };
  /**
   * Set when the file was written by a newer build than this one reads. It is
   * left exactly as it is, and this process does not save to it.
   */
  newerFormat?: { version: number; file: string };
}

/** One sentence for the person about a session file from a newer build. */
export function newerSessionNotice(newer: {
  version: number;
  file: string;
}): string {
  return `This session was saved by a newer version of Continuous (session format ${newer.version}; this version reads up to format ${SESSION_LOG_VERSION}). It cannot be shown here, it is left as it is at ${newer.file}, and nothing you do in this chat is saved to it. Update Continuous to open it.`;
}

/**
 * One sentence for the person when another window changed a session while
 * this one had turns of its own to save (SessionLogWriter).
 */
export function divergedSessionNotice(event: { copyTitle: string }): string {
  return `This session was changed in another window; your latest turns were saved as a copy: ${event.copyTitle}`;
}

export type { SessionDivergedEvent } from "./sessionLog.js";
export type {
  CompactionCheckpoint,
  SessionHistoryRange,
} from "./sessionRange.js";

/** One sentence for the person about a damaged session file. */
export function damagedSessionNotice(damaged: {
  keptAt: string;
  reason: string;
}): string {
  return `This session's file is damaged and was not loaded (${damaged.reason}). It is kept at ${damaged.keptAt}.`;
}

/** Why a session file cannot be used, without quoting it. */
function parseSessionText(
  raw: string,
): { session: Session } | { reason: string } {
  if (raw.trim() === "") return { reason: "the file is empty" };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    // The parser's message quotes the text around the error; a session
    // holds the conversation, so only the fact is reported.
    return { reason: "it is not valid JSON" };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { reason: "it does not hold a session" };
  }
  return { session: parsed as Session };
}

/** True for a session file name in either format (not the list, not a temp file). */
export function isSessionFileName(name: string): boolean {
  const base = path.basename(name);
  return (
    (base.endsWith(".json") || base.endsWith(".jsonl")) &&
    base !== "sessions.json" &&
    !base.includes(".tmp") &&
    !isQuarantinedSessionFile(base)
  );
}

/** A session's blob folder, from the path of its `.jsonl` file. */
function blobDirOfLog(file: string): string {
  return path.join(path.dirname(file), path.basename(file, ".jsonl"), "blobs");
}

/** What was read from a `.jsonl` session, for the writer to continue from. */
export interface SessionLogRead {
  replay: ReplayResult;
  /** Blobs referred to that are not stored. */
  missingBlobs: number;
  /** The inode of the file read, for the writer to tell it was replaced. */
  ino?: number;
}

/** Text of a session log plus what this process has queued for it. */
type LogOverlay = ReturnType<SessionLogWriter["overlay"]>;

function replayWithOverlay(
  raw: string,
  overlay: LogOverlay,
): ReturnType<typeof replaySessionLog> {
  if (!overlay) return replaySessionLog(raw);
  let base = overlay.replaceText ?? raw;
  // A last line another process is still writing is not read; this
  // process's queued lines start on a line of their own
  const end = base.lastIndexOf("\n") + 1;
  if (end < base.length) base = base.slice(0, end);
  return replaySessionLog(base + overlay.pendingText);
}

function parseSessionLog(
  raw: string,
  file: string,
  overlay?: LogOverlay,
): { session: Session; log: SessionLogRead } | { reason: string } {
  const replay = replayWithOverlay(raw, overlay);
  if ("reason" in replay) return replay;
  const missing = new Set<string>();
  const session = sessionFromReplay(
    replay,
    blobReader(blobDirOfLog(file), overlay?.blobs),
    { missing },
  );
  return { session, log: { replay, missingBlobs: missing.size } };
}

/**
 * Reads one session file, `.json` or `.jsonl`. A file whose contents cannot
 * be used is moved aside (see quarantineSessionFile) and reported in
 * `damaged`; a file that is not there answers `undefined`; one that cannot
 * be read at all throws and is left alone. A `.jsonl` whose last line was
 * cut short is read without it, and is not changed: that line may be another
 * process's write in progress.
 */
export function readSessionFile(
  file: string,
  overlay?: LogOverlay,
):
  | { session: Session; log?: SessionLogRead }
  | { damaged: SessionLoadResult["damaged"] }
  | { newerFormat: { version: number; file: string } }
  | undefined {
  let raw: string;
  let ino: number | undefined;
  try {
    // Prompts are dropped from the bytes before parsing: a file saved while
    // every request kept its prompt can be hundreds of MB (promptLogsFile.ts)
    // A .jsonl is read as written: its writer keeps no prompts. Its inode is
    // that of the bytes read, so a writer can tell a file replaced since
    if (file.endsWith(".jsonl")) {
      const fd = fs.openSync(file, "r");
      try {
        ino = fs.fstatSync(fd).ino;
        raw = fs.readFileSync(fd, "utf8");
      } finally {
        fs.closeSync(fd);
      }
    } else {
      raw = stripPromptsFromSessionBytes(fs.readFileSync(file)).toString(
        "utf8",
      );
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    // Not readable right now (permissions, a lock, too many open files) is
    // not the same as damaged: the file is left where it is, and not opened
    // as an empty session that the next save would write over it.
    const code = (error as NodeJS.ErrnoException).code ?? "error";
    throw new Error(
      `Session file ${file} could not be read (${code}). It was not opened, so that it is not overwritten.`,
    );
  }
  const parsed = file.endsWith(".jsonl")
    ? parseSessionLog(raw, file, overlay)
    : parseSessionText(raw);
  if ("session" in parsed) {
    const log = (parsed as { log?: SessionLogRead }).log;
    if (log) log.ino = ino;
    return parsed;
  }
  const newerVersion = (parsed as { newerFormat?: number }).newerFormat;
  if (newerVersion !== undefined) {
    // Not damaged: a later build wrote it. Moving it aside would hide it
    // from that build, and opening it empty would let a save replace it.
    return { newerFormat: { version: newerVersion, file } };
  }
  return {
    damaged: { keptAt: quarantineOrThrow(file), reason: parsed.reason },
  };
}

function quarantineOrThrow(file: string): string {
  try {
    return quarantineSessionFile(file);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code ?? "error";
    // Opening it as an empty session would let the next save replace it.
    throw new Error(
      `Session file ${file} is damaged and could not be set aside (${code}). It was not opened, so that it is not overwritten.`,
    );
  }
}

/** One process at a time updates sessions.json (core/util/fileLock.ts). */
function withSessionsLock<T>(fn: () => T): T {
  return withFileLockSync(`${getSessionsListPath()}.lock`, fn, {
    what: "the session list",
  });
}

function metadataFromSessionFile(
  file: string,
): BaseSessionMetadata | undefined {
  try {
    let session: Session;
    if (file.endsWith(".jsonl")) {
      // Titles and counts only: blobs are not read
      const replay = replaySessionLog(fs.readFileSync(file, "utf8"));
      if ("reason" in replay) return undefined;
      session = sessionFromReplay(replay, () => "");
    } else {
      session = JSON.parse(
        stripPromptsFromSessionBytes(fs.readFileSync(file)).toString("utf8"),
      ) as Session;
    }
    if (!session || typeof session !== "object" || !session.sessionId) {
      return undefined;
    }
    const messageCount = Array.isArray(session.history)
      ? session.history.filter((item) => item?.message?.role === "assistant")
          .length
      : 0;
    return {
      sessionId: session.sessionId,
      title: session.title ?? "",
      dateCreated: String(fs.statSync(file).mtimeMs),
      workspaceDirectory: session.workspaceDirectory ?? "",
      messageCount,
      ...runFieldsOf(session),
    };
  } catch {
    return undefined;
  }
}

/** Every SessionStatus, for checking a status a client sends */
export const SESSION_STATUSES = [
  "working",
  "needs-you",
  "queued",
  "done",
  "failed",
  "stopped",
  "paused",
] as const satisfies readonly SessionStatus[];
// Fails to compile when SessionStatus gains a value this list lacks
const _everyStatus: Record<SessionStatus, true> = Object.fromEntries(
  SESSION_STATUSES.map((s) => [s, true]),
) as Record<(typeof SESSION_STATUSES)[number], true>;
void _everyStatus;

/** The run fields (SessionRunFields) `source` holds, unset ones absent. */
export function runFieldsOf(source: object): SessionRunFields {
  const fields: Record<string, unknown> = {};
  for (const k of SESSION_RUN_FIELDS) {
    const v = (source as Record<string, unknown>)[k];
    if (v !== undefined) fields[k] = v;
  }
  return fields as SessionRunFields;
}

/** `entry` with exactly the run fields of `fields`; true when that changed it. */
function setListRunFields(
  entry: BaseSessionMetadata,
  fields: SessionRunFields,
): boolean {
  let changed = false;
  const target = entry as unknown as Record<string, unknown>;
  const from = fields as Record<string, unknown>;
  for (const k of SESSION_RUN_FIELDS) {
    const v = from[k];
    if (JSON.stringify(target[k]) === JSON.stringify(v)) continue;
    changed = true;
    if (v === undefined) delete target[k];
    else target[k] = v;
  }
  return changed;
}

/** What `history/setRunFields` carries, as it came: checked before it is used. */
interface LiveFields {
  status?: unknown;
  statusAt?: unknown;
  background?: unknown;
}

/** `undefined`: say nothing of the mark; `null`: remove it. */
type BackgroundChange = SessionBackground | null | undefined;

/** The mark in `value`, or undefined when it is not one. Only known keys. */
function backgroundOf(value: unknown): BackgroundChange {
  if (value === null) return null;
  if (!value || typeof value !== "object") return undefined;
  const mark = value as Partial<SessionBackground>;
  if (
    typeof mark.workspace !== "string" ||
    typeof mark.title !== "string" ||
    typeof mark.doing !== "string" ||
    !Number.isFinite(mark.since)
  ) {
    return undefined;
  }
  return {
    workspace: mark.workspace,
    title: mark.title,
    doing: mark.doing,
    since: mark.since!,
    ...(Number.isFinite(mark.checkedAt) && { checkedAt: mark.checkedAt }),
    ...(mark.noTab && { noTab: true as const }),
    ...(mark.heldMessages && { heldMessages: true as const }),
  };
}

/**
 * Sets or removes the mark of an entry; true when that changed it. With `upTo` a
 * mark that began later is not removed: it is of newer work.
 */
function setBackground(
  entry: { background?: SessionBackground | null },
  mark: BackgroundChange,
  upTo?: number,
): boolean {
  if (mark === undefined) return false;
  if (mark === null) {
    if (!entry.background) return false;
    if (upTo !== undefined && entry.background.since > upTo) return false;
    delete entry.background;
    return true;
  }
  if (JSON.stringify(entry.background) === JSON.stringify(mark)) return false;
  entry.background = mark;
  return true;
}

/** Rebuild the list from the session files when sessions.json cannot be read. */
function rebuildSessionsList(): BaseSessionMetadata[] {
  const folder = getSessionsFolderPath();
  const names = fs.readdirSync(folder).filter(isSessionFileName);
  const logs = new Set(names.filter((n) => n.endsWith(".jsonl")));
  return (
    names
      // A .json beside its .jsonl is a migration that did not finish removing it
      .filter((name) => !(name.endsWith(".json") && logs.has(`${name}l`)))
      .flatMap((name) => {
        const meta = metadataFromSessionFile(path.join(folder, name));
        return meta ? [meta] : [];
      })
  );
}

/**
 * The session list, or a list rebuilt from the session files when the file
 * is empty or not valid JSON. A bad file is renamed aside so the next save
 * can write a fresh one.
 */
function readSessionsList(file: string): BaseSessionMetadata[] {
  let raw: string;
  try {
    raw = fs.readFileSync(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  if (raw.trim() === "") return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) {
      throw new SyntaxError("sessions.json is not a list");
    }
    return parsed as BaseSessionMetadata[];
  } catch (error) {
    const backup = `${file}.corrupt-${Date.now()}`;
    try {
      fs.renameSync(file, backup);
    } catch {
      // still rebuild; the bad file may be replaced by the next write
    }
    console.warn(
      `sessions.json could not be read (${error instanceof Error ? error.message : String(error)}). It was backed up and the list was rebuilt from the session files.`,
    );
    return rebuildSessionsList();
  }
}

function updateSessionsList(
  update: (list: BaseSessionMetadata[]) => BaseSessionMetadata[],
): void {
  const file = getSessionsListPath();
  withSessionsLock(() => {
    const next = update(readSessionsList(file));
    writeAtomic(file, JSON.stringify(next, undefined, 2));
  });
}

const writersToFlushOnExit = new Set<SessionLogWriter>();

/** One exit hook per process writes what every writer still has queued. */
function flushOnExit(writer: SessionLogWriter): void {
  if (writersToFlushOnExit.size === 0) {
    process.once("exit", () => {
      for (const w of writersToFlushOnExit) w.flushAllSync();
    });
  }
  writersToFlushOnExit.add(writer);
}

export class HistoryManager {
  private log = new SessionLogWriter({
    logFile: getSessionLogFilePath,
    jsonFile: getSessionFilePath,
    blobDir: getSessionBlobFolderPath,
  });
  private useLog = false;
  private readonly warnedOverBudget = new Set<string>();
  /** Sessions whose file is from a newer build: never saved to by this process. */
  private readonly readOnlySessions = new Set<string>();
  private readonly divergedListeners = new Set<
    (event: SessionDivergedEvent) => void
  >();
  /**
   * The run fields (SessionRunFields) of each session as this process last
   * loaded, saved or set them. A client's whole save leaves them out; they
   * are put back from here, so a `.json` save does not drop them.
   */
  private readonly runFields = new Map<string, SessionRunFields>();
  /** Set while a deliberate summary delete is written. */
  private skipKeepSummaries = false;
  /**
   * What a window said of a session that is not listed yet, for its first save
   * to write: a chat can work, and go off screen, before it is saved.
   */
  private readonly unsaved = new Map<
    string,
    {
      status?: SessionStatus;
      statusAt?: number;
      background?: SessionBackground;
    }
  >();

  /** `budgetBytes`: when a save logs that the file is too large. */
  constructor(
    private readonly budgetBytes: number = SESSION_FILE_BUDGET_BYTES,
  ) {
    this.log.onDiverged = (event) => this.diverged(event);
  }

  /**
   * Called when another window changed a session while this process had
   * turns of its own for it: those were saved as a new session (named in the
   * event), and this process's later saves of the session go there. Answers
   * a function that removes the listener.
   */
  onSessionDiverged(
    listener: (event: SessionDivergedEvent) => void,
  ): () => void {
    this.divergedListeners.add(listener);
    return () => this.divergedListeners.delete(listener);
  }

  private diverged(event: SessionDivergedEvent): void {
    try {
      // The copy is a session of its own: listed, and open in this process
      markSessionOpen(event.copyId);
      writeSessionsListEntry(event.copyId, {
        title: event.copyTitle,
        workspaceDirectory: event.workspaceDirectory,
        messageCount: event.messageCount,
        storage: "log",
      });
      this.log.setListed(event.copyId, {
        title: event.copyTitle,
        workspaceDirectory: event.workspaceDirectory,
        messageCount: event.messageCount,
      });
    } catch (error) {
      console.warn(
        `The copy ${event.copyId} of session ${event.sessionId} could not be listed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    console.warn(
      `${divergedSessionNotice(event)} (session ${event.sessionId}, copy ${event.copyId})`,
    );
    for (const listener of this.divergedListeners) {
      try {
        listener(event);
      } catch {
        // one listener's failure does not stop the others
      }
    }
  }

  list(options: ListHistoryOptions): BaseSessionMetadata[] {
    this.purgeTrashNowAndThen();
    const filepath = getSessionsListPath();
    if (!fs.existsSync(filepath)) {
      return [];
    }
    const content = fs.readFileSync(filepath, "utf8");

    let sessions = safeParseArray<BaseSessionMetadata>(content) ?? [];
    sessions = sessions
      .filter((session: any) => {
        // Filter out old format
        return typeof session.session_id !== "string";
        // Reverse to show newest first; sessions.json is chronological by creation
      })
      .reverse();

    // Filter by workspace directory if provided
    if (options.workspaceDirectory) {
      const target = options.workspaceDirectory.toLowerCase();
      sessions = sessions.filter(
        (session) =>
          typeof session.workspaceDirectory === "string" &&
          session.workspaceDirectory.toLowerCase() === target,
      );
    }

    if (options.excludeArchived) {
      sessions = sessions.filter((session) => session.archived === undefined);
    }

    if (options.excludeChildren) {
      sessions = sessions.filter((session) => session.parent === undefined);
    }

    // Apply limit and offset
    if (options.limit) {
      const offset = options.offset || 0;
      sessions = sessions.slice(offset, offset + options.limit);
    }

    return sessions;
  }

  /**
   * Save new and changed sessions as an append-only `.jsonl` log with large
   * strings as blobs (STOR6/STOR7) instead of rewriting a `.json` file. Off
   * by default here, so the CLI keeps writing `.json`; the IDE turns it on
   * from the `sessionLogStorage` setting. Either way both formats are read.
   */
  setSessionLog(enabled: boolean): void {
    this.useLog = enabled;
    if (enabled) flushOnExit(this.log);
  }

  get sessionLogEnabled(): boolean {
    return this.useLog;
  }

  /** Counters of the log writer, for tests and measurement. */
  get sessionLogStats() {
    return this.log.stats;
  }

  /** Resolves when queued session writes (of one session, or all) are on disk. */
  flush(sessionId?: string): Promise<void> {
    return this.log.flush(sessionId);
  }

  /**
   * Deletes a session for good. When another running process (another
   * window, a terminal agent) has it open, nothing is deleted unless
   * `force`: that process would write it again, or lose what it has.
   */
  delete(sessionId: string, options: { force?: boolean } = {}) {
    const jsonFile = getSessionFilePath(sessionId);
    const logFile = getSessionLogFilePath(sessionId);
    if (!fs.existsSync(jsonFile) && !fs.existsSync(logFile)) {
      throw new Error(`Session file ${jsonFile} does not exist`);
    }
    if (!options.force) {
      const open = openSessions({ exceptPid: process.pid }).get(sessionId);
      if (open) {
        throw new Error(
          `Session ${sessionId} is open in another window or terminal (process ${open.pid}), so it was not deleted. Close it there first.`,
        );
      }
    }
    this.log.drop(sessionId);
    this.unsaved.delete(sessionId);
    fs.rmSync(jsonFile, { force: true });
    fs.rmSync(logFile, { force: true });
    fs.rmSync(getSessionDataFolderPath(sessionId), {
      recursive: true,
      force: true,
    });

    updateSessionsList((sessionsList) =>
      sessionsList.filter((session) => session.sessionId !== sessionId),
    );
  }

  /**
   * Moves the session to the trash (core/util/sessionTrash.ts), restorable
   * for 7 days. Writes this process still has queued for it land first, so
   * the trashed copy is the whole session. When another running process
   * (another window, a terminal agent) has it open, nothing moves unless
   * `force`: the answer says where it is open, for the caller to ask.
   */
  async trash(
    sessionId: string,
    options: { force?: boolean; now?: number } = {},
  ): Promise<TrashSessionResult> {
    if (!isSafeSessionId(sessionId)) {
      throw new Error(`Session ${sessionId} does not exist`);
    }
    try {
      // A new session's first write may still be queued
      await this.log.flush(sessionId);
    } catch {
      // what is on disk is trashed; the queued rest is dropped below
    }
    if (!liveSessionExists(sessionId)) {
      throw new Error(`Session ${sessionId} does not exist`);
    }
    if (!options.force) {
      const open = openSessions({ exceptPid: process.pid }).get(sessionId);
      if (open) {
        return {
          status: "open-elsewhere",
          sessionId,
          pid: open.pid,
          host: open.host,
          at: open.at,
        };
      }
    }
    this.log.drop(sessionId);
    this.unsaved.delete(sessionId);
    const listed = readSessionsList(getSessionsListPath()).find(
      (s) => s.sessionId === sessionId,
    );
    const file = fs.existsSync(getSessionLogFilePath(sessionId))
      ? getSessionLogFilePath(sessionId)
      : getSessionFilePath(sessionId);
    const metadata = listed ??
      metadataFromSessionFile(file) ?? {
        sessionId,
        title: "",
        dateCreated: String(Date.now()),
        workspaceDirectory: "",
      };
    // One that is restored later is not a chat a window left at work
    delete metadata.background;
    const trashed = moveSessionToTrash(sessionId, metadata, {
      root: getGlobalDirPath(),
      now: options.now,
    });
    updateSessionsList((list) => list.filter((s) => s.sessionId !== sessionId));
    forgetSessionOpen(sessionId);
    return {
      status: "trashed",
      sessionId,
      deletedAt: trashed.deletedAt,
      purgeAfter: trashed.purgeAfter,
    };
  }

  /**
   * Puts a trashed session back, with the list entry it had. Throws when it
   * is not in the trash or a session with its id exists again.
   */
  restore(sessionId: string): BaseSessionMetadata {
    const trashed = restoreSessionFromTrash(sessionId, {
      root: getGlobalDirPath(),
    });
    const entry = { ...trashed.metadata, sessionId };
    updateSessionsList((list) => {
      const rest = list.filter((s) => s.sessionId !== sessionId);
      // sessions.json is in creation order: back to the place it had
      const created =
        Number(entry.dateCreated) || Date.parse(entry.dateCreated);
      const at = rest.findIndex((s) => {
        const t = Number(s.dateCreated) || Date.parse(s.dateCreated);
        return Number.isFinite(t) && Number.isFinite(created) && t > created;
      });
      if (at === -1) rest.push(entry);
      else rest.splice(at, 0, entry);
      return rest;
    });
    return entry;
  }

  /**
   * Archives or unarchives a session: only the list entry changes, the
   * session file is kept. Throws when no session has that id.
   */
  setArchived(
    sessionId: string,
    archived: boolean,
    now: number = Date.now(),
  ): BaseSessionMetadata {
    let result: BaseSessionMetadata | undefined;
    updateSessionsList((list) => {
      const entry = list.find((s) => s.sessionId === sessionId);
      if (!entry) return list;
      if (archived) {
        entry.archived = entry.archived ?? now;
        delete entry.background;
      } else delete entry.archived;
      result = { ...entry };
      return list;
    });
    if (!result) throw new Error(`Session ${sessionId} is not in the list`);
    // An archived session is put away: this process no longer holds it open
    if (archived) closeSessionLease(sessionId);
    return result;
  }

  /**
   * This process has the session open (a window shows it, an agent runs it)
   * for as long as it runs, until `closeSession`: a cleanup or a trash in
   * another process leaves it alone, however long ago it was saved.
   */
  openSession(sessionId: string): void {
    if (!isSafeSessionId(sessionId)) return;
    openSessionLease(sessionId);
  }

  /**
   * This process no longer has the session open (the window left it). What
   * this process still has queued for it is written first, so another
   * process that trashes it next moves the whole session.
   */
  async closeSession(sessionId: string): Promise<void> {
    if (!isSafeSessionId(sessionId)) return;
    try {
      await this.log.flush(sessionId);
    } catch {
      // closed all the same: the queued write reports its own failure
    }
    closeSessionLease(sessionId);
  }

  /**
   * A window started (or reloaded) in this process: it holds only the sessions
   * in `keep` open, and what an earlier webview of this process left open is
   * closed, the queued writes of each first.
   */
  async closeOtherSessions(keep: string[]): Promise<void> {
    const others = ownOpenSessions().filter((id) => !keep.includes(id));
    for (const id of others) await this.closeSession(id);
  }

  /**
   * Sets the run fields of a session (SessionRunFields): `undefined` for a
   * key removes it, a key left out is kept. Written to the session file and
   * its entry in sessions.json. Throws when no session has that id, or when
   * its file is damaged or from a newer build (it is left as is).
   * `changeEntry` changes the entry in the same write.
   */
  setRunFields(
    sessionId: string,
    fields: { [K in keyof SessionRunFields]?: SessionRunFields[K] | undefined },
    changeEntry?: (entry: BaseSessionMetadata) => void,
  ): BaseSessionMetadata {
    const notListed = () =>
      new Error(`Session ${sessionId} is not in the list`);
    if (!isSafeSessionId(sessionId)) throw notListed();
    if (
      !readSessionsList(getSessionsListPath()).some(
        (s) => s.sessionId === sessionId,
      )
    ) {
      throw notListed();
    }
    let current: SessionRunFields;
    let loaded: Session | undefined;
    if (this.log.has(sessionId)) {
      current = this.log.runFields(sessionId) ?? {};
    } else {
      const read = this.loadWithStatus(sessionId, { markOpen: false });
      if (read.damaged || read.newerFormat) {
        throw new Error(
          `Session ${sessionId} could not be changed: its file cannot be changed safely`,
        );
      }
      loaded = read.session;
      current = runFieldsOf(read.session);
    }
    const next = runFieldsOf({ ...current, ...fields });
    this.runFields.set(sessionId, next);
    if (this.log.has(sessionId)) {
      for (const k of SESSION_RUN_FIELDS) {
        if (!(k in fields)) continue;
        this.log.setMeta(sessionId, k, (fields as Record<string, unknown>)[k]);
      }
    } else if (loaded) {
      const base: Record<string, unknown> = { ...loaded };
      for (const k of SESSION_RUN_FIELDS) delete base[k];
      // A `.json` (or one migrated to a log by this save): written whole
      this.save({ ...(base as unknown as Session), ...next });
    }
    let result: BaseSessionMetadata | undefined;
    updateSessionsList((list) => {
      const entry = list.find((s) => s.sessionId === sessionId);
      if (!entry) return list;
      setListRunFields(entry, next);
      changeEntry?.(entry);
      result = { ...entry };
      return list;
    });
    if (!result) throw notListed();
    return result;
  }

  /**
   * The status a window derives for a session it runs
   * (`history/setRunFields`): `status` and `statusAt` are taken, and
   * they are written by `setRunFields`, the path a save takes (the log's
   * queue). A session kept as one `.json` file gets it in the list only: the
   * file would have to be read and written whole at each change of status. Its
   * next save carries the status, and `loadWithStatus` takes a newer one from
   * the list. `background` (SessionBackground, null to remove it) goes to the list
   * only, in the same write. Answers undefined, writing nothing,
   * when no session with that id is listed: a session never saved, deleted
   * or in the trash is not brought back by its status. What was said is kept and
   * written with the session's next save here. Throws for a status core does not
   * know.
   */
  setLiveStatus(
    sessionId: string,
    fields: LiveFields,
    backgroundUpTo?: number,
  ): BaseSessionMetadata | undefined {
    if (!isSafeSessionId(sessionId)) return undefined;
    const clean: { status?: SessionStatus; statusAt?: number } = {};
    if (fields.status !== undefined) {
      if (!(SESSION_STATUSES as readonly unknown[]).includes(fields.status)) {
        throw new Error(
          `"${String(fields.status)}" is not a session status. Use one of: ${SESSION_STATUSES.join(", ")}.`,
        );
      }
      clean.status = fields.status as SessionStatus;
    }
    if (
      typeof fields.statusAt === "number" &&
      Number.isFinite(fields.statusAt)
    ) {
      clean.statusAt = fields.statusAt;
    }
    const mark = backgroundOf(fields.background);
    const listedNow = readSessionsList(getSessionsListPath()).find(
      (s) => s.sessionId === sessionId,
    );
    if (!listedNow) {
      const kept = { ...this.unsaved.get(sessionId), ...clean };
      setBackground(kept, mark, backgroundUpTo);
      if (Object.keys(kept).length > 0) this.unsaved.set(sessionId, kept);
      else this.unsaved.delete(sessionId);
      return undefined;
    }
    this.unsaved.delete(sessionId);
    const changeEntry = (entry: BaseSessionMetadata) =>
      setBackground(entry, mark, backgroundUpTo);
    const hasStatus = Object.keys(clean).length > 0;
    if (!hasStatus && !changeEntry({ ...listedNow })) return listedNow;
    if (hasStatus && this.savesToLog(sessionId)) {
      return this.setRunFields(sessionId, clean, changeEntry);
    }
    let result: BaseSessionMetadata | undefined;
    updateSessionsList((list) => {
      const entry = list.find((s) => s.sessionId === sessionId);
      if (!entry) return list;
      changeEntry(entry);
      if (hasStatus) {
        const listed = runFieldsOf(entry);
        setListRunFields(entry, { ...listed, ...clean });
        this.runFields.set(sessionId, {
          ...listed,
          ...this.runFields.get(sessionId),
          ...clean,
        });
      }
      result = { ...entry };
      return list;
    });
    return result;
  }

  /** Writes what was said of a session before the save that just listed it. */
  private writeUnsaved(sessionId: string): void {
    const kept = this.unsaved.get(sessionId);
    if (!kept) return;
    try {
      this.setLiveStatus(sessionId, kept);
    } catch (error) {
      // The save itself landed: the next change of status is written as any
      console.warn(
        `The status of session ${sessionId} could not be written: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  /** Takes the listed status of a `.json` session when the file's is older. */
  private takeListedStatus(session: Session): void {
    const listed = readSessionsList(getSessionsListPath()).find(
      (s) => s.sessionId === session.sessionId,
    );
    if (
      listed?.status !== undefined &&
      (listed.statusAt ?? 0) > (session.statusAt ?? 0)
    ) {
      session.status = listed.status;
      session.statusAt = listed.statusAt;
    }
  }

  /**
   * Replaces a status left behind by a window that closed or crashed in the
   * middle of a turn (`history/setRunFields` with `onlyLeftOver`). Changes
   * nothing when the listed status does not say that the session goes on, or
   * when another running process has it open and may be running it. Answers
   * the list entry, or undefined when the session is not listed.
   */
  correctLeftOverStatus(
    sessionId: string,
    fields: LiveFields,
  ): BaseSessionMetadata | undefined {
    const entry = readSessionsList(getSessionsListPath()).find(
      (s) => s.sessionId === sessionId,
    );
    const goesOn: readonly (SessionStatus | undefined)[] = [
      "working",
      "needs-you",
      "queued",
      "paused",
    ];
    if (
      !goesOn.includes(entry?.status) ||
      this.runningElsewhere().has(sessionId)
    ) {
      return entry;
    }
    return this.setLiveStatus(sessionId, fields);
  }

  /** The sessions another running process has open and may be running */
  private runningElsewhere() {
    return openSessions({ exceptPid: process.pid, trustOpenSet: true });
  }

  /**
   * The list entries of the sessions named, or of those with a `background` mark
   * of the workspace named, each with whether another running process has it open.
   * One that is not listed is left out.
   */
  lookup(which: { ids: string[] } | { background: string }): SessionLookup[] {
    const found = readSessionsList(getSessionsListPath()).filter((s) =>
      "ids" in which
        ? which.ids.includes(s.sessionId)
        : s.background?.workspace === which.background,
    );
    if (found.length === 0) return [];
    const open = this.runningElsewhere();
    return found.map((entry) => ({
      entry,
      openElsewhere: open.has(entry.sessionId),
    }));
  }

  /**
   * Pins or unpins a session: only the list entry changes. Pinned sessions
   * are shown first. Throws when no session has that id.
   */
  setPinned(
    sessionId: string,
    pinned: boolean,
    now: number = Date.now(),
  ): BaseSessionMetadata {
    let result: BaseSessionMetadata | undefined;
    updateSessionsList((list) => {
      const entry = list.find((s) => s.sessionId === sessionId);
      if (!entry) return list;
      if (pinned) entry.pinned = entry.pinned ?? now;
      else delete entry.pinned;
      result = { ...entry };
      return list;
    });
    if (!result) throw new Error(`Session ${sessionId} is not in the list`);
    return result;
  }

  /**
   * Gives a session the title the person typed (see normalizeSessionTitle),
   * in the session file and the list, without the webview loading it.
   * Throws when the title is empty, when no session has that id, or when
   * the session file is damaged or from a newer build (it is left as is).
   */
  rename(sessionId: string, title: string): BaseSessionMetadata {
    const normalized = normalizeSessionTitle(title);
    if (normalized === undefined) {
      throw new Error("A session title cannot be empty");
    }
    const notListed = () =>
      new Error(`Session ${sessionId} is not in the list`);
    if (!isSafeSessionId(sessionId)) throw notListed();
    const isListed = (): boolean =>
      readSessionsList(getSessionsListPath()).some(
        (s) => s.sessionId === sessionId,
      );
    if (!isListed()) throw notListed();
    const loaded = this.loadWithStatus(sessionId);
    if (loaded.damaged || loaded.newerFormat) {
      throw new Error(
        `Session ${sessionId} could not be renamed: its file cannot be changed safely`,
      );
    }
    if (loaded.session.title !== normalized) {
      // In a log, only the title is written: a window that has the session
      // open and still shows the old title does not write it back
      if (!this.log.setMeta(sessionId, "title", normalized)) {
        this.save({ ...loaded.session, title: normalized });
      }
    }
    // The list entry is set whatever the save wrote (a log save skips the
    // list when nothing it shows changed, and a new-format save may lag)
    let result: BaseSessionMetadata | undefined;
    updateSessionsList((list) => {
      const entry = list.find((s) => s.sessionId === sessionId);
      if (!entry) return list;
      entry.title = normalized;
      result = { ...entry };
      return list;
    });
    if (!result) throw notListed();
    return result;
  }

  /** What is in the trash, newest deletion first (expired ones are removed). */
  listTrash(now?: number): TrashedSession[] {
    return listTrash({ root: getGlobalDirPath(), now });
  }

  /** Removes one trashed session for good. */
  deleteFromTrash(sessionId: string): boolean {
    return deleteFromTrash(sessionId, { root: getGlobalDirPath() });
  }

  /** Removes everything in the trash for good. */
  emptyTrash(): number {
    return emptyTrash({ root: getGlobalDirPath() });
  }

  private lastTrashPurge = 0;

  /** Expired trash goes when the list is read, at most every 10 minutes. */
  private purgeTrashNowAndThen(): void {
    const now = Date.now();
    if (now - this.lastTrashPurge < TRASH_PURGE_EVERY_MS) return;
    this.lastTrashPurge = now;
    try {
      purgeExpiredTrash({ root: getGlobalDirPath(), now });
    } catch {
      // tried again later
    }
  }

  /**
   * Every session and everything in the trash, for good ("Clear chats").
   * Sessions open in another running process (another window, a terminal
   * agent) are kept unless `force`: that process is still writing them.
   * Answers how many were kept.
   */
  clearAll(options: { force?: boolean } = {}): { kept: number } {
    const open = options.force
      ? new Map()
      : openSessions({ exceptPid: process.pid });
    const folder = getSessionsFolderPath();
    const kept = new Set(
      [...open.keys()].filter(
        (id) =>
          isSafeSessionId(id) &&
          (fs.existsSync(getSessionLogFilePath(id)) ||
            fs.existsSync(getSessionFilePath(id))),
      ),
    );
    this.log.dropAll();
    this.unsaved.clear();
    if (kept.size === 0) {
      fs.rmSync(folder, { recursive: true, force: true });
    } else {
      for (const name of fs.readdirSync(folder)) {
        const id = name.replace(/\.(jsonl?|jsonl\.lock)$/, "");
        if (
          kept.has(id) ||
          name === "sessions.json" ||
          name.endsWith(".lock")
        ) {
          continue;
        }
        fs.rmSync(path.join(folder, name), { recursive: true, force: true });
      }
      updateSessionsList((list) => list.filter((s) => kept.has(s.sessionId)));
      console.warn(
        `${kept.size} session(s) open in another window or terminal were kept.`,
      );
    }
    emptyTrash({ root: getGlobalDirPath() });
    return { kept: kept.size };
  }

  /**
   * The session, or an empty one under the same id when there is no file or
   * the file is damaged. A damaged file is moved aside first, so a later
   * save under this id replaces nothing. Throws when the file cannot be
   * read, or is damaged and cannot be moved aside. Use `loadWithStatus` to tell the person about it.
   */
  load(sessionId: string): Session {
    const result = this.loadWithStatus(sessionId);
    if (result.damaged) console.warn(damagedSessionNotice(result.damaged));
    return result.session;
  }

  /**
   * `markOpen: false` reads the session without recording it as open in
   * this process (core changing a field, not a window showing it).
   */
  loadWithStatus(
    sessionId: string,
    options: { markOpen?: boolean } = {},
  ): SessionLoadResult {
    const logFile = getSessionLogFilePath(sessionId);
    const overlay = this.log.overlay(sessionId);
    const useLogFile = !!overlay || fs.existsSync(logFile);
    const sessionFile = useLogFile ? logFile : getSessionFilePath(sessionId);
    const empty: Session = {
      history: [],
      title: NEW_SESSION_TITLE,
      workspaceDirectory: "",
      sessionId: sessionId,
    };
    let read: ReturnType<typeof readSessionFile>;
    if (overlay && !fs.existsSync(logFile)) {
      // Its first write (a new or migrated session) is still queued
      const parsed = parseSessionLog("", logFile, overlay);
      read = "session" in parsed ? parsed : undefined;
    } else {
      read = readSessionFile(sessionFile, overlay);
    }
    if (!read) {
      console.log(
        `Error loading session: Session file ${sessionFile} does not exist`,
      );
      return { session: empty };
    }
    if ("damaged" in read) return { session: empty, damaged: read.damaged };
    if ("newerFormat" in read) {
      this.readOnlySessions.add(sessionId);
      return { session: empty, newerFormat: read.newerFormat };
    }
    read.session.sessionId = sessionId;
    // What the session file holds that nothing reads back (slimHistory.ts) is
    // not kept in memory either: a file saved before it was dropped is slimmed
    // as it is loaded
    read.session.history = slimHistory(read.session.history);
    if (!useLogFile) this.takeListedStatus(read.session);
    // A cleanup run in another process leaves an open session alone
    if (options.markOpen !== false) markSessionOpen(sessionId);
    this.runFields.set(sessionId, runFieldsOf(read.session));
    if (read.log && !overlay) {
      this.continueLog(sessionId, logFile, read.log, read.session.history);
    }
    return { session: read.session };
  }

  /**
   * Opens a session for the chat. A large log that already has a compaction
   * checkpoint is returned from that checkpoint, with earlier turns left as
   * stubs. The log is still adopted from the full decode, so a later save
   * cannot drop the prefix. `history/load` still returns the whole session.
   */
  loadOpen(sessionId: string): {
    session: Session;
    rev: string | null;
    from: number;
  } {
    const loaded = this.loadWithStatus(sessionId);
    const partial = partialHistoryForOpen(loaded.session.history);
    return {
      session: { ...loaded.session, history: partial.history },
      rev: this.log.currentRev(sessionId) ?? null,
      from: partial.from,
    };
  }

  /** Replaces unloaded stubs with the turns still on disk. */
  private fillUnloaded(session: Session): Session {
    if (!historyHasUnloaded(session.history)) return session;
    const disk = this.loadWithStatus(session.sessionId, { markOpen: false })
      .session.history;
    return {
      ...session,
      history: session.history.map((item, i) =>
        item.historyUnloaded && disk[i] ? disk[i] : item,
      ),
    };
  }

  /**
   * Items `[from, to)` of a session. A `.jsonl` is replayed for its item
   * index and only that range is decoded. Does not adopt the log or mark
   * the session open: `history/load` still returns the full session.
   */
  loadRange(
    sessionId: string,
    from: unknown,
    to: unknown,
  ): SessionHistoryRange {
    const empty: SessionHistoryRange = {
      sessionId,
      from: 0,
      to: 0,
      length: 0,
      items: [],
      checkpoints: [],
    };
    const logFile = getSessionLogFilePath(sessionId);
    const overlay = this.log.overlay(this.log.resolve(sessionId));
    const useLogFile = !!overlay || fs.existsSync(logFile);
    try {
      if (useLogFile) {
        let raw = "";
        if (!(overlay && !fs.existsSync(logFile))) {
          if (!fs.existsSync(logFile)) return empty;
          raw = fs.readFileSync(logFile, "utf8");
        }
        const replay = replayWithOverlay(raw, overlay);
        if ("reason" in replay) return empty;
        const range = clampRange(from, to, replay.items.length);
        const stats = { missing: new Set<string>() };
        const items = decodeReplayRange(
          replay,
          blobReader(blobDirOfLog(logFile), overlay?.blobs),
          range.from,
          range.to,
          stats,
        );
        return {
          sessionId,
          from: range.from,
          to: range.to,
          length: replay.items.length,
          items,
          checkpoints: replay.checkpoints ?? checkpointsOfHistory(items),
        };
      }
      const read = readSessionFile(getSessionFilePath(sessionId));
      if (!read || !("session" in read)) return empty;
      return sliceHistoryRange(sessionId, read.session.history ?? [], from, to);
    } catch {
      return empty;
    }
  }

  /**
   * After reading a `.jsonl`: let saves append to it. That holds with the
   * log turned off too (the CLI): a session read from a log stays a log, so
   * the IDE window that has it open keeps its turns and blobs. A last line
   * cut short is left in the file: it may be another process's write in
   * progress, and the next append starts on a line of its own. `history` is
   * what the read already decoded, so the log is not decoded a second time.
   */
  private continueLog(
    sessionId: string,
    file: string,
    log: SessionLogRead,
    history: Session["history"],
  ): void {
    const { replay } = log;
    if (log.missingBlobs) {
      console.warn(
        `Session ${sessionId}: ${log.missingBlobs} stored output(s) are missing and were replaced by a marker.`,
      );
    }
    if (this.log.adopt(sessionId, replay, history, log.ino) !== undefined) {
      flushOnExit(this.log);
    }
  }

  /**
   * Whether saves of this session go to its `.jsonl` log: the log is on, or
   * this process read the session from a log, or there is a log of it (this
   * process did not read it; its save is compared with the file, never
   * written over it).
   */
  private savesToLog(sessionId: string): boolean {
    if (this.log.isJsonFallback(sessionId)) return false;
    return (
      this.useLog ||
      this.log.has(this.log.resolve(sessionId)) ||
      fs.existsSync(getSessionLogFilePath(sessionId))
    );
  }

  /**
   * Summaries the file (and this process's queued writes) already hold,
   * without decoding every item. `load` would take over a write another
   * window just appended, and the next delta would then ask for the whole
   * session instead of saving this window's turns as a copy.
   */
  private readSavedSummaries(
    sessionId: string,
  ): (ItemSummary | undefined)[] | undefined {
    const resolved = this.log.resolve(sessionId);
    const overlay = this.log.overlay(resolved);
    if (
      this.log.has(resolved) &&
      (overlay || this.log.diskUnchanged(resolved))
    ) {
      const held = this.log.summaries(resolved);
      if (held) return held;
    }
    const logFile = getSessionLogFilePath(sessionId);
    const useLogFile = !!overlay || fs.existsSync(logFile);
    try {
      if (useLogFile) {
        let raw = "";
        if (overlay && !fs.existsSync(logFile)) {
          raw = "";
        } else if (fs.existsSync(logFile)) {
          raw = fs.readFileSync(logFile, "utf8");
        } else {
          return undefined;
        }
        const replay = replayWithOverlay(raw, overlay);
        if ("reason" in replay) return undefined;
        return summariesOfEncodedItems(
          replay.items,
          blobReader(blobDirOfLog(logFile), overlay?.blobs),
        );
      }
      const file = getSessionFilePath(sessionId);
      if (!fs.existsSync(file)) return undefined;
      const parsed = parseSessionText(
        stripPromptsFromSessionBytes(fs.readFileSync(file)).toString("utf8"),
      );
      if (!("session" in parsed) || !Array.isArray(parsed.session.history)) {
        return undefined;
      }
      return summariesOfDecodedItems(parsed.session.history);
    } catch {
      return undefined;
    }
  }

  /**
   * A stale client save must not strip a summary the file already holds for
   * the same item, when the client history is at least as long.
   */
  private keepDiskSummaries(session: Session): Session {
    const held = this.readSavedSummaries(session.sessionId);
    if (!held?.length || session.history.length < held.length) {
      return session;
    }
    let changed = false;
    const history = session.history.map((item, i) => {
      const summary = held[i];
      if (summary?.conversationSummary && !item.conversationSummary) {
        changed = true;
        return {
          ...item,
          conversationSummary: summary.conversationSummary,
          ...(summary.conversationSummaryHistoryLength !== undefined && {
            conversationSummaryHistoryLength:
              summary.conversationSummaryHistoryLength,
          }),
        };
      }
      return item;
    });
    return changed ? { ...session, history } : session;
  }

  private keepDiskSummariesOnDelta(delta: SessionDelta): SessionDelta {
    const held = this.readSavedSummaries(delta.sessionId);
    if (!held?.length || delta.length < held.length) {
      return delta;
    }
    let changed = false;
    const items = delta.items.map(({ index, item }) => {
      const summary = held[index];
      if (summary?.conversationSummary && !item.conversationSummary) {
        changed = true;
        return {
          index,
          item: {
            ...item,
            conversationSummary: summary.conversationSummary,
            ...(summary.conversationSummaryHistoryLength !== undefined && {
              conversationSummaryHistoryLength:
                summary.conversationSummaryHistoryLength,
            }),
          },
        };
      }
      return { index, item };
    });
    return changed ? { ...delta, items } : delta;
  }

  /**
   * Removes a saved summary so the next client save is not given it back.
   */
  deleteConversationSummary(sessionId: string, index: number): void {
    const session = this.load(sessionId);
    const item = session.history[index];
    if (!item?.conversationSummary) return;
    const history = session.history.map((entry, i) => {
      if (i !== index) return entry;
      const {
        conversationSummary: _summary,
        conversationSummaryHistoryLength: _length,
        ...rest
      } = entry;
      return rest;
    });
    this.skipKeepSummaries = true;
    try {
      this.save({ ...session, history });
    } finally {
      this.skipKeepSummaries = false;
    }
  }

  /**
   * Saves the whole session. With the session log on, only what changed
   * since the last save in this process is appended (a `.json` is migrated
   * on its first save); with it off, the `.json` is rewritten (and a `.jsonl`
   * of the same session is replaced by it). Answers the revision a
   * `saveDelta` can continue from, or null when deltas cannot be used.
   */
  save(full: Session): SessionSaveResult & { fileBytes?: number } {
    if (this.readOnlySessions.has(full.sessionId)) {
      return { rev: null, refused: true };
    }
    full = this.fillUnloaded(full);
    if (!this.skipKeepSummaries) full = this.keepDiskSummaries(full);
    // The run fields the client sent; those it left out are kept as they
    // were (SessionRunFields), not removed
    const sent = runFieldsOf(full);
    const kept = { ...this.runFields.get(full.sessionId), ...sent };
    // No prompt is written: each repeats the conversation before it, so
    // keeping them made the file grow with the square of its length. Nor is
    // what nothing reads back (slimHistory.ts)
    const session = {
      ...full,
      ...kept,
      history: slimHistory(withoutPrompts(full.history)),
    };
    if (this.savesToLog(session.sessionId)) {
      flushOnExit(this.log);
      const started = Date.now();
      const result = this.log.saveFull(session);
      // A client behind a file another window wrote (rev null) is saved too
      const savedAs = this.log.resolve(session.sessionId);
      if (result.rev !== null || this.log.has(savedAs)) {
        const fileBytes = this.afterLogSave(savedAs, started);
        this.updateListEntry(savedAs, {
          title: this.log.title(savedAs) ?? session.title,
          workspaceDirectory: session.workspaceDirectory,
          messageCount: this.log.messageCount(savedAs),
          fileBytes,
        });
        // What the log holds: another window's value wins over a stale one
        const held = this.log.runFields(savedAs) ?? kept;
        this.runFields.set(savedAs, held);
        if (Object.keys(sent).length > 0) this.listRunFields(savedAs, held);
        this.writeUnsaved(session.sessionId);
        return { ...result, fileBytes };
      }
    }
    this.runFields.set(session.sessionId, kept);
    const fileBytes = this.saveJson(session);
    if (Object.keys(sent).length > 0) {
      this.listRunFields(session.sessionId, kept);
    }
    this.writeUnsaved(session.sessionId);
    return { rev: null, fileBytes };
  }

  /** The run fields of the session's entry in sessions.json, when they differ. */
  private listRunFields(sessionId: string, fields: SessionRunFields): void {
    const listed = readSessionsList(getSessionsListPath()).find(
      (s) => s.sessionId === sessionId,
    );
    if (!listed || !setListRunFields({ ...listed }, fields)) return;
    updateSessionsList((list) => {
      const entry = list.find((s) => s.sessionId === sessionId);
      if (entry) setListRunFields(entry, fields);
      return list;
    });
  }

  /**
   * Saves the items and fields the webview changed since its last save.
   * Answers needFull when this process cannot apply it (the log is off, it
   * restarted, another save came in between, or the file changed under it):
   * the webview then sends the whole session with `save`.
   */
  saveDelta(delta: SessionDelta): SessionSaveResult & { fileBytes?: number } {
    if (this.readOnlySessions.has(delta.sessionId)) {
      return { rev: null, refused: true };
    }
    if (!this.useLog && !this.log.has(this.log.resolve(delta.sessionId))) {
      return { rev: null, needFull: true };
    }
    if (!this.skipKeepSummaries) delta = this.keepDiskSummariesOnDelta(delta);
    const started = Date.now();
    const result = this.log.saveDelta({
      ...delta,
      items: delta.items.map(({ index, item }) => ({
        index,
        item: slimItem(withoutPrompts([item])[0]),
      })),
    });
    if ("needFull" in result && result.needFull) return result;
    const savedAs = this.log.resolve(delta.sessionId);
    const before = this.log.listEntry(savedAs);
    const fileBytes = this.afterLogSave(savedAs, started);
    this.updateListEntry(savedAs, {
      title: this.log.title(savedAs) ?? before?.title ?? "",
      workspaceDirectory:
        delta.meta.workspaceDirectory ?? before?.workspaceDirectory ?? "",
      messageCount: this.log.messageCount(savedAs),
      fileBytes,
    });
    const sentRun =
      Object.keys(runFieldsOf(delta.meta)).length > 0 ||
      (delta.unset ?? []).some((k) =>
        (SESSION_RUN_FIELDS as readonly string[]).includes(k),
      );
    const held = this.log.runFields(savedAs);
    if (held) {
      this.runFields.set(savedAs, held);
      if (sentRun) this.listRunFields(savedAs, held);
    }
    this.writeUnsaved(delta.sessionId);
    return { ...result, fileBytes };
  }

  /**
   * After a save to the log: the session's size on disk (the log plus the
   * blobs it refers to), checked against the session budget as a `.json`
   * save is.
   */
  private afterLogSave(sessionId: string, started: number): number {
    const elapsed = Date.now() - started;
    // Every save to the log, the webview's mid-turn checkpoints included,
    // records the session as open, so a cleanup run elsewhere leaves it alone
    markSessionOpen(sessionId);
    const sizes = this.log.sessionBytes(sessionId);
    const fileBytes = sizes ? sizes.logBytes + sizes.blobBytes : 0;
    this.warnIfLarge(sessionId, fileBytes, elapsed, "log");
    return fileBytes;
  }

  /**
   * sessions.json, rewritten only when what it shows of the session changed:
   * the size counts when it moved by a tenth or crossed the session budget,
   * so a save that adds a few lines does not rewrite the list.
   */
  private updateListEntry(
    sessionId: string,
    entry: {
      title: string;
      workspaceDirectory: string;
      messageCount: number;
      fileBytes: number;
    },
  ): void {
    const last = this.log.listEntry(sessionId);
    if (
      last &&
      last.title === entry.title &&
      last.workspaceDirectory === entry.workspaceDirectory &&
      last.messageCount === entry.messageCount &&
      !sizeMoved(last.fileBytes, entry.fileBytes, this.budgetBytes)
    ) {
      return;
    }
    // The title is written only when this process changed it: one it still
    // shows from before a rename in another window does not undo that rename
    writeSessionsListEntry(sessionId, {
      ...entry,
      storage: "log",
      keepTitle: !!last && last.title === entry.title,
    });
    this.log.setListed(sessionId, entry);
  }

  /** Writes the session as `.json`; answers the bytes written. */
  private saveJson(session: Session): number {
    // The key order of the file is fixed by orderSession: id at the top,
    // history next, etc.
    const started = Date.now();
    const contents = serializeSession(session);
    const fileBytes = Buffer.byteLength(contents, "utf8");
    writeAtomic(getSessionFilePath(session.sessionId), contents);
    const elapsed = Date.now() - started;

    markSessionOpen(session.sessionId);
    this.warnIfLarge(session.sessionId, fileBytes, elapsed);

    // A .jsonl of the session is never removed here: a session that has
    // one is saved to it (savesToLog), and another process may be writing it

    const messageCount = session.history.filter(
      (item) => item.message.role === "assistant",
    ).length;
    writeSessionsListEntry(session.sessionId, {
      title: session.title,
      workspaceDirectory: session.workspaceDirectory,
      messageCount,
      fileBytes,
      storage: "json",
    });
    return fileBytes;
  }

  /** Logged once per session and process: every save of a large session would repeat it. */
  private warnIfLarge(
    sessionId: string,
    fileBytes: number,
    elapsed: number,
    storage: SessionStorage = "json",
  ): void {
    if (
      isOverSessionBudget(fileBytes, this.budgetBytes) &&
      !this.warnedOverBudget.has(sessionId)
    ) {
      this.warnedOverBudget.add(sessionId);
      console.warn(
        sessionBudgetWarning(sessionId, fileBytes, this.budgetBytes, storage),
      );
    }
    if (elapsed >= SLOW_SESSION_SAVE_MS) {
      console.warn(
        `Saving session ${sessionId} took ${elapsed} ms (${formatFileSize(fileBytes)})`,
      );
    }
  }

  /**
   * Fills in `fileBytes` for listed sessions saved before it was recorded,
   * from the file itself. Call it on a page of the list, not all of it.
   */
  withFileSizes(sessions: BaseSessionMetadata[]): BaseSessionMetadata[] {
    return sessions.map((session) => {
      if (session.fileBytes !== undefined) return session;
      try {
        const id = session.sessionId;
        const logFile = getSessionLogFilePath(id);
        if (fs.existsSync(logFile)) {
          // A log session: the log plus its stored outputs, as a save reports
          const fileBytes =
            fs.statSync(logFile).size +
            folderBytes(getSessionBlobFolderPath(id));
          return { ...session, fileBytes, storage: "log" as const };
        }
        const { size } = fs.statSync(getSessionFilePath(id));
        return { ...session, fileBytes: size, storage: "json" as const };
      } catch {
        return session;
      }
    });
  }
}

function writeSessionsListEntry(
  sessionId: string,
  entry: {
    title: string;
    workspaceDirectory: string;
    messageCount: number;
    fileBytes?: number;
    storage?: SessionStorage;
    /** Leave the listed title as it is (a new entry still gets `title`). */
    keepTitle?: boolean;
  },
): void {
  updateSessionsList((sessionsList) => {
    let found = false;
    for (const sessionMetadata of sessionsList) {
      if (sessionMetadata.sessionId === sessionId) {
        if (!entry.keepTitle) sessionMetadata.title = entry.title;
        sessionMetadata.workspaceDirectory = entry.workspaceDirectory;
        sessionMetadata.messageCount = entry.messageCount;
        if (entry.fileBytes !== undefined) {
          sessionMetadata.fileBytes = entry.fileBytes;
        }
        if (entry.storage !== undefined) {
          sessionMetadata.storage = entry.storage;
        }
        found = true;
        break;
      }
    }
    if (!found) {
      sessionsList.push({
        sessionId,
        title: entry.title,
        dateCreated: String(Date.now()),
        workspaceDirectory: entry.workspaceDirectory,
        messageCount: entry.messageCount,
        ...(entry.fileBytes !== undefined && { fileBytes: entry.fileBytes }),
        ...(entry.storage !== undefined && { storage: entry.storage }),
      });
    }
    return sessionsList;
  });
}

/** Whether the listed size moved enough to rewrite sessions.json for it. */
function sizeMoved(
  listed: number | undefined,
  now: number,
  budget: number,
): boolean {
  if (listed === undefined) return true;
  if (
    isOverSessionBudget(listed, budget) !== isOverSessionBudget(now, budget)
  ) {
    return true;
  }
  return Math.abs(now - listed) * 10 >= listed;
}

/** Bytes of the files directly in `dir` (a blob folder has no subfolders). */
function folderBytes(dir: string): number {
  let bytes = 0;
  let names: string[];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return 0;
  }
  for (const name of names) {
    try {
      const st = fs.statSync(path.join(dir, name));
      if (st.isFile()) bytes += st.size;
    } catch {
      // removed meanwhile
    }
  }
  return bytes;
}

const historyManager = new HistoryManager();

export default historyManager;
