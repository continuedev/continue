/**
 * Session leases (#868) with the append-only session log (#869): every save
 * to the log, the webview's mid-turn checkpoints (`history/saveDelta`)
 * included, records the session as open, so a cleanup run elsewhere leaves
 * it alone; and a turn that saves every few seconds does not rewrite the
 * lease file each time.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { v4 as uuidv4 } from "uuid";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ChatHistoryItem, Session } from "../index.js";

import { HistoryManager } from "./history.js";
import { saveNeedsFull } from "./sessionLog.js";
import {
  closeSession,
  isLeaseHeartbeatRunning,
  LEASE_HEARTBEAT_MS,
  LEASE_REFRESH_MS,
  LEASE_SILENT_MS,
  leaseDir,
  markSessionOpen,
  OPEN_WITHIN_MS,
  openSession,
  openSessions,
  ownOpenSessions,
  refreshOpenSessions,
  resetOwnLease,
} from "./sessionLeases.js";

function user(text: string): ChatHistoryItem {
  return { message: { role: "user", content: text }, contextItems: [] };
}

function assistant(text: string): ChatHistoryItem {
  return { message: { role: "assistant", content: text }, contextItems: [] };
}

function session(history: ChatHistoryItem[]): Session {
  return {
    sessionId: uuidv4(),
    title: "t",
    workspaceDirectory: "/ws",
    history,
  };
}

let root: string;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "session-leases-"));
  resetOwnLease();
});
afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
  resetOwnLease();
});

function ownLeaseFile(): string {
  const dir = leaseDir(root);
  const [name] = fs.readdirSync(dir).filter((n) => n.endsWith(".json"));
  return path.join(dir, name);
}

function recorded(): Record<string, number> {
  return JSON.parse(fs.readFileSync(ownLeaseFile(), "utf8")).sessions;
}

describe("markSessionOpen refresh", () => {
  it("does not rewrite the record for the newest session within the refresh interval", () => {
    const t0 = 1_000_000;
    markSessionOpen("a", { root, now: t0 });
    markSessionOpen("a", { root, now: t0 + 3_000 });
    markSessionOpen("a", { root, now: t0 + LEASE_REFRESH_MS - 1 });
    expect(recorded()).toEqual({ a: t0 });
  });

  it("rewrites it once the interval has passed", () => {
    const t0 = 1_000_000;
    markSessionOpen("a", { root, now: t0 });
    markSessionOpen("a", { root, now: t0 + LEASE_REFRESH_MS });
    expect(recorded()).toEqual({ a: t0 + LEASE_REFRESH_MS });
  });

  it("writes at once when another session becomes the newest", () => {
    const t0 = 1_000_000;
    markSessionOpen("a", { root, now: t0 });
    markSessionOpen("b", { root, now: t0 + 1_000 });
    markSessionOpen("a", { root, now: t0 + 2_000 });
    expect(recorded()).toEqual({ a: t0 + 2_000, b: t0 + 1_000 });
  });

  it("writes again when the record was deleted", () => {
    const t0 = 1_000_000;
    markSessionOpen("a", { root, now: t0 });
    fs.rmSync(ownLeaseFile());
    markSessionOpen("a", { root, now: t0 + 1_000 });
    expect(recorded()).toEqual({ a: t0 + 1_000 });
  });
});

describe("saves to the session log record the session as open", () => {
  // HistoryManager records leases under the global folder (the test one)
  function openNow(id: string): boolean {
    return openSessions().has(id);
  }

  it("a whole-session save to the log", async () => {
    const m = new HistoryManager();
    m.setSessionLog(true);
    const s = session([user("q")]);
    m.save(s);
    await m.flush(s.sessionId);
    expect(openNow(s.sessionId)).toBe(true);
  });

  it("a mid-turn delta save makes its session the newest again", async () => {
    const m = new HistoryManager();
    m.setSessionLog(true);
    const s = session([user("q")]);
    const { rev } = m.save(s);
    // Another session saved after it: s is no longer this process's newest
    const other = session([user("other")]);
    m.save(other);
    const before = openSessions().get(s.sessionId)!.at;

    const result = m.saveDelta({
      sessionId: s.sessionId,
      baseRev: rev!,
      length: 2,
      items: [{ index: 1, item: assistant("partial") }],
      meta: { title: s.title, workspaceDirectory: s.workspaceDirectory },
    });
    expect(saveNeedsFull(result)).toBeFalsy();
    await m.flush();
    const lease = openSessions().get(s.sessionId)!;
    expect(lease.at).toBeGreaterThanOrEqual(before);
    const own = [...openSessions().values()].filter(
      (l) => l.pid === process.pid,
    );
    const newest = Math.max(...own.map((l) => l.at));
    expect(lease.at).toBe(newest);
  });
});

describe("the open set (openSession / closeSession)", () => {
  const t0 = 1_000_000_000;
  const later = t0 + OPEN_WITHIN_MS + 60_000;

  it("keeps two sessions of one process open when neither was saved for over 2 hours", () => {
    openSession("a", { root, now: t0 });
    openSession("b", { root, now: t0 + 1_000 });
    const open = openSessions({ root, now: later });
    expect(open.has("a")).toBe(true);
    expect(open.has("b")).toBe(true);
  });

  it("closing one makes only that one closed, for this reader and for an older one", () => {
    openSession("a", { root, now: t0 });
    openSession("b", { root, now: t0 + 1_000 });
    closeSession("a", { now: t0 + 2_000 });
    const open = openSessions({ root, now: later });
    expect(open.has("a")).toBe(false);
    expect(open.has("b")).toBe(true);
    // An older build reads `sessions` only: the closed one is gone from it
    expect(Object.keys(recorded())).toEqual(["b"]);
  });

  it("an implicit entry of a process with an open set needs a recent touch", () => {
    openSession("a", { root, now: t0 });
    markSessionOpen("renamed", { root, now: t0 + 1_000 });
    expect(openSessions({ root, now: t0 + 2_000 }).has("renamed")).toBe(true);
    // Newest, but the process says what it holds: not open any more
    expect(openSessions({ root, now: later }).has("renamed")).toBe(false);
    expect(openSessions({ root, now: later }).has("a")).toBe(true);
  });

  it("sweeps the open set of a process that is gone", () => {
    openSession("a", { root, now: t0 });
    const file = ownLeaseFile();
    const open = openSessions({ root, now: t0, alive: () => false });
    expect(open.size).toBe(0);
    expect(fs.existsSync(file)).toBe(false);
  });

  it("on another machine only recent use counts, open set or not", () => {
    openSession("a", { root, now: t0 });
    const file = ownLeaseFile();
    const lease = JSON.parse(fs.readFileSync(file, "utf8"));
    lease.host = "elsewhere";
    fs.writeFileSync(
      path.join(leaseDir(root), "elsewhere-1.json"),
      JSON.stringify(lease),
    );
    fs.rmSync(file);
    expect(openSessions({ root, now: t0 + 1_000 }).has("a")).toBe(true);
    expect(openSessions({ root, now: later }).has("a")).toBe(false);
  });

  it("a refresh touches every open session, and the heartbeat stops with the last close", () => {
    expect(isLeaseHeartbeatRunning()).toBe(false);
    openSession("a", { root, now: t0 });
    openSession("b", { root, now: t0 });
    expect(isLeaseHeartbeatRunning()).toBe(true);
    refreshOpenSessions({ now: t0 + LEASE_HEARTBEAT_MS });
    expect(recorded()).toEqual({
      a: t0 + LEASE_HEARTBEAT_MS,
      b: t0 + LEASE_HEARTBEAT_MS,
    });
    closeSession("a");
    expect(isLeaseHeartbeatRunning()).toBe(true);
    closeSession("b");
    expect(isLeaseHeartbeatRunning()).toBe(false);
    expect(ownOpenSessions()).toEqual([]);
  });

  it("the heartbeat timer itself re-touches the open set", () => {
    vi.useFakeTimers({ now: t0 });
    try {
      openSession("a", { root });
      vi.advanceTimersByTime(LEASE_HEARTBEAT_MS);
      expect(recorded().a).toBe(t0 + LEASE_HEARTBEAT_MS);
      vi.advanceTimersByTime(LEASE_HEARTBEAT_MS);
      expect(recorded().a).toBe(t0 + 2 * LEASE_HEARTBEAT_MS);
    } finally {
      resetOwnLease();
      vi.useRealTimers();
    }
  });

  it("never drops an open session to make room for implicit ones", () => {
    openSession("held", { root, now: t0 });
    for (let i = 0; i < 60; i++) {
      markSessionOpen(`s${i}`, { root, now: t0 + 1_000 + i });
    }
    expect(recorded().held).toBe(t0);
    expect(openSessions({ root, now: later }).has("held")).toBe(true);
  });

  it("still reads a lease file written before the open set existed", () => {
    const dir = leaseDir(root);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, `${os.hostname()}-4242.json`),
      JSON.stringify({
        pid: 4242,
        host: os.hostname(),
        sessions: { old: t0, newest: t0 + 1_000 },
      }),
    );
    const open = openSessions({ root, now: later, alive: () => true });
    // As before: past 2 hours only the newest of a live process is open
    expect(open.has("newest")).toBe(true);
    expect(open.has("old")).toBe(false);
    expect(
      openSessions({ root, now: t0 + 2_000, alive: () => true }).has("old"),
    ).toBe(true);
  });
});

describe("a killed process whose id another program has now", () => {
  const now = Date.now();
  /** The record a kill left, under the id of a process that runs */
  const leave = (touched: number, open?: string[]) => {
    fs.mkdirSync(leaseDir(root), { recursive: true });
    fs.writeFileSync(
      path.join(leaseDir(root), "gone.json"),
      JSON.stringify({
        pid: process.ppid,
        host: os.hostname(),
        sessions: { a: touched },
        open,
      }),
    );
  };
  const runs = (trustOpenSet: boolean) =>
    openSessions({ root, now, trustOpenSet }).has("a");
  beforeEach(() => {
    vi.spyOn(os, "uptime").mockReturnValue(10 * 60 * 60);
  });
  afterEach(() => vi.restoreAllMocks());

  it("does not run its sessions once its heartbeats are missing", () => {
    leave(now - LEASE_SILENT_MS + 1000, ["a"]);
    expect(runs(true)).toBe(true);
    leave(now - LEASE_SILENT_MS - 1000, ["a"]);
    expect(runs(true)).toBe(false);
    // A cleanup or a delete stays careful: the computer may have slept
    expect(runs(false)).toBe(true);
  });

  it("does not run them when the record is from before the last boot", () => {
    leave(now - 5 * 60 * 1000, ["a"]);
    expect(runs(true)).toBe(true);
    vi.spyOn(os, "uptime").mockReturnValue(2 * 60);
    expect(runs(true)).toBe(false);
    leave(now - 5 * 60 * 1000);
    expect(runs(true)).toBe(false);
    expect(runs(false)).toBe(true);
  });
});

