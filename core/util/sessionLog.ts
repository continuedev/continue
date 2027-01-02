/**
 * Append-only session log (STOR6), with large strings as blobs (STOR7).
 *
 * `sessions/<id>.jsonl` holds one JSON value per line:
 *
 *   {"t":"header","format":"continuous-session","v":1,"sessionId":"..."}
 *   {"t":"meta","k":"title","v":"..."}        a session field set
 *   {"t":"meta","k":"loop","d":1}             a session field removed
 *   {"t":"item","i":3,"v":{...}}              history[3] appended or replaced
 *   {"t":"trunc","n":5}                       history cut to 5 items
 *
 * Reading replays the lines in order. A snapshot is the same lines for the
 * current state only (header, one meta line per field, one item line per
 * item); it is what a new session and a migrated `.json` start with, and what
 * compaction rewrites the log to when it is COMPACT_RATIO times the live size.
 *
 * Crash safety: a write appends whole lines, and a snapshot is written to a
 * temp file and renamed. A last line cut short by a crash has no newline and
 * is ignored on load; the file is not changed by a reader (the line may be
 * another process's write in progress). The next append, holding the lock,
 * starts on a line of its own. A line that does not parse in the middle is
 * skipped and counted.
 *
 * Several processes (IDE windows, the CLI) may write one session: each write
 * holds `<id>.jsonl.lock` for its few milliseconds and never writes over a
 * file another process changed (see SessionLogWriter).
 *
 * Writes are off the caller's path: `SessionLogWriter.save*` encode the
 * change and queue it; one asynchronous write per session runs at a time,
 * and changes queued meanwhile are coalesced (the newest line per item or
 * field wins). A load in the same process sees queued changes.
 *
 * Node only.
 */
