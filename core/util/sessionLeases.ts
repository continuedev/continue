/**
 * Which sessions a running process has open, so that a cleanup run elsewhere
 * leaves them alone. Each process that loads or saves a session through
 * `HistoryManager` (a VS Code window, the terminal agent, a subagent or loop
 * run inside either) keeps one small file,
 * `<global folder>/sessions-open/<host>-<pid>.json`, listing the sessions it
 * touched and when.
 *
 * Two ways a session gets into that file:
 *
 * - `openSession` puts it in the process's open set (`open` in the file). A
 *   session in the open set of a live process on this machine is open,
 *   however long ago it was saved and whichever session of the process was
 *   saved last. A timer re-touches every session in the set every
 *   `LEASE_HEARTBEAT_MS` while the set is not empty. `closeSession` takes it
 *   out, as do a trash, an archive and the process's exit.
 * - A load or save marks it implicitly (`markSessionOpen`), as before the open
 *   set existed: such a session counts as open when it was touched within
 *   `OPEN_WITHIN_MS`, or when it is the newest entry of a live process that
 *   has nothing in its open set.
 *
 * Files of processes that are gone are removed by the next reader. Nothing
 * here is ever a reason to fail a load or a save.
 *
 * The file stays readable by builds older than the open set: they read only
 * `sessions` and treat a session as open when it was touched within 2 hours
 * or is the newest entry of a live process. The heartbeat keeps every session
 * in the open set touched well within those 2 hours, and a closed session is
 * removed from `sessions` too, so an older reader sees the same sessions open
 * as this one does, plus at most the newest implicit entry of a process.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { getGlobalDirPath } from "./paths.js";

export const OPEN_WITHIN_MS = 2 * 60 * 60 * 1000;
/** Entries older than this are dropped from a process's own file. */
const FORGET_AFTER_MS = 24 * 60 * 60 * 1000;
/** Implicit entries kept in a process's own file (the open set is never cut). */
const MAX_ENTRIES = 50;
/**
 * A session that is already this process's newest is written again only
 * after this long. A turn saves every few seconds (STOR6 mid-turn saves);
 * the record only has to stay newer than `OPEN_WITHIN_MS`.
 */
export const LEASE_REFRESH_MS = 60 * 1000;
/**
 * How often the sessions of the open set are touched again. Far below
 * `OPEN_WITHIN_MS`, so a reader on another machine and a reader of an older
 * build, which go by the time alone, still see them as open.
 */
export const LEASE_HEARTBEAT_MS = 10 * 60 * 1000;
/**
 * A process that holds sessions open and has not touched its record for this long
 * missed several heartbeats: it was killed, and another program has its process id
 * now. Only `trustOpenSet` readers go by this. A cleanup or a delete does not: a
 * computer that slept makes the record of a live process look as old.
 */
export const LEASE_SILENT_MS = 3 * LEASE_HEARTBEAT_MS;
/** Between the clock and the uptime, when a record is compared with the last boot */
const BOOT_MARGIN_MS = 60 * 1000;

interface LeaseFile {
  pid: number;
  host: string;
  /** sessionId -> last load, save or heartbeat, epoch ms. */
  sessions: Record<string, number>;
  /**
   * The sessions this process holds open (`openSession`), each also listed in
   * `sessions`. Absent in files written before the open set existed.
   */
  open?: string[];
}

export function leaseDir(root: string = getGlobalDirPath()): string {
  return path.join(root, "sessions-open");
}

function safeHost(): string {
  return os.hostname().replace(/[^A-Za-z0-9.-]/g, "_") || "host";
}

let own: LeaseFile | undefined;
let ownFile: string | undefined;
/** This process's open set (`open` in its file). */
const openSet = new Set<string>();
let heartbeat: ReturnType<typeof setInterval> | undefined;
let exitHookAdded = false;

/** True when `sessionId` is the newest entry of `lease`. */
function isNewest(lease: LeaseFile, sessionId: string): boolean {
  const at = lease.sessions[sessionId];
  if (at === undefined) return false;
  return Object.values(lease.sessions).every((other) => other <= at);
}