describe("HistoryManager and the open set", () => {
  it("archiving a session takes it out of this process's record", () => {
    const m = new HistoryManager();
    const s = session([user("q"), assistant("a")]);
    m.save(s);
    expect(openSessions().has(s.sessionId)).toBe(true);
    m.setArchived(s.sessionId, true);
    expect(openSessions().has(s.sessionId)).toBe(false);
  });

  it("a window that reads a session does not have it open for that", () => {
    const m = new HistoryManager();
    const s = session([user("q"), assistant("a")]);
    m.save(s);
    closeSession(s.sessionId);
    m.loadWithStatus(s.sessionId, { markOpen: false });
    expect(openSessions().has(s.sessionId)).toBe(false);
    // The request a window sends asks for exactly that: it reads sessions it
    // may not show, and says which one it shows with history/open
    const core = fs.readFileSync(
      path.join(import.meta.dirname, "..", "core.ts"),
      "utf8",
    );
    const at = core.indexOf('on("history/load"');
    expect(core.slice(at, at + 400)).toMatch(
      /loadWithStatus\(msg\.data\.id, \{\s*markOpen: false,?\s*\}\)/,
    );
  });

  it("closeSession writes what is queued, then closes", async () => {
    const m = new HistoryManager();
    m.setSessionLog(true);
    const s = session([user("q")]);
    m.save(s);
    m.openSession(s.sessionId);
    expect(openSessions().has(s.sessionId)).toBe(true);
    await m.closeSession(s.sessionId);
    expect(openSessions().has(s.sessionId)).toBe(false);
    expect(m.load(s.sessionId).history).toHaveLength(1);
  });

  it("closeOtherSessions drops what an earlier webview left open and keeps the named", async () => {
    const m = new HistoryManager();
    const [a, b, c] = [1, 2, 3].map(() => session([user("q")]));
    for (const s of [a, b, c]) {
      m.save(s);
      m.openSession(s.sessionId);
    }
    await m.closeOtherSessions([b.sessionId]);
    expect(ownOpenSessions()).toEqual([b.sessionId]);
    expect(openSessions().has(a.sessionId)).toBe(false);
    expect(openSessions().has(b.sessionId)).toBe(true);
    await m.closeOtherSessions([]);
    expect(ownOpenSessions()).toEqual([]);
  });
});