import { createHash, randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";

import type {
  ChatHistoryItem,
  Session,
  SessionDelta,
  SessionSaveResult,
} from "../index.js";

export type { SessionDelta, SessionSaveResult };

import { sleepSync, withFileLock, withFileLockSync } from "./fileLock.js";
import {
  blobRefs,
  type BlobSink,
  decodeItem,
  type DecodeStats,
  encodeItem,
  type EncodeContext,
  rememberToolOutputs,
} from "./sessionBlobs.js";
import {
  refreshReplayCheckpoints,
  summariesOfDecodedItems,
  summaryOfDecodedItem,
  summaryOfEncodedItem,
  type CompactionCheckpoint,
  type ItemSummary,
} from "./sessionRange.js";
import { slimItem } from "./slimHistory.js";

/** True when a save asked for the whole session instead of applying a delta. */
export function saveNeedsFull(result: SessionSaveResult): boolean {
  return "needFull" in result && result.needFull === true;
}

export const SESSION_LOG_FORMAT = "continuous-session";
export const SESSION_LOG_VERSION = 1;
/** Compact when the log is this many times the size of a snapshot. */
export const COMPACT_RATIO = 2;
/** ... and at least this big, so short sessions never compact. */
export const COMPACT_MIN_BYTES = 256 * 1024;
export { SESSION_LOG_STORAGE_DEFAULT } from "./constants.js";

type MetaKey = Exclude<keyof Session, "history" | "sessionId">;

/** The order fields are written in, as `HistoryManager.save` always has. */
export const SESSION_META_ORDER: MetaKey[] = [
  "title",
  "workspaceDirectory",
  "mode",
  "chatModelTitle",
  "usage",
  "promptCache",
  "checkpoints",
  "taskPlan",
  "planFile",
  "queuedMessages",
  "loop",
  "loopRequested",
  "forkedFrom",
  "idgafAreas",
  "environment",
  "requestFailures",
  "status",
  "statusAt",
  "parent",
  "agent",
  "workspace",
];

/**
 * The fields that say how a session runs (SessionRunFields in index.d.ts).
 * Core sets them; a client's whole save that leaves one out keeps it, where
 * any other field left out is removed. An older build that reads a log with
 * them does not know them: its next whole save of the session removes them.
 */
export const SESSION_RUN_FIELDS = [
  "status",
  "statusAt",
  "parent",
  "agent",
  "workspace",
] as const satisfies readonly MetaKey[];

export type SessionRunFieldKey = (typeof SESSION_RUN_FIELDS)[number];

const RUN_FIELD_SET: ReadonlySet<string> = new Set(SESSION_RUN_FIELDS);

/** True for a field a save keeps when the client leaves it out. */
export function isSessionRunField(key: string): key is SessionRunFieldKey {
  return RUN_FIELD_SET.has(key);
}

/**
 * The run fields a copy of a session does not take over: it was not started
 * by the original's parent, has not done anything yet, and must not write to
 * the original's worktree. The agent stays: like the mode, it picks the
 * system prompt and the tools, so a copy keeps its prompt cache.
 */
export const RUN_FIELDS_NOT_COPIED: readonly SessionRunFieldKey[] = [
  "status",
  "statusAt",
  "parent",
  "workspace",
];

/**
 * The fields of `session` that are saved, in the saved order. Empty lists
 * and unset flags are left out, as the JSON format always did.
 */
export function orderSessionForSave(session: Session): Session {
  const ordered: Session = {
    sessionId: session.sessionId,
    title: session.title,
    workspaceDirectory: session.workspaceDirectory,
    history: session.history,
  };
  if (session.mode) ordered.mode = session.mode;
  if (session.chatModelTitle !== undefined) {
    ordered.chatModelTitle = session.chatModelTitle;
  }
  if (session.usage !== undefined) ordered.usage = session.usage;
  if (session.promptCache !== undefined) {
    ordered.promptCache = session.promptCache;
  }
  if (session.checkpoints?.length) ordered.checkpoints = session.checkpoints;
  if (session.taskPlan?.items.length) ordered.taskPlan = session.taskPlan;
  if (session.planFile) ordered.planFile = session.planFile;
  if (session.queuedMessages?.length) {
    ordered.queuedMessages = session.queuedMessages;
  }
  if (session.loop) ordered.loop = session.loop;
  if (session.loopRequested) ordered.loopRequested = true;
  if (session.forkedFrom) ordered.forkedFrom = session.forkedFrom;
  if (session.idgafAreas?.length) ordered.idgafAreas = session.idgafAreas;
  // The environment snapshot and its texts (core/util/environmentSession.ts):
  // a resumed session sends the bytes it started with
  if (session.environment) ordered.environment = session.environment;
  if (session.requestFailures?.length) {
    ordered.requestFailures = session.requestFailures;
  }
  if (session.status !== undefined) ordered.status = session.status;
  if (session.statusAt !== undefined) ordered.statusAt = session.statusAt;
  if (session.parent !== undefined) ordered.parent = session.parent;
  if (session.agent !== undefined) ordered.agent = session.agent;
  if (session.workspace !== undefined) ordered.workspace = session.workspace;
  return ordered;
}

/** The saved meta fields of `session`, unset ones absent. */
function metaOf(session: Session): Map<string, unknown> {
  const ordered = orderSessionForSave(session) as unknown as Record<
    string,
    unknown
  >;
  const meta = new Map<string, unknown>();
  for (const k of SESSION_META_ORDER) {
    if (k in ordered && ordered[k] !== undefined) meta.set(k, ordered[k]);
  }
  return meta;
}

// ---------------------------------------------------------------- reading

export interface ReplayResult {
  sessionId: string;
  meta: Map<string, unknown>;
  /** Items as stored (blob references not read). */
  items: unknown[];
  /** Byte length of each item's newest line. */
  itemBytes: number[];
  /**
   * Byte offset of each item's newest line in the replayed text. A range
   * load can seek to an item without decoding the ones around it.
   */
  itemOffsets: number[];
  /**
   * Items that currently hold a `conversationSummary`: compaction
   * checkpoints. Original turns stay in the log.
   */
  checkpoints: CompactionCheckpoint[];
  metaBytes: Map<string, number>;
  headerBytes: number;
  /** Bytes of whole lines read: where the next append goes. */
  validBytes: number;
  /** A last line without a newline was ignored. */
  torn: boolean;
  /** Lines in the middle that did not parse and were skipped. */
  badLines: number;
}

/** Why a log cannot be used, without quoting it. */
export type ReplayFailure = {
  reason: string;
  /** Set when the file is a newer format than this build reads: not damaged. */
  newerFormat?: number;
};

/** Replays `text`; `base` continues from an earlier replay of the same log. */
export function replaySessionLog(
  text: string,
  base?: ReplayResult,
): ReplayResult | ReplayFailure {
  if (!base && text.trim() === "") return { reason: "the file is empty" };
  const r: ReplayResult = base ?? {
    sessionId: "",
    meta: new Map(),
    items: [],
    itemBytes: [],
    itemOffsets: [],
    checkpoints: [],
    metaBytes: new Map(),
    headerBytes: 0,
    validBytes: 0,
    torn: false,
    badLines: 0,
  };
  if (!r.itemOffsets) r.itemOffsets = r.items.map(() => 0);
  if (!r.checkpoints) r.checkpoints = [];
  let start = 0;
  let first = !base;
  while (start < text.length) {
    const nl = text.indexOf("\n", start);
    if (nl === -1) {
      r.torn = true;
      break;
    }
    const line = text.slice(start, nl);
    const bytes = Buffer.byteLength(line, "utf8") + 1;
    const lineStart = r.validBytes;
    start = nl + 1;
    r.validBytes += bytes;
    if (line.trim() === "") continue;
    let rec: any;
    try {
      rec = JSON.parse(line);
    } catch {
      if (first) return { reason: "its first line is not a session header" };
      r.badLines++;
      continue;
    }
    if (first) {
      if (rec?.t !== "header" || rec.format !== SESSION_LOG_FORMAT) {
        return { reason: "its first line is not a session header" };
      }
      if (typeof rec.v !== "number" || rec.v > SESSION_LOG_VERSION) {
        return {
          reason: `it is a newer session format (${String(rec.v)})`,
          ...(typeof rec.v === "number" ? { newerFormat: rec.v } : {}),
        };
      }
      r.sessionId = String(rec.sessionId ?? "");
      r.headerBytes = bytes;
      first = false;
      continue;
    }
    switch (rec?.t) {
      case "meta":
        if (typeof rec.k !== "string") break;
        if (rec.d) {
          r.meta.delete(rec.k);
          r.metaBytes.delete(rec.k);
        } else {
          r.meta.set(rec.k, rec.v);
          r.metaBytes.set(rec.k, bytes);
        }
        break;
      case "item":
        if (!Number.isInteger(rec.i) || rec.i < 0 || rec.i > r.items.length) {
          r.badLines++;
          break;
        }
        r.items[rec.i] = rec.v;
        r.itemBytes[rec.i] = bytes;
        r.itemOffsets[rec.i] = lineStart;
        break;
      case "trunc":
        if (Number.isInteger(rec.n) && rec.n >= 0 && rec.n < r.items.length) {
          r.items.length = rec.n;
          r.itemBytes.length = rec.n;
          r.itemOffsets.length = rec.n;
        }
        break;
      case "header":
        // A snapshot written after an append (should not happen): ignore
        break;
      default:
        r.badLines++;
    }
  }
  if (first) return { reason: "its first line is not a session header" };
  refreshReplayCheckpoints(r);
  return r;
}

/** The session a replay describes, blob references read through `readBlob`. */
export function sessionFromReplay(
  r: ReplayResult,
  readBlob: (hash: string) => string | undefined,
  stats: DecodeStats = { missing: new Set() },
): Session {
  const raw: Record<string, unknown> = {
    sessionId: r.sessionId,
    title: "",
    workspaceDirectory: "",
    history: r.items.map((item) => decodeItem(item, readBlob, stats)),
  };
  for (const k of SESSION_META_ORDER) {
    if (r.meta.has(k)) raw[k] = decodeItem(r.meta.get(k), readBlob, stats);
  }
  return orderSessionForSave(raw as unknown as Session);
}

/** Reads blobs from a session's blob folder, each file at most once. */
export function blobReader(
  dir: string,
  overlay?: Map<string, string>,
): (hash: string) => string | undefined {
  const cache = new Map<string, string | undefined>();
  return (hash) => {
    if (!/^[0-9a-f]{64}$/.test(hash)) return undefined;
    const pending = overlay?.get(hash);
    if (pending !== undefined) return pending;
    if (cache.has(hash)) return cache.get(hash);
    let text: string | undefined;
    try {
      text = fs.readFileSync(path.join(dir, hash), "utf8");
    } catch {
      text = undefined;
    }
    cache.set(hash, text);
    return text;
  };
}

// ---------------------------------------------------------------- writing

function line(rec: unknown): string {
  return `${JSON.stringify(rec)}\n`;
}

function headerLine(sessionId: string): string {
  return line({
    t: "header",
    format: SESSION_LOG_FORMAT,
    v: SESSION_LOG_VERSION,
    sessionId,
  });
}

/**
 * An item is compared as the session keeps it (slimHistory.ts). A line
 * written before finished calls lost their tool definition equals the same
 * item without it, so a file with such lines is not taken for another
 * conversation when it is read again beside a window that loaded it slim.
 */
function itemHash(item: unknown): string {
  return createHash("sha1")
    .update(JSON.stringify(slimItem(item as ChatHistoryItem)))
    .digest("hex");
}

function roleOf(item: unknown): string {
  return String((item as any)?.message?.role ?? "");
}

let revCounter = 0;
const PROCESS_TOKEN = createHash("sha1")
  .update(`${process.pid}:${Date.now()}:${Math.random()}`)
  .digest("hex")
  .slice(0, 8);

function nextRev(): string {
  return `${PROCESS_TOKEN}.${++revCounter}`;
}

export interface SessionListEntry {
  title: string;
  workspaceDirectory: string;
  messageCount: number;
  /** The log plus its blobs, as last written to sessions.json. */
  fileBytes?: number;
}

/** Counters for tests and for the write-cost measurement. */
export interface SessionLogStats {
  appends: number;
  snapshots: number;
  compactions: number;
  bytesWritten: number;
  blobBytesWritten: number;
  blobsWritten: number;
}

type Snapshot = {
  kind: "snapshot";
  /** The lines of the new file. */
  text: string;
  /** The legacy `.json` this snapshot replaces once it reads back the same. */
  migrateFrom?: string;
  /** The session as the snapshot must read back, for the migration check. */
  expect?: Session;
  /** Item hashes and field values of the snapshot: the file once written. */
  hashes: (string | undefined)[];
  meta: Map<string, string>;
};

/**
 * What identifies the file as this process last left it. Every writer
 * appends under the session's lock, and compaction replaces the file
 * (a new inode), so a file that still has this size, inode and time was not
 * written by anyone else. `mtimeMs` -1 never matches: the file is checked.
 */
interface DiskMark {
  size: number;
  ino: number;
  mtimeMs: number;
}

function markOf(st: fs.Stats): DiskMark {
  return { size: st.size, ino: st.ino, mtimeMs: st.mtimeMs };
}

function sameMark(mark: DiskMark | undefined, st: fs.Stats): boolean {
  return (
    !!mark &&
    mark.size === st.size &&
    mark.ino === st.ino &&
    mark.mtimeMs === st.mtimeMs
  );
}

/** True when `a` is `b` or the start of it. */
function isPrefix(
  a: readonly (string | undefined)[],
  b: readonly (string | undefined)[],
): boolean {
  if (a.length > b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/** The title of the copy a window's diverged turns are saved as. */
export function copyTitle(title: string): string {
  return title.endsWith(" (copy)") ? title : `${title} (copy)`;
}

/**
 * Another process changed a session's turns while this one had turns of its
 * own to save: this process's version was saved as a new session.
 */
export interface SessionDivergedEvent {
  /** The session the other process changed; left as that process wrote it. */
  sessionId: string;
  /** The new session holding this process's version. */
  copyId: string;
  copyTitle: string;
  workspaceDirectory: string;
  messageCount: number;
}

/** The session file read in one go, with the stat of what was read. */
function readWholeSync(file: string): { buf: Buffer; st: fs.Stats } {
  const fd = fs.openSync(file, "r");
  try {
    const st = fs.fstatSync(fd);
    const buf = Buffer.alloc(st.size);
    let off = 0;
    while (off < st.size) {
      const n = fs.readSync(fd, buf, off, st.size - off, off);
      if (n === 0) break;
      off += n;
    }
    return { buf: buf.subarray(0, off), st };
  } finally {
    fs.closeSync(fd);
  }
}

/** Bytes `start` to `end` of the file. */
function readRangeSync(file: string, start: number, end: number): Buffer {
  const fd = fs.openSync(file, "r");
  try {
    const buf = Buffer.alloc(Math.max(0, end - start));
    let off = 0;
    while (off < buf.length) {
      const n = fs.readSync(fd, buf, off, buf.length - off, start + off);
      if (n === 0) break;
      off += n;
    }
    return buf.subarray(0, off);
  } finally {
    fs.closeSync(fd);
  }
}

async function readWhole(file: string): Promise<{ buf: Buffer; st: fs.Stats }> {
  const handle = await fs.promises.open(file, "r");
  try {
    const st = await handle.stat();
    const buf = Buffer.alloc(st.size);
    let off = 0;
    while (off < st.size) {
      const { bytesRead } = await handle.read(buf, off, st.size - off, off);
      if (bytesRead === 0) break;
      off += bytesRead;
    }
    return { buf: buf.subarray(0, off), st };
  } finally {
    await handle.close();
  }
}

function writeAllSync(fd: number, buf: Buffer): void {
  let off = 0;
  while (off < buf.length) {
    off += fs.writeSync(fd, buf, off, buf.length - off, null);
  }
}

/** The file as another process left it, compared with what this one last saw. */
interface Theirs {
  hashes: (string | undefined)[];
  roles: string[];
  itemBytes: number[];
  /** Decoded field values as JSON. */
  meta: Map<string, string>;
  metaBytes: Map<string, number>;
  /** The items (encoded) this process last saw, or undefined when lost. */
  baseItems: () => unknown[] | undefined;
}

/** How long a write waits for another process's lock on the session. */
const SESSION_LOCK_WAIT_MS = 15_000;
/** ... and on exit, when nothing can wait long. */
const SESSION_LOCK_EXIT_WAIT_MS = 2_000;

interface LogState {
  sessionId: string;
  file: string;
  blobDir: string;
  rev: string;
  /** Hashes of the decoded items: what this process holds (queued included). */
  itemHashes: (string | undefined)[];
  itemBytes: number[];
  roles: string[];
  /** Summaries this process holds, so a save need not decode the log. */
  itemSummaries: (ItemSummary | undefined)[];
  /** Decoded field values as JSON: what this process holds. */
  metaJson: Map<string, string>;
  metaBytes: Map<string, number>;
  headerBytes: number;
  /** Bytes the file will have once everything queued is written. */
  logBytes: number;
  /** The file as this process last wrote or read it. */
  disk?: DiskMark;
  /** Item hashes of the file at `disk`. */
  baseHashes: (string | undefined)[];
  /** Field values of the file at `disk`. */
  baseMeta: Map<string, string>;
  /**
   * The field values the client (the webview, the CLI) last sent or loaded.
   * A field is written only when the client changes it, so a client that
   * still shows an old title does not write it over a rename made since.
   */
  clientMeta: Map<string, string>;
  /**
   * The file has turns the client may not have: the client's next whole
   * save is compared with the file instead of being written over it.
   */
  verify: boolean;
  knownBlobs: Set<string>;
  /**
   * Bytes of the blobs in `knownBlobs`, each counted once: with `logBytes`,
   * what the session takes on disk (the size guard, STOR8).
   */
  blobBytes: number;
  toolOutputs: EncodeContext["toolOutputs"];
  /** A fork's parent blob folder: blobs found there are linked, not written. */
  linkFrom?: string;
  // queue
  pendingOps: Map<string, string>;
  pendingTrunc?: number;
  pendingBlobs: Map<string, string>;
  pendingSnapshot?: Snapshot;
  compactQueued: boolean;
  running: boolean;
  inflight?: { snapshotText: string };
  waiters: (() => void)[];
  dropped: boolean;
  /** The migration check failed: this session is saved as `.json`. */
  jsonFallback: boolean;
  listed?: SessionListEntry;
  /** Reported once the write that made the copy is done. */
  notice?: SessionDivergedEvent;
}

export interface SessionLogPaths {
  logFile(sessionId: string): string;
  jsonFile(sessionId: string): string;
  blobDir(sessionId: string): string;
}

/**
 * The write side of the session log, one per process.
 *
 * Several processes can have one session open (two IDE windows, the CLI).
 * Each write takes the session's lock (`<id>.jsonl.lock`, held for the
 * write only), checks that the file is as this process left it, and appends
 * with O_APPEND in one write. When another process wrote in between:
 *
 * - it changed fields only (a rename, a pin): its values are taken, and
 *   this process's changes are appended after them;
 * - it changed turns, and this process has none to add: the file is taken
 *   as it is, and the client's next whole save is checked against it;
 * - it changed turns, and so did this process: the file is left as the
 *   other process wrote it, and this process's version is saved as a new
 *   session (`forkedFrom` the first), reported by `onDiverged`. Later saves
 *   of the client go to the copy.
 *
 * A changed file is never written over with this process's copy.
 */
export class SessionLogWriter {
  private states = new Map<string, LogState>();
  /** A session whose client's turns now go to its copy. */
  private redirects = new Map<string, string>();
  readonly stats: SessionLogStats = {
    appends: 0,
    snapshots: 0,
    compactions: 0,
    bytesWritten: 0,
    blobBytesWritten: 0,
    blobsWritten: 0,
  };
  /** Called with a short message when a write fails; never quotes content. */
  onError: (message: string) => void = (m) => console.warn(m);
  /** Called when a client's version of a session was saved as a copy. */
  onDiverged: (event: SessionDivergedEvent) => void = () => {};

  constructor(private paths: SessionLogPaths) {}

  /** The session a client's saves of `sessionId` go to (its copy, after a divergence). */
  resolve(sessionId: string): string {
    return this.redirects.get(sessionId) ?? sessionId;
  }

  /** True when this process has read or written `sessionId` as a log. */
  has(sessionId: string): boolean {
    const s = this.states.get(sessionId);
    return !!s && !s.dropped && !s.jsonFallback;
  }

  /** The revision a later `saveDelta` can continue from, if this process holds the log. */
  currentRev(sessionId: string): string | undefined {
    const s = this.states.get(this.resolve(sessionId));
    if (!s || s.dropped || s.jsonFallback) return undefined;
    return s.rev;
  }

  /** True when a delta can be applied to `sessionId` at `rev`. */
  canApply(sessionId: string, rev: string): boolean {
    const s = this.states.get(this.resolve(sessionId));
    return !!s && !s.dropped && !s.jsonFallback && s.rev === rev;
  }

  isJsonFallback(sessionId: string): boolean {
    return !!this.states.get(sessionId)?.jsonFallback;
  }

  /** The session's title as this process will have written it. */
  title(sessionId: string): string | undefined {
    const json = this.states.get(sessionId)?.metaJson.get("title");
    if (json === undefined) return undefined;
    const v = JSON.parse(json);
    return typeof v === "string" ? v : undefined;
  }

  /**
   * The run fields (SESSION_RUN_FIELDS) as this process will have written
   * them, or undefined when it holds no state for the session.
   */
  runFields(sessionId: string): Partial<Session> | undefined {
    const s = this.states.get(sessionId);
    if (!s || s.dropped || s.jsonFallback) return undefined;
    const fields: Record<string, unknown> = {};
    for (const k of SESSION_RUN_FIELDS) {
      const json = s.metaJson.get(k);
      if (json !== undefined) fields[k] = JSON.parse(json);
    }
    return fields as Partial<Session>;
  }

  listEntry(sessionId: string): SessionListEntry | undefined {
    return this.states.get(sessionId)?.listed;
  }

  setListed(sessionId: string, entry: SessionListEntry): void {
    const s = this.states.get(sessionId);
    if (s) s.listed = entry;
  }

  messageCount(sessionId: string): number {
    return (this.states.get(sessionId)?.roles ?? []).filter(
      (r) => r === "assistant",
    ).length;
  }

  /**
   * Summaries this process holds for the session (queued writes included),
   * or undefined when it has no log state for it.
   */
  summaries(sessionId: string): (ItemSummary | undefined)[] | undefined {
    const s = this.states.get(sessionId);
    if (!s || s.dropped || s.jsonFallback) return undefined;
    return s.itemSummaries;
  }

  /**
   * True when the log file is as this process last wrote or checked it, so
   * in-memory summaries are what the file holds.
   */
  diskUnchanged(sessionId: string): boolean {
    const s = this.states.get(sessionId);
    if (!s?.disk || s.disk.mtimeMs < 0) return false;
    try {
      return sameMark(s.disk, fs.statSync(s.file));
    } catch {
      return false;
    }
  }

  /** Forgets a session and drops what is queued for it (delete, JSON save). */
  drop(sessionId: string): void {
    this.redirects.delete(sessionId);
    const s = this.states.get(sessionId);
    if (!s) return;
    s.dropped = true;
    s.pendingOps.clear();
    s.pendingBlobs.clear();
    s.pendingSnapshot = undefined;
    s.compactQueued = false;
    this.states.delete(sessionId);
    for (const w of s.waiters.splice(0)) w();
  }

  dropAll(): void {
    for (const id of [...this.states.keys()]) this.drop(id);
    this.redirects.clear();
  }

  /**
   * Saves the whole session: appends the items and fields that differ from
   * what this process last saved or read, or writes a snapshot when this
   * process has not seen the log yet or (`migrate`) a legacy `.json` is to be
   * replaced. When the file has turns the client does not have, the client's
   * version is saved as a copy (see the class comment).
   */
  saveFull(session: Session): SessionSaveResult {
    const hashes = session.history.map(itemHash);
    const to = this.redirects.get(session.sessionId);
    if (to) {
      const copy = this.states.get(to);
      if (copy && !copy.dropped && isPrefix(copy.itemHashes, hashes)) {
        // The client goes on from its copy
        session = { ...session, sessionId: to };
      } else {
        // The client loaded the session again: its saves are its own
        this.redirects.delete(session.sessionId);
      }
    }
    const id = session.sessionId;
    let s = this.states.get(id);
    if (s && (s.jsonFallback || s.dropped)) {
      return { rev: null };
    }
    if (!s) {
      s = this.snapshotFromSession(session, hashes);
      return { rev: s.rev };
    }
    const ctx = this.encodeContext(s);
    if (s.verify && !isPrefix(s.itemHashes, hashes)) {
      if (isPrefix(hashes, s.itemHashes)) {
        // The client is behind the file and adds no turn: only the fields it
        // changed are written, and no delta is taken from it until it has
        // the turns (they would land on the other process's)
        this.queueMeta(s, metaOf(session), true, ctx, true);
        s.rev = nextRev();
        this.afterQueue(s);
        return { rev: null };
      }
      return { rev: this.forkFromClient(s, session, hashes).rev };
    }
    s.verify = false;
    const oldLen = s.itemHashes.length;
    const newLen = session.history.length;
    if (newLen < oldLen) this.queueTrunc(s, newLen);
    for (let i = 0; i < newLen; i++) {
      if (i < oldLen && hashes[i] === s.itemHashes[i]) continue;
      this.queueItem(s, i, session.history[i], hashes[i], ctx);
    }
    this.queueMeta(s, metaOf(session), true, ctx, true);
    s.rev = nextRev();
    this.afterQueue(s);
    return { rev: s.rev };
  }

  /** Applies a delta; answers needFull when it cannot be applied here. */
  saveDelta(delta: SessionDelta): SessionSaveResult {
    const id = this.resolve(delta.sessionId);
    const s = this.states.get(id);
    if (!s || !this.canApply(delta.sessionId, delta.baseRev)) {
      return { rev: null, needFull: true };
    }
    const oldLen = s.itemHashes.length;
    const given = new Map(delta.items.map((d) => [d.index, d.item]));
    for (let i = oldLen; i < delta.length; i++) {
      if (!given.has(i)) return { rev: null, needFull: true };
    }
    for (const index of given.keys()) {
      if (!Number.isInteger(index) || index < 0 || index >= delta.length) {
        return { rev: null, needFull: true };
      }
    }
    const ctx = this.encodeContext(s);
    if (delta.length < oldLen) this.queueTrunc(s, delta.length);
    for (const index of [...given.keys()].sort((a, b) => a - b)) {
      const item = given.get(index);
      // A stub is a turn the chat has not loaded: leave the disk item alone
      if (
        (item as { historyUnloaded?: boolean } | undefined)?.historyUnloaded
      ) {
        continue;
      }
      this.queueItem(s, index, item, itemHash(item), ctx);
    }
    const meta = new Map<string, unknown>();
    for (const k of SESSION_META_ORDER) {
      const v = (delta.meta as Record<string, unknown>)[k];
      if (v !== undefined) meta.set(k, v);
    }
    this.queueMeta(s, meta, false, ctx, true);
    for (const k of delta.unset ?? []) {
      s.clientMeta.delete(k);
      if (s.metaJson.has(k)) this.queueMetaUnset(s, k);
    }
    s.rev = nextRev();
    this.afterQueue(s);
    return { rev: s.rev };
  }

  /**
   * Sets one field not sent by the client (a rename from the History page),
   * so that the client's next save, which still holds the old value, does
   * not write it back. False when this process has no state for the session.
   */
  setMeta(sessionId: string, key: string, value: unknown): boolean {
    const s = this.states.get(sessionId);
    if (!s || s.dropped || s.jsonFallback) return false;
    if (value === undefined) {
      // Removed (a run field set back to unset)
      if (s.metaJson.has(key)) this.queueMetaUnset(s, key);
      this.afterQueue(s);
      return true;
    }
    this.queueMeta(
      s,
      new Map([[key, value]]),
      false,
      this.encodeContext(s),
      false,
    );
    this.afterQueue(s);
    return true;
  }

  /**
   * Takes over a log that was just read, so the next save appends to it.
   * Ignored while this process still has writes queued for the session: its
   * own state is newer than the file. `ino` is the inode of the file read.
   */
  adopt(
    sessionId: string,
    replay: ReplayResult,
    decodedItems: unknown[],
    ino = -1,
  ): string | undefined {
    const existing = this.states.get(sessionId);
    if (existing && (existing.running || this.hasPending(existing))) {
      return existing.rev;
    }
    if (existing?.jsonFallback) return undefined;
    const s = this.newState(sessionId);
    s.itemHashes = decodedItems.map(itemHash);
    s.itemBytes = [...replay.itemBytes];
    s.roles = decodedItems.map(roleOf);
    s.itemSummaries = summariesOfDecodedItems(decodedItems);
    // Field values as the client holds them: blob references read back
    const read = blobReader(s.blobDir);
    for (const [k, v] of replay.meta) {
      s.metaJson.set(k, JSON.stringify(decodeItem(v, read)));
      s.metaBytes.set(k, replay.metaBytes.get(k) ?? 0);
    }
    s.headerBytes = replay.headerBytes;
    s.logBytes = replay.validBytes;
    // Checked against the file at the first write: a line another process
    // was writing as it was read is past `validBytes`
    s.disk = { size: replay.validBytes, ino, mtimeMs: -1 };
    for (const item of replay.items) {
      for (const h of blobRefs(item)) s.knownBlobs.add(h);
    }
    for (const value of replay.meta.values()) {
      for (const h of blobRefs(value)) s.knownBlobs.add(h);
    }
    s.blobBytes = storedBlobBytes(s.blobDir, s.knownBlobs);
    this.rebase(s);
    s.clientMeta = new Map(s.metaJson);
    // Tool outputs, so a later tool message for one of these calls joins it
    const ctx = this.encodeContext(s);
    for (const item of decodedItems) rememberToolOutputs(item, ctx);
    this.states.set(sessionId, s);
    return s.rev;
  }

  /** What a load in this process must add to what is on disk. */
  overlay(sessionId: string):
    | {
        /** Replay this instead of the file (a snapshot being written). */
        replaceText?: string;
        pendingText: string;
        blobs: Map<string, string>;
      }
    | undefined {
    const s = this.states.get(sessionId);
    if (!s || (!s.running && !this.hasPending(s))) return undefined;
    const blobs = new Map(s.pendingBlobs);
    let replaceText: string | undefined;
    if (s.inflight) replaceText = s.inflight.snapshotText;
    if (s.pendingSnapshot) replaceText = s.pendingSnapshot.text;
    const pendingText = this.pendingOpsText(s);
    return { replaceText, pendingText, blobs };
  }

  /**
   * What the session takes on disk once its queued writes are done: the log
   * plus the blobs it refers to. Undefined when this process has no state
   * for it (not loaded or saved here, or saved as `.json`).
   */
  sessionBytes(
    sessionId: string,
  ): { logBytes: number; blobBytes: number } | undefined {
    const s = this.states.get(sessionId);
    if (!s || s.dropped || s.jsonFallback) return undefined;
    return { logBytes: s.logBytes, blobBytes: s.blobBytes };
  }

  /** Resolves when everything queued for `sessionId` (or all) is written. */
  async flush(sessionId?: string): Promise<void> {
    const states = sessionId
      ? [
          ...new Set([
            this.states.get(sessionId),
            this.states.get(this.resolve(sessionId)),
          ]),
        ].filter((s): s is LogState => !!s)
      : [...this.states.values()];
    await Promise.all(
      states.map(
        (s) =>
          new Promise<void>((resolve) => {
            if (!s.running && !this.hasPending(s)) resolve();
            else s.waiters.push(resolve);
          }),
      ),
    );
  }

  /**
   * Writes what is queued, synchronously (process exit), holding each
   * session's lock as a write always does. A write that was waiting for the
   * lock is done here instead.
   */
  flushAllSync(): void {
    for (const s of [...this.states.values()]) {
      if (!this.hasPending(s) || s.dropped || s.jsonFallback) continue;
      try {
        withFileLockSync(
          this.lockPath(s),
          () => {
            this.writePendingBlobsSync(s);
            if (s.pendingSnapshot) {
              const snap = s.pendingSnapshot;
              s.pendingSnapshot = undefined;
              const tmp = `${s.file}.${process.pid}.exit.tmp`;
              fs.writeFileSync(tmp, snap.text, { mode: 0o600 });
              this.placeSnapshotLocked(
                s,
                { ...snap, migrateFrom: undefined },
                tmp,
              );
            }
            if (s.pendingOps.size || s.pendingTrunc !== undefined) {
              this.writeLocked(s);
            }
          },
          { waitMs: SESSION_LOCK_EXIT_WAIT_MS, what: `session ${s.sessionId}` },
        );
        this.emitNotice(s);
      } catch {
        // exiting: nothing more can be done
      }
    }
  }

  // ------------------------------------------------------------ internals

  private lockPath(s: LogState): string {
    return `${s.file}.lock`;
  }

  private newState(sessionId: string): LogState {
    return {
      sessionId,
      file: this.paths.logFile(sessionId),
      blobDir: this.paths.blobDir(sessionId),
      rev: nextRev(),
      itemHashes: [],
      itemBytes: [],
      roles: [],
      itemSummaries: [],
      metaJson: new Map(),
      metaBytes: new Map(),
      headerBytes: 0,
      logBytes: 0,
      baseHashes: [],
      baseMeta: new Map(),
      clientMeta: new Map(),
      verify: false,
      knownBlobs: new Set(),
      blobBytes: 0,
      toolOutputs: new Map(),
      pendingOps: new Map(),
      pendingBlobs: new Map(),
      compactQueued: false,
      running: false,
      waiters: [],
      dropped: false,
      jsonFallback: false,
    };
  }

  /** Summaries of the file as it is now, without decoding every item. */
  private refreshSummariesFromDisk(s: LogState): void {
    try {
      const replay = replaySessionLog(fs.readFileSync(s.file, "utf8"));
      if ("reason" in replay) return;
      const read = blobReader(s.blobDir);
      s.itemSummaries = replay.items.map((item) =>
        summaryOfEncodedItem(item, read),
      );
    } catch {
      // the next save cheap-scans if these are stale
    }
  }

  private hasPending(s: LogState): boolean {
    return (
      s.pendingOps.size > 0 ||
      s.pendingTrunc !== undefined ||
      s.pendingBlobs.size > 0 ||
      !!s.pendingSnapshot ||
      s.compactQueued
    );
  }

  /** What is on disk now is what this process holds. */
  private rebase(s: LogState): void {
    s.baseHashes = [...s.itemHashes];
    s.baseMeta = new Map(s.metaJson);
  }

  private encodeContext(s: LogState): EncodeContext {
    const sink: BlobSink = {
      has: (hash) => s.knownBlobs.has(hash),
      put: (hash, text) => {
        if (!s.knownBlobs.has(hash)) {
          s.blobBytes += Buffer.byteLength(text, "utf8");
        }
        s.knownBlobs.add(hash);
        s.pendingBlobs.set(hash, text);
      },
    };
    return { sink, toolOutputs: s.toolOutputs };
  }

  private snapshotFromSession(
    session: Session,
    hashes: (string | undefined)[] = session.history.map(itemHash),
    clientMeta?: Map<string, string>,
  ): LogState {
    const id = session.sessionId;
    if (this.states.has(id)) this.drop(id);
    const s = this.newState(id);
    if (session.forkedFrom?.sessionId) {
      s.linkFrom = this.paths.blobDir(session.forkedFrom.sessionId);
    }
    const ctx = this.encodeContext(s);
    let text = headerLine(id);
    s.headerBytes = Buffer.byteLength(text, "utf8");
    for (const [k, v] of metaOf(session)) {
      const l = line({ t: "meta", k, v: encodeItem(v, ctx) });
      text += l;
      s.metaJson.set(k, JSON.stringify(v));
      s.metaBytes.set(k, Buffer.byteLength(l, "utf8"));
    }
    session.history.forEach((item, i) => {
      const l = line({ t: "item", i, v: encodeItem(item, ctx) });
      text += l;
      s.itemHashes[i] = hashes[i];
      s.itemBytes[i] = Buffer.byteLength(l, "utf8");
      s.roles[i] = roleOf(item);
      s.itemSummaries[i] = summaryOfDecodedItem(item);
    });
    s.clientMeta = clientMeta ?? new Map(s.metaJson);
    s.logBytes = Buffer.byteLength(text, "utf8");
    const legacy = this.paths.jsonFile(id);
    const migrating = fs.existsSync(legacy);
    s.pendingSnapshot = {
      kind: "snapshot",
      text,
      hashes: [...s.itemHashes],
      meta: new Map(s.metaJson),
      ...(migrating && {
        migrateFrom: legacy,
        expect: JSON.parse(JSON.stringify(orderSessionForSave(session))),
      }),
    };
    this.states.set(id, s);
    this.afterQueue(s);
    return s;
  }

  /**
   * The client's whole session cannot be appended to the file (the file has
   * turns the client does not): it is saved as a new session instead, and
   * the client's later saves go there.
   */
  private forkFromClient(
    s: LogState,
    session: Session,
    hashes: (string | undefined)[],
  ): LogState {
    const copyId = randomUUID();
    const title = copyTitle(session.title);
    const copy: Session = {
      ...session,
      sessionId: copyId,
      title,
      forkedFrom: { sessionId: s.sessionId },
    };
    // A copy keeps the agent (the client may not hold it) and no other run field
    for (const k of RUN_FIELDS_NOT_COPIED) delete copy[k];
    const agent = s.metaJson.get("agent");
    if (copy.agent === undefined && agent !== undefined) {
      copy.agent = JSON.parse(agent) as string;
    }
    // The client still holds its own title and no `forkedFrom`: those of the
    // copy are not written back by its next save
    const clientMeta = new Map(
      [...metaOf(session)].map(([k, v]) => [k, JSON.stringify(v)]),
    );
    const f = this.snapshotFromSession(copy, hashes, clientMeta);
    f.verify = true;
    this.redirects.set(session.sessionId, copyId);
    f.notice = {
      sessionId: s.sessionId,
      copyId,
      copyTitle: title,
      workspaceDirectory: session.workspaceDirectory,
      messageCount: session.history.filter(
        (h) => h.message?.role === "assistant",
      ).length,
    };
    return f;
  }

  private queueTrunc(s: LogState, n: number): void {
    for (const key of [...s.pendingOps.keys()]) {
      if (key.startsWith("i:") && Number(key.slice(2)) >= n) {
        s.pendingOps.delete(key);
      }
    }
    s.pendingTrunc = Math.min(s.pendingTrunc ?? Infinity, n);
    const line_ = line({ t: "trunc", n });
    s.logBytes += Buffer.byteLength(line_, "utf8");
    s.itemHashes.length = n;
    s.itemBytes.length = n;
    s.roles.length = n;
    s.itemSummaries.length = n;
  }

  private queueItem(
    s: LogState,
    i: number,
    item: unknown,
    hash: string,
    ctx: EncodeContext,
  ): void {
    const l = line({ t: "item", i, v: encodeItem(item, ctx) });
    const bytes = Buffer.byteLength(l, "utf8");
    s.pendingOps.delete(`i:${i}`);
    s.pendingOps.set(`i:${i}`, l);
    s.logBytes += bytes;
    s.itemHashes[i] = hash;
    s.itemBytes[i] = bytes;
    s.roles[i] = roleOf(item);
    s.itemSummaries[i] = summaryOfDecodedItem(item);
  }

  /**
   * Queues the fields that changed. From the client (`fromClient`), a field
   * counts as changed only when the client's value differs from the one it
   * sent or loaded last: what another process set meanwhile is kept.
   */
  private queueMeta(
    s: LogState,
    meta: Map<string, unknown>,
    complete: boolean,
    ctx: EncodeContext,
    fromClient: boolean,
  ): void {
    for (const [k, v] of meta) {
      const json = JSON.stringify(v);
      if (fromClient) {
        if (s.clientMeta.get(k) === json) continue;
        s.clientMeta.set(k, json);
      }
      if (s.metaJson.get(k) === json) continue;
      const l = line({ t: "meta", k, v: encodeItem(v, ctx) });
      const bytes = Buffer.byteLength(l, "utf8");
      s.pendingOps.delete(`m:${k}`);
      s.pendingOps.set(`m:${k}`, l);
      s.metaJson.set(k, json);
      s.metaBytes.set(k, bytes);
      s.logBytes += bytes;
    }
    if (complete && fromClient) {
      for (const k of [...s.clientMeta.keys()]) {
        if (meta.has(k)) continue;
        // A run field is core's: a client that leaves it out did not remove it
        if (isSessionRunField(k)) continue;
        // The client removed it
        s.clientMeta.delete(k);
        if (s.metaJson.has(k)) this.queueMetaUnset(s, k);
      }
    }
  }

  private queueMetaUnset(s: LogState, k: string): void {
    const l = line({ t: "meta", k, d: 1 });
    s.pendingOps.delete(`m:${k}`);
    s.pendingOps.set(`m:${k}`, l);
    s.metaJson.delete(k);
    s.metaBytes.delete(k);
    s.logBytes += Buffer.byteLength(l, "utf8");
  }

  private liveBytes(s: LogState): number {
    let n = s.headerBytes;
    for (const b of s.itemBytes) n += b ?? 0;
    for (const b of s.metaBytes.values()) n += b;
    return n;
  }

  private afterQueue(s: LogState): void {
    if (
      !s.pendingSnapshot &&
      !s.compactQueued &&
      s.logBytes > COMPACT_MIN_BYTES &&
      s.logBytes > COMPACT_RATIO * this.liveBytes(s)
    ) {
      s.compactQueued = true;
    }
    if (!s.running) {
      s.running = true;
      setImmediate(() => void this.drain(s));
    }
  }

  /**
   * The queued lines: a cut first, then fields, then items by index, so that
   * each item line follows the lines of the items before it.
   */
  private pendingOpsText(s: LogState): string {
    let text = "";
    if (s.pendingTrunc !== undefined) {
      text += line({ t: "trunc", n: s.pendingTrunc });
    }
    const items: [number, string][] = [];
    for (const [key, l] of s.pendingOps) {
      if (key.startsWith("i:")) items.push([Number(key.slice(2)), l]);
      else text += l;
    }
    items.sort((a, b) => a[0] - b[0]);
    for (const [, l] of items) text += l;
    return text;
  }

  private takePendingOps(s: LogState): string {
    const text = this.pendingOpsText(s);
    s.pendingOps.clear();
    s.pendingTrunc = undefined;
    return text;
  }

  private hasPendingItems(s: LogState): boolean {
    if (s.pendingTrunc !== undefined) return true;
    for (const key of s.pendingOps.keys())
      if (key.startsWith("i:")) return true;
    return false;
  }

  private emitNotice(s: LogState): void {
    const notice = s.notice;
    if (!notice) return;
    s.notice = undefined;
    try {
      this.onDiverged(notice);
    } catch {
      // a listener's failure does not undo the save
    }
  }

  private async drain(s: LogState): Promise<void> {
    try {
      while (!s.dropped && !s.jsonFallback && this.hasPending(s)) {
        const blobs = new Map(s.pendingBlobs);
        // Blobs first: a line is never on disk before what it refers to
        if (blobs.size) {
          await fs.promises.mkdir(s.blobDir, { recursive: true, mode: 0o700 });
          for (const [hash, text] of blobs) {
            if (s.dropped) return;
            await this.writeBlob(s, hash, text);
            s.pendingBlobs.delete(hash);
          }
        }
        if (s.dropped) return;
        const lock = this.lockPath(s);
        const lockOptions = {
          waitMs: SESSION_LOCK_WAIT_MS,
          what: `session ${s.sessionId}`,
        };
        if (s.pendingSnapshot) {
          const snap = s.pendingSnapshot;
          s.pendingSnapshot = undefined;
          s.inflight = { snapshotText: snap.text };
          const tmp = await this.prepareSnapshot(s, snap);
          if (tmp) {
            await fs.promises.mkdir(path.dirname(s.file), { recursive: true });
            await withFileLock(
              lock,
              () => this.placeSnapshotLocked(s, snap, tmp),
              lockOptions,
            );
          }
          s.inflight = undefined;
          this.emitNotice(s);
          continue;
        }
        if (s.pendingOps.size || s.pendingTrunc !== undefined) {
          await withFileLock(lock, () => this.writeLocked(s), lockOptions);
          this.emitNotice(s);
          continue;
        }
        if (s.compactQueued) {
          s.compactQueued = false;
          await this.compact(s);
        }
      }
    } catch (error) {
      const code = (error as NodeJS.ErrnoException)?.code ?? "error";
      this.onError(
        `Session ${s.sessionId} could not be written (${code}); it is saved again whole on the next save.`,
      );
      // Start over from the next full save
      this.drop(s.sessionId);
    } finally {
      s.inflight = undefined;
      s.running = false;
      if (!s.dropped && !s.jsonFallback && this.hasPending(s)) {
        s.running = true;
        setImmediate(() => void this.drain(s));
      } else {
        for (const w of s.waiters.splice(0)) w();
      }
    }
  }

  /**
   * Under the session's lock: brings this process up to date with what
   * another process wrote since it last looked (see the class comment),
   * then appends what is queued.
   */
  private writeLocked(s: LogState): void {
    if (s.dropped) return;
    this.writePendingBlobsSync(s);
    // A session deleted meanwhile stays deleted: ENOENT ends this write
    const st = fs.statSync(s.file);
    if (!sameMark(s.disk, st) && !this.catchUpLocked(s, st)) return;
    this.appendLocked(s);
  }

  /** Appends the queued lines in one write at the end of the file. */
  private appendLocked(s: LogState): void {
    const text = this.takePendingOps(s);
    if (!text) return;
    // O_APPEND without O_CREAT: at the end whatever another process wrote,
    // and a deleted session is not created again
    const fd = fs.openSync(s.file, fs.constants.O_RDWR | fs.constants.O_APPEND);
    let written = 0;
    try {
      const size = fs.fstatSync(fd).size;
      let prefix = "";
      if (size > 0) {
        const last = Buffer.alloc(1);
        fs.readSync(fd, last, 0, 1, size - 1);
        // A line cut short by a crash (no writer is in the middle of one
        // while the lock is held): ours start on a line of their own, and
        // the cut line is skipped on load
        if (last[0] !== 0x0a) prefix = "\n";
      }
      const buf = Buffer.from(prefix + text, "utf8");
      writeAllSync(fd, buf);
      written = buf.length;
    } finally {
      fs.closeSync(fd);
    }
    s.disk = markOf(fs.statSync(s.file));
    s.logBytes =
      s.disk.size + Buffer.byteLength(this.pendingOpsText(s), "utf8");
    this.rebase(s);
    this.stats.appends++;
    this.stats.bytesWritten += written;
  }

  /**
   * Reads what another process changed since this one last looked. Answers
   * true when this process's queued lines are to be appended now, false when
   * they were saved otherwise (as a copy).
   */
  private catchUpLocked(s: LogState, st: fs.Stats): boolean {
    const theirs = this.readTheirs(s, st);
    if (!theirs) {
      // Not a log this build can read now (damaged, or a newer format): it is
      // left alone, and the client's next whole save becomes a copy
      this.onError(
        `Session ${s.sessionId} was changed by another process and cannot be read now; it is left as it is, and this window's version is saved as a copy at its next save.`,
      );
      this.drop(s.sessionId);
      return false;
    }
    const itemsChanged = !(
      theirs.hashes.length === s.baseHashes.length &&
      isPrefix(theirs.hashes, s.baseHashes)
    );
    this.takeTheirFields(s, theirs);
    if (!itemsChanged) {
      s.disk = markOf(st);
      s.baseHashes = theirs.hashes;
      s.baseMeta = theirs.meta;
      return true;
    }
    if (!this.hasPendingItems(s)) {
      this.takeTheirItems(s, theirs, st);
      return true;
    }
    return this.forkOrResync(s, theirs, st);
  }

  /**
   * The file as another process left it. Appended to since this process
   * looked: only the new lines are read. Replaced (compacted): it is read
   * whole and compared with what this process last saw.
   */
  private readTheirs(
    s: LogState,
    st: fs.Stats,
    whole?: Buffer,
  ): Theirs | undefined {
    const read = blobReader(s.blobDir);
    const disk = s.disk;
    const file = s.file;
    if (
      !whole &&
      disk &&
      disk.size > 0 &&
      st.ino === disk.ino &&
      st.size >= disk.size
    ) {
      const hashes = [...s.baseHashes];
      const roles = [...s.roles];
      const itemBytes = [...s.itemBytes];
      roles.length = itemBytes.length = hashes.length;
      const meta = new Map(s.baseMeta);
      const metaBytes = new Map(s.metaBytes);
      const tail = readRangeSync(file, disk.size, st.size).toString("utf8");
      let start = 0;
      for (;;) {
        const nl = tail.indexOf("\n", start);
        // A last line without a newline: cut short by a crash
        if (nl === -1) break;
        const text = tail.slice(start, nl);
        start = nl + 1;
        let rec: any;
        try {
          rec = JSON.parse(text);
        } catch {
          continue;
        }
        const bytes = Buffer.byteLength(text, "utf8") + 1;
        if (rec?.t === "item") {
          if (!Number.isInteger(rec.i) || rec.i < 0 || rec.i > hashes.length) {
            continue;
          }
          const decoded = decodeItem(rec.v, read);
          hashes[rec.i] = itemHash(decoded);
          roles[rec.i] = roleOf(decoded);
          itemBytes[rec.i] = bytes;
        } else if (rec?.t === "trunc") {
          if (Number.isInteger(rec.n) && rec.n >= 0 && rec.n < hashes.length) {
            hashes.length = roles.length = itemBytes.length = rec.n;
          }
        } else if (rec?.t === "meta" && typeof rec.k === "string") {
          if (rec.d) {
            meta.delete(rec.k);
            metaBytes.delete(rec.k);
          } else {
            meta.set(rec.k, JSON.stringify(decodeItem(rec.v, read)));
            metaBytes.set(rec.k, bytes);
          }
        }
      }
      return {
        hashes,
        roles,
        itemBytes,
        meta,
        metaBytes,
        baseItems: () => {
          const r = replaySessionLog(
            readRangeSync(file, 0, disk.size).toString("utf8"),
          );
          return "reason" in r ? undefined : r.items;
        },
      };
    }
    const buf = whole ?? readWholeSync(file).buf;
    const r = replaySessionLog(buf.toString("utf8"));
    if ("reason" in r) return undefined;
    const decoded = r.items.map((v) => decodeItem(v, read));
    const hashes = decoded.map(itemHash);
    const meta = new Map<string, string>();
    for (const [k, v] of r.meta)
      meta.set(k, JSON.stringify(decodeItem(v, read)));
    return {
      hashes,
      roles: decoded.map(roleOf),
      itemBytes: [...r.itemBytes],
      meta,
      metaBytes: new Map(r.metaBytes),
      baseItems: () => {
        // The items this process last saw, where the file still has them
        // or this process's queued lines replace them
        const end = Math.min(s.baseHashes.length, s.itemHashes.length);
        const items: unknown[] = [];
        for (let i = 0; i < end; i++) {
          if (hashes[i] === s.baseHashes[i]) items.push(r.items[i]);
          else if (s.pendingOps.has(`i:${i}`)) items.push(null);
          else return undefined;
        }
        return items;
      },
    };
  }

  /**
   * Fields the other process changed and this one did not: theirs are taken
   * (this process's own queued fields are appended after them and win).
   */
  private takeTheirFields(s: LogState, theirs: Theirs): void {
    const keys = new Set([...theirs.meta.keys(), ...s.baseMeta.keys()]);
    for (const k of keys) {
      const v = theirs.meta.get(k);
      if (v === s.baseMeta.get(k)) continue;
      if (s.pendingOps.has(`m:${k}`)) continue;
      if (v === undefined) {
        s.metaJson.delete(k);
        s.metaBytes.delete(k);
      } else {
        s.metaJson.set(k, v);
        s.metaBytes.set(k, theirs.metaBytes.get(k) ?? 0);
        if (k === "title" && s.listed) {
          s.listed = { ...s.listed, title: JSON.parse(v) };
        }
      }
    }
  }

  /**
   * The other process added or changed turns and this one has none queued:
   * the file is taken as it is. The client may not have those turns, so its
   * next whole save is compared with them, and its next delta is refused.
   */
  private takeTheirItems(s: LogState, theirs: Theirs, st: fs.Stats): void {
    s.itemHashes = [...theirs.hashes];
    s.roles = [...theirs.roles];
    s.itemBytes = [...theirs.itemBytes];
    this.refreshSummariesFromDisk(s);
    s.disk = markOf(st);
    s.baseHashes = theirs.hashes;
    s.baseMeta = theirs.meta;
    s.logBytes = st.size + Buffer.byteLength(this.pendingOpsText(s), "utf8");
    s.verify = true;
    s.rev = nextRev();
  }

  /**
   * Both processes changed turns: this process's version is written as a new
   * session. When the turns it started from are no longer in the file (the
   * other process rewrote them and compacted), the file is taken as it is
   * and the client's next whole save makes the copy.
   */
  private forkOrResync(s: LogState, theirs: Theirs, st: fs.Stats): boolean {
    const baseItems = theirs.baseItems();
    if (baseItems) {
      this.forkLocked(s, baseItems);
      return false;
    }
    for (const key of [...s.pendingOps.keys()]) {
      if (key.startsWith("i:")) s.pendingOps.delete(key);
    }
    s.pendingTrunc = undefined;
    this.takeTheirItems(s, theirs, st);
    this.onError(
      `Session ${s.sessionId} was changed by another process; this window's latest turns are saved as a copy at its next save.`,
    );
    return true;
  }

  /**
   * Writes this process's version (`baseItems` plus the queued lines) as a
   * new session that names the original in `forkedFrom`, and continues as
   * it. The original file is not written.
   */
  private forkLocked(s: LogState, baseItems: unknown[]): void {
    const pendingText = this.takePendingOps(s);
    const mine = replaySessionLog(pendingText, {
      sessionId: s.sessionId,
      meta: new Map(),
      items: [...baseItems],
      itemBytes: baseItems.map(() => 0),
      itemOffsets: baseItems.map(() => 0),
      checkpoints: [],
      metaBytes: new Map(),
      headerBytes: 0,
      validBytes: 0,
      torn: false,
      badLines: 0,
    }) as ReplayResult;
    const fromId = s.sessionId;
    const fromBlobDir = s.blobDir;
    const copyId = randomUUID();
    const meta = new Map<string, unknown>();
    for (const k of SESSION_META_ORDER) {
      const json = s.metaJson.get(k);
      if (json !== undefined) meta.set(k, JSON.parse(json));
    }
    const title = copyTitle(String(meta.get("title") ?? ""));
    meta.set("title", title);
    meta.set("forkedFrom", { sessionId: fromId });
    // A copy keeps the agent and no other run field (RUN_FIELDS_NOT_COPIED)
    for (const k of RUN_FIELDS_NOT_COPIED) meta.delete(k);

    let text = headerLine(copyId);
    const headerBytes = Buffer.byteLength(text, "utf8");
    const metaBytes = new Map<string, number>();
    for (const k of SESSION_META_ORDER) {
      if (!meta.has(k)) continue;
      const l = line({ t: "meta", k, v: meta.get(k) });
      text += l;
      metaBytes.set(k, Buffer.byteLength(l, "utf8"));
    }
    const itemBytes: number[] = [];
    mine.items.forEach((v, i) => {
      const l = line({ t: "item", i, v });
      text += l;
      itemBytes[i] = Buffer.byteLength(l, "utf8");
    });

    // Every blob the copy refers to, linked (or copied) from the original
    const refs = new Set<string>();
    for (const v of mine.items) blobRefs(v, refs);
    const copyBlobDir = this.paths.blobDir(copyId);
    if (refs.size) fs.mkdirSync(copyBlobDir, { recursive: true, mode: 0o700 });
    for (const hash of refs) {
      const from = path.join(fromBlobDir, hash);
      const to = path.join(copyBlobDir, hash);
      try {
        fs.linkSync(from, to);
      } catch {
        try {
          fs.copyFileSync(from, to);
        } catch {
          // missing in the original too: read as a marker
        }
      }
    }
    const copyFile = this.paths.logFile(copyId);
    const tmp = `${copyFile}.${process.pid}.${++revCounter}.tmp`;
    fs.writeFileSync(tmp, text, { encoding: "utf8", mode: 0o600 });
    renameWithRetrySync(tmp, copyFile);

    s.sessionId = copyId;
    s.file = copyFile;
    s.blobDir = copyBlobDir;
    s.linkFrom = fromBlobDir;
    s.knownBlobs = refs;
    s.blobBytes = storedBlobBytes(copyBlobDir, refs);
    s.metaJson.set("title", JSON.stringify(title));
    s.metaJson.set("forkedFrom", JSON.stringify({ sessionId: fromId }));
    for (const k of RUN_FIELDS_NOT_COPIED) s.metaJson.delete(k);
    s.metaBytes = metaBytes;
    s.headerBytes = headerBytes;
    s.itemBytes = itemBytes;
    s.itemSummaries = mine.items.map((item) =>
      summaryOfEncodedItem(item, blobReader(copyBlobDir)),
    );
    s.logBytes = Buffer.byteLength(text, "utf8");
    s.disk = markOf(fs.statSync(copyFile));
    this.rebase(s);
    s.verify = true;
    s.listed = undefined;
    s.compactQueued = false;
    this.states.delete(fromId);
    this.states.set(copyId, s);
    this.redirects.set(fromId, copyId);
    for (const [from, to] of this.redirects) {
      if (to === fromId) this.redirects.set(from, copyId);
    }
    this.stats.snapshots++;
    this.stats.bytesWritten += s.logBytes;
    s.notice = {
      sessionId: fromId,
      copyId,
      copyTitle: title,
      workspaceDirectory: String(meta.get("workspaceDirectory") ?? ""),
      messageCount: s.roles.filter((r) => r === "assistant").length,
    };
  }

  /** Writes a snapshot's temp file; undefined when it fell back to `.json`. */
  private async prepareSnapshot(
    s: LogState,
    snap: Snapshot,
  ): Promise<string | undefined> {
    await fs.promises.mkdir(path.dirname(s.file), { recursive: true });
    const tmp = `${s.file}.${process.pid}.${++revCounter}.tmp`;
    await fs.promises.writeFile(tmp, snap.text, {
      encoding: "utf8",
      mode: 0o600,
    });
    if (snap.migrateFrom && snap.expect) {
      const ok = this.readsBackAs(tmp, s.blobDir, snap.expect);
      if (!ok) {
        await fs.promises.rm(tmp, { force: true });
        // This save, and the later ones, go to the .json: changes queued
        // behind the snapshot are in the next whole-session save, which a
        // fallback session always asks for
        s.jsonFallback = true;
        s.pendingOps.clear();
        s.pendingTrunc = undefined;
        s.pendingBlobs.clear();
        s.compactQueued = false;
        const legacyTmp = `${snap.migrateFrom}.${process.pid}.${++revCounter}.tmp`;
        await fs.promises.writeFile(
          legacyTmp,
          JSON.stringify(snap.expect, undefined, 2),
          { encoding: "utf8", mode: 0o600 },
        );
        await renameWithRetry(legacyTmp, snap.migrateFrom);
        this.onError(
          `Session ${s.sessionId} did not read back the same in the new format; it stays in ${path.basename(snap.migrateFrom)}.`,
        );
        return undefined;
      }
    }
    return tmp;
  }

  /**
   * Under the session's lock: puts a snapshot in place when there is no file
   * yet. When another process wrote the session meanwhile (or this process
   * never read the file), the file is kept: this process's version is
   * appended to it when it only adds to it, and saved as a copy otherwise.
   */
  private placeSnapshotLocked(s: LogState, snap: Snapshot, tmp: string): void {
    if (s.dropped) {
      fs.rmSync(tmp, { force: true });
      return;
    }
    if (!fs.existsSync(s.file)) {
      renameWithRetrySync(tmp, s.file);
      const bytes = Buffer.byteLength(snap.text, "utf8");
      s.disk = markOf(fs.statSync(s.file));
      // What the snapshot holds; lines queued after it are not on disk yet
      s.baseHashes = snap.hashes;
      s.baseMeta = snap.meta;
      this.stats.snapshots++;
      this.stats.bytesWritten += bytes;
      if (snap.migrateFrom) {
        // The new file reads back the same: the old one is no longer needed
        fs.rmSync(snap.migrateFrom, { force: true });
      }
      return;
    }
    fs.rmSync(tmp, { force: true });
    const mineSnap = replaySessionLog(snap.text) as ReplayResult;
    const { buf, st } = readWholeSync(s.file);
    // Compared whole: this process has not seen the file
    s.disk = undefined;
    const theirs = this.readTheirs(s, st, buf);
    if (!theirs || !isPrefix(theirs.hashes, s.itemHashes)) {
      if (theirs && isPrefix(s.itemHashes, theirs.hashes)) {
        // Behind the file, adding no turn: take the file, keep our fields
        this.takeTheirItems(s, theirs, st);
        this.mergeFieldsOverFile(s, theirs);
        this.appendLocked(s);
        return;
      }
      // The file has turns this version does not (or cannot be read): this
      // version is saved as a copy, and the file is left as it is
      this.forkLocked(s, mineSnap.items);
      return;
    }
    // This version continues the file: what differs is appended
    s.disk = markOf(st);
    s.baseHashes = theirs.hashes;
    s.baseMeta = theirs.meta;
    const items = new Map<string, string>();
    for (let i = 0; i < s.itemHashes.length; i++) {
      if (i < theirs.hashes.length && theirs.hashes[i] === s.itemHashes[i]) {
        continue;
      }
      const queued = s.pendingOps.get(`i:${i}`);
      items.set(
        `i:${i}`,
        queued ?? line({ t: "item", i, v: mineSnap.items[i] }),
      );
    }
    for (const key of [...s.pendingOps.keys()]) {
      if (key.startsWith("i:")) s.pendingOps.delete(key);
    }
    for (const [k, l] of items) s.pendingOps.set(k, l);
    this.mergeFieldsOverFile(s, theirs);
    this.appendLocked(s);
  }

  /**
   * Fields when this process's version meets a file it had not read: its own
   * values are written where they differ, and fields only the file has are
   * taken from it.
   */
  private mergeFieldsOverFile(s: LogState, theirs: Theirs): void {
    const ctx = this.encodeContext(s);
    for (const [k, json] of s.metaJson) {
      if (s.pendingOps.has(`m:${k}`) || theirs.meta.get(k) === json) continue;
      s.pendingOps.set(
        `m:${k}`,
        line({ t: "meta", k, v: encodeItem(JSON.parse(json), ctx) }),
      );
    }
    for (const [k, json] of theirs.meta) {
      if (!s.metaJson.has(k) && !s.pendingOps.has(`m:${k}`)) {
        s.metaJson.set(k, json);
        s.metaBytes.set(k, theirs.metaBytes.get(k) ?? 0);
      }
    }
    this.writePendingBlobsSync(s);
  }

  private async writeBlob(
    s: LogState,
    hash: string,
    text: string,
  ): Promise<void> {
    const dest = path.join(s.blobDir, hash);
    try {
      await fs.promises.access(dest);
      return; // content-addressed: present means identical
    } catch {
      // not there yet
    }
    if (s.linkFrom) {
      try {
        await fs.promises.link(path.join(s.linkFrom, hash), dest);
        return;
      } catch {
        // not in the parent, or links not supported: write it
      }
    }
    const tmp = `${dest}.${process.pid}.tmp`;
    await fs.promises.writeFile(tmp, text, { encoding: "utf8", mode: 0o600 });
    try {
      await fs.promises.rename(tmp, dest);
    } catch (error) {
      await fs.promises.rm(tmp, { force: true });
      // Another process wrote the same content first
      if (!fs.existsSync(dest)) throw error;
    }
    this.stats.blobsWritten++;
    this.stats.blobBytesWritten += Buffer.byteLength(text, "utf8");
  }

  /** Blobs queued since the last write, before any line that refers to them. */
  private writePendingBlobsSync(s: LogState): void {
    for (const [hash, text] of s.pendingBlobs) {
      this.writeBlobSync(s, hash, text);
      s.pendingBlobs.delete(hash);
    }
  }

  private writeBlobSync(s: LogState, hash: string, text: string): void {
    fs.mkdirSync(s.blobDir, { recursive: true, mode: 0o700 });
    const dest = path.join(s.blobDir, hash);
    if (fs.existsSync(dest)) return;
    if (s.linkFrom) {
      try {
        fs.linkSync(path.join(s.linkFrom, hash), dest);
        return;
      } catch {
        // not in the parent: write it
      }
    }
    const tmp = `${dest}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, text, { encoding: "utf8", mode: 0o600 });
    try {
      fs.renameSync(tmp, dest);
    } catch (error) {
      fs.rmSync(tmp, { force: true });
      if (!fs.existsSync(dest)) throw error;
    }
    this.stats.blobsWritten++;
    this.stats.blobBytesWritten += Buffer.byteLength(text, "utf8");
  }

  private readsBackAs(file: string, blobDir: string, expect: Session): boolean {
    try {
      const replay = replaySessionLog(fs.readFileSync(file, "utf8"));
      if ("reason" in replay || replay.torn || replay.badLines) return false;
      const stats: DecodeStats = { missing: new Set() };
      const back = sessionFromReplay(replay, blobReader(blobDir), stats);
      if (stats.missing.size) return false;
      return stableStringify(back) === stableStringify(expect);
    } catch {
      return false;
    }
  }

  /**
   * Rewrites the log as a snapshot of what it holds now. Only a file exactly
   * as this process left it is compacted, and it is put in place holding
   * the lock only if nobody wrote it meanwhile: compaction never takes in,
   * or drops, another process's lines.
   */
  private async compact(s: LogState): Promise<void> {
    const mark = s.disk;
    if (!mark) return;
    let read: { buf: Buffer; st: fs.Stats };
    try {
      read = await readWhole(s.file);
    } catch {
      return;
    }
    if (!sameMark(mark, read.st)) return; // the next write catches up first
    const replay = replaySessionLog(read.buf.toString("utf8"));
    if ("reason" in replay) return;
    let text = headerLine(s.sessionId);
    for (const k of SESSION_META_ORDER) {
      if (!replay.meta.has(k)) continue;
      text += line({ t: "meta", k, v: replay.meta.get(k) });
    }
    replay.items.forEach((item, i) => {
      text += line({ t: "item", i, v: item });
    });
    if (s.dropped || this.hasPending(s)) {
      // New changes arrived while reading: compact on a later turn
      if (!s.dropped) s.compactQueued = true;
      return;
    }
    s.inflight = { snapshotText: text };
    const tmp = `${s.file}.${process.pid}.${++revCounter}.tmp`;
    await fs.promises.writeFile(tmp, text, { encoding: "utf8", mode: 0o600 });
    const file = s.file;
    await withFileLock(
      this.lockPath(s),
      () => {
        let now: fs.Stats | undefined;
        try {
          now = fs.statSync(file);
        } catch {
          now = undefined;
        }
        if (s.dropped || s.file !== file || !now || !sameMark(s.disk, now)) {
          fs.rmSync(tmp, { force: true });
          return;
        }
        renameWithRetrySync(tmp, file);
        s.disk = markOf(fs.statSync(file));
        const bytes = Buffer.byteLength(text, "utf8");
        this.stats.compactions++;
        this.stats.snapshots++;
        this.stats.bytesWritten += bytes;
        // Changes queued while the snapshot was written go after it
        s.logBytes =
          s.disk.size + Buffer.byteLength(this.pendingOpsText(s), "utf8");
      },
      { waitMs: SESSION_LOCK_WAIT_MS, what: `session ${s.sessionId}` },
    );
    s.inflight = undefined;
  }
}

function renameWithRetrySync(from: string, to: string): void {
  let wait = 10;
  for (let attempt = 1; ; attempt++) {
    try {
      fs.renameSync(from, to);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? "";
      if (
        process.platform !== "win32" ||
        !["EPERM", "EBUSY", "EACCES"].includes(code) ||
        attempt >= 5
      ) {
        try {
          fs.rmSync(from, { force: true });
        } catch {
          // nothing more to clean up
        }
        throw error;
      }
      sleepSync(wait);
      wait *= 2;
    }
  }
}

async function renameWithRetry(from: string, to: string): Promise<void> {
  let wait = 10;
  for (let attempt = 1; ; attempt++) {
    try {
      await fs.promises.rename(from, to);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? "";
      if (
        process.platform !== "win32" ||
        !["EPERM", "EBUSY", "EACCES"].includes(code) ||
        attempt >= 5
      ) {
        throw error;
      }
      await new Promise((r) => setTimeout(r, wait));
      wait *= 2;
    }
  }
}

/** JSON with object keys sorted, for comparing two sessions. */
/** Bytes of the given blobs in `dir`; one not stored counts 0. */
function storedBlobBytes(dir: string, hashes: Iterable<string>): number {
  let bytes = 0;
  for (const hash of hashes) {
    try {
      bytes += fs.statSync(path.join(dir, hash)).size;
    } catch {
      // missing: read as a marker, takes no space
    }
  }
  return bytes;
}

export function stableStringify(value: unknown): string {
  return JSON.stringify(value, (_k, v) => {
    if (v && typeof v === "object" && !Array.isArray(v)) {
      return Object.fromEntries(
        Object.keys(v)
          .sort()
          .map((k) => [k, v[k]]),
      );
    }
    return v;
  });
}