interface WriteOptions {
  root?: string;
  now?: number;
  pid?: number;
}

/** The own record for this pid and folder, started afresh when either changed. */
function ownFor(options: WriteOptions): { lease: LeaseFile; file: string } {
  const pid = options.pid ?? process.pid;
  const file = path.join(leaseDir(options.root), `${safeHost()}-${pid}.json`);
  if (!own || own.pid !== pid) {
    own = { pid, host: os.hostname(), sessions: {} };
    openSet.clear();
  }
  return { lease: own, file };
}

/** Writes the own record: the open set whole, then the newest implicit entries. */
function writeOwn(lease: LeaseFile, file: string, now: number): void {
  for (const id of openSet) lease.sessions[id] ??= now;
  const implicit = Object.entries(lease.sessions)
    .filter(([id, at]) => !openSet.has(id) && now - at < FORGET_AFTER_MS)
    .sort((a, b) => b[1] - a[1])
    .slice(0, MAX_ENTRIES);
  lease.sessions = Object.fromEntries([
    ...[...openSet].map((id) => [id, lease.sessions[id]] as const),
    ...implicit,
  ]);
  lease.open = [...openSet];
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${now}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(lease), { mode: 0o600 });
  fs.renameSync(tmp, file);
  ownFile = file;
  addExitHook();
}

/** On exit the process's record goes: nothing it had is open any more. */
function addExitHook(): void {
  if (exitHookAdded) return;
  exitHookAdded = true;
  process.once("exit", () => {
    try {
      if (ownFile && own?.pid === process.pid) fs.rmSync(ownFile);
    } catch {
      // the next reader removes it once the process is gone
    }
  });
}

/** Records that this process has `sessionId` open (a load or a save). Best effort. */
export function markSessionOpen(
  sessionId: string,
  options: WriteOptions = {},
): void {
  try {
    const now = options.now ?? Date.now();
    const { lease, file } = ownFor(options);
    if (
      ownFile === file &&
      isNewest(lease, sessionId) &&
      now - lease.sessions[sessionId] < LEASE_REFRESH_MS &&
      fs.existsSync(file)
    ) {
      // Already recorded as this process's newest, and recently
      return;
    }
    lease.sessions[sessionId] = now;
    writeOwn(lease, file, now);
  } catch {
    // a session that cannot be marked is still loaded and saved
  }
}

/**
 * Puts `sessionId` in this process's open set: it counts as open for as long
 * as this process runs, until `closeSession`. Starts the heartbeat. Best
 * effort.
 */
export function openSession(
  sessionId: string,
  options: WriteOptions = {},
): void {
  try {
    const now = options.now ?? Date.now();
    const { lease, file } = ownFor(options);
    openSet.add(sessionId);
    lease.sessions[sessionId] = now;
    writeOwn(lease, file, now);
    startHeartbeat();
  } catch {
    // the implicit mark of the next load or save still applies
  }
}

/**
 * Takes `sessionId` out of this process's record, open set and implicit
 * entry alike, so another process no longer sees it as open here (the
 * person left it, it was moved to the trash or archived). Stops the heartbeat
 * when the open set is empty. Best effort.
 */
export function closeSession(
  sessionId: string,
  options: WriteOptions = {},
): void {
  try {
    const wasOpen = openSet.delete(sessionId);
    if (openSet.size === 0) stopHeartbeat();
    if (!own || !ownFile) return;
    if (!wasOpen && own.sessions[sessionId] === undefined) return;
    delete own.sessions[sessionId];
    writeOwn(own, ownFile, options.now ?? Date.now());
  } catch {
    // the implicit entry ages out by itself
  }
}

/** Drops `sessionId` from this process's record (it was moved to the trash). */
export function forgetSessionOpen(sessionId: string): void {
  closeSession(sessionId);
}

/** The sessions in this process's open set. */
export function ownOpenSessions(): string[] {
  return [...openSet];
}

/**
 * Touches every session of the open set again and writes the record. The
 * heartbeat calls it; tests call it with a clock of their own.
 */
export function refreshOpenSessions(options: { now?: number } = {}): void {
  try {
    if (openSet.size === 0 || !own || !ownFile) {
      stopHeartbeat();
      return;
    }
    const now = options.now ?? Date.now();
    for (const id of openSet) own.sessions[id] = now;
    writeOwn(own, ownFile, now);
  } catch {
    // tried again at the next beat
  }
}

function startHeartbeat(): void {
  if (heartbeat) return;
  heartbeat = setInterval(() => refreshOpenSessions(), LEASE_HEARTBEAT_MS);
  // The heartbeat never keeps a process alive on its own
  heartbeat.unref?.();
}

function stopHeartbeat(): void {
  if (!heartbeat) return;
  clearInterval(heartbeat);
  heartbeat = undefined;
}

/** True while the heartbeat timer runs (for tests). */
export function isLeaseHeartbeatRunning(): boolean {
  return heartbeat !== undefined;
}

/** Forget this process's own record and open set (for tests). */
export function resetOwnLease(): void {
  own = undefined;
  ownFile = undefined;
  openSet.clear();
  stopHeartbeat();
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM: it exists, it is someone else's
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

export interface OpenSession {
  pid: number;
  host: string;
  at: number;
}

/**
 * Sessions open in a running process, keyed by session id. `exceptPid`
 * leaves out one process (a cleanup run's own, when it should not count).
 */
export function openSessions(
  options: {
    root?: string;
    now?: number;
    exceptPid?: number;
    /**
     * For who may be running a session now. A process that has sessions in its
     * open set has only those open: one it merely read or saved a while ago does
     * not count. Nor does a record whose process id was taken over by another
     * program: one from before the last boot, or one without heartbeats.
     */
    trustOpenSet?: boolean;
    alive?: (pid: number) => boolean;
  } = {},
): Map<string, OpenSession> {
  const now = options.now ?? Date.now();
  const alive = options.alive ?? isAlive;
  const host = os.hostname();
  const result = new Map<string, OpenSession>();
  const dir = leaseDir(options.root);
  let names: string[];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return result;
  }
  for (const name of names) {
    if (!name.endsWith(".json")) continue;
    const file = path.join(dir, name);
    let lease: LeaseFile;
    try {
      lease = JSON.parse(fs.readFileSync(file, "utf8")) as LeaseFile;
    } catch {
      continue;
    }
    if (!lease || typeof lease.pid !== "number" || !lease.sessions) continue;
    if (lease.pid === options.exceptPid && lease.host === host) continue;
    const local = lease.host === host;
    if (local && !alive(lease.pid)) {
      try {
        fs.rmSync(file, { force: true });
      } catch {
        // another reader removed it
      }
      continue;
    }
    const held = new Set(
      Array.isArray(lease.open)
        ? lease.open.filter((id): id is string => typeof id === "string")
        : [],
    );
    const entries = Object.entries(lease.sessions).filter(
      ([, at]) => typeof at === "number",
    );
    if (options.trustOpenSet && local) {
      const touched = entries.reduce((last, e) => Math.max(last, e[1]), 0);
      const booted = now - os.uptime() * 1000 - BOOT_MARGIN_MS;
      const silent = held.size > 0 && now - touched > LEASE_SILENT_MS;
      if (touched < booted || silent) continue;
    }
    // The newest entry stands in for an open set only in a process that
    // keeps none (an older build, or a caller that only loads and saves)
    const newest =
      held.size > 0
        ? Infinity
        : entries.reduce((best, e) => (e[1] > best ? e[1] : best), -Infinity);
    for (const id of held) {
      // On another machine (a shared home folder) only recent use counts
      const at = lease.sessions[id];
      const atMs = typeof at === "number" ? at : 0;
      if (local || now - atMs < OPEN_WITHIN_MS) {
        result.set(id, { pid: lease.pid, host: lease.host, at: atMs });
      }
    }
    for (const [id, at] of entries) {
      if (held.has(id) || (options.trustOpenSet && held.size > 0)) continue;
      const open = now - at < OPEN_WITHIN_MS || (local && at === newest);
      if (open) result.set(id, { pid: lease.pid, host: lease.host, at });
    }
  }
  return result;
}
