/**
 * Records each live session's status in core, so other windows and the
 * session list can show it (plans/design/session-runtime.md, section 5,
 * "Where it is stored").
 *
 * One subscriber diffs `deriveStatus` per live runtime and writes on
 * transitions only:
 *   - a status is never written twice in a row for a session;
 *   - writes for one session are at least `minIntervalMs` apart (1 s), the
 *     first change of a burst goes at once and the last one follows when
 *     the interval has passed;
 *   - the end of a turn (done, failed, stopped, paused) is written at once,
 *     and a runtime that closes writes its last status once;
 *   - an empty new session is never written.
 *
 * The first sight of a session, when the writer starts or when it is opened,
 * only records what it already is: it is not a transition. Its stored status
 * may be another window's, which knows more than this one's derived from a
 * file. For the same reason a session that closes without having changed here
 * is not written as a change. But a stored status that says it goes on
 * (working, needs-you, queued, paused) while its file says it ended may be left
 * over from a window that is gone: it is handed to `correctStatus`, once when
 * it is found and again at the close, and core corrects it unless another
 * window or terminal agent has the session open.
 *
 * A status of the session on screen also removes the mark of a chat off screen
 * (`backgroundRecord.ts`) an earlier window may have left on it: it is not one any
 * more, and must not be taken for one after a crash.
 *
 * Core stores every status but `new` (core `SessionStatus`), which is never
 * written: a session with no messages has no file.
 *
 * Started once per window by `useSessionHousekeeping`. Each transition writes
 * the `sessions.json` entry and a meta line in the session's log. With the log
 * off only the entry is written: the whole `.json` is not rewritten for it, and
 * gets the status with its next save.
 */
import type { SessionStatus as CoreSessionStatus } from "core";
import type { IIdeMessenger } from "../../context/IdeMessenger";
import type { RootState } from "../store";
import { selectLiveRuntimeIds, selectRuntime } from "./scope";
import {
  deriveStatus,
  liveFlagsOf,
  type LiveFlags,
  type SessionStatus,
} from "./status";
import type { SessionRuntime } from "./runtime";

export type DurableStatus = Exclude<SessionStatus, "new">;

// Fails to compile unless core holds exactly the statuses the writer writes
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
const _sameStatuses: Same<DurableStatus, CoreSessionStatus> = true;
void _sameStatuses;

/** What core can hold for a status, or undefined when nothing is written */
export function durableStatus(s: SessionStatus): DurableStatus | undefined {
  return s === "new" ? undefined : s;
}

/** Where a status goes: the one place that talks to core */
export interface StatusSink {
  writeStatus(
    sessionId: string,
    status: DurableStatus,
    at: number,
    onScreen: boolean,
  ): void | Promise<void>;
  /** Corrects a stored status left over from a window that is gone */
  correctStatus?(
    sessionId: string,
    status: DurableStatus,
    at: number,
  ): void | Promise<void>;
}

/**
 * The binding to core: `history/setRunFields` with the status and when it
 * changed. Core writes it through the path a save takes, and answers
 * `undefined` for a session it does not list (not saved yet, deleted, in the
 * trash) without writing anything, so a late status cannot bring a session
 * back. It keeps that status for the session's first save, so it counts as
 * written. An error rejects: the writer then keeps the status as unwritten, and
 * the next change tries again.
 */
export function coreStatusSink(ideMessenger: IIdeMessenger): StatusSink {
  return {
    async writeStatus(sessionId, status, at, onScreen) {
      const reply = await ideMessenger.request("history/setRunFields", {
        id: sessionId,
        fields: {
          status,
          statusAt: at,
          ...(onScreen && { background: null }),
        },
      });
      if (reply.status !== "success") throw new Error(reply.error);
    },
    async correctStatus(sessionId, status, at) {
      const reply = await ideMessenger.request("history/setRunFields", {
        id: sessionId,
        fields: { status, statusAt: at },
        onlyLeftOver: true,
      });
      if (reply.status !== "success") throw new Error(reply.error);
    },
  };
}

export interface StatusWriterStore {
  getState(): RootState;
  subscribe(listener: () => void): () => void;
}

export interface StatusWriterOptions {
  /** Least time between two writes for one session. Default 1000 */
  minIntervalMs?: number;
  now?: () => number;
  /** Work outside the store that keeps a session busy. Default: the registries */
  liveFlags?: (runtime: SessionRuntime) => LiveFlags;
}

export interface StatusWriter {
  /** Looks at the store now; called by the subscription on every change */
  check(): void;
  /** Writes whatever is held back */
  flush(): void;
  /** Stops listening and flushes */
  dispose(): void;
}

interface Entry {
  /** What core holds, as far as this writer knows (written, or found at first sight) */
  known: DurableStatus | undefined;
  /** The derived status at the last look */
  seen: SessionStatus;
  /** Its status changed in this window */
  changed?: boolean;
  /** A status left over from another window was handed to `correctStatus` */
  corrected?: boolean;
  pending?: { status: DurableStatus; at: number };
  timer?: ReturnType<typeof setTimeout>;
  lastWriteAt?: number;
}

const TURN_END = new Set<SessionStatus>([
  "done",
  "failed",
  "stopped",
  "paused",
]);

/** A stored status that says the session goes on */
const GOES_ON = new Set<SessionStatus | undefined>([
  "working",
  "needs-you",
  "queued",
  "paused",
]);

/** What a closed runtime reads as: its work was aborted */
function statusAtClose(seen: SessionStatus): SessionStatus {
  return seen === "working" ||
    seen === "queued" ||
    seen === "needs-you" ||
    seen === "paused"
    ? "stopped"
    : seen;
}

export function startStatusWriter(
  store: StatusWriterStore,
  sink: StatusSink,
  options: StatusWriterOptions = {},
): StatusWriter {
  const minIntervalMs = options.minIntervalMs ?? 1000;
  const now = options.now ?? Date.now;
  const liveFlags = options.liveFlags ?? liveFlagsOf;
  const entries = new Map<string, Entry>();

  function write(id: string, e: Entry): void {
    if (e.timer) clearTimeout(e.timer);
    e.timer = undefined;
    const p = e.pending;
    e.pending = undefined;
    if (!p || p.status === e.known) return;
    const before = e.known;
    e.known = p.status;
    e.lastWriteAt = now();
    const failed = () => {
      // Unwritten: the next change looks different from what core holds
      if (e.known === p.status) e.known = before;
    };
    const onScreen = store.getState().session.id === id;
    try {
      void Promise.resolve(
        sink.writeStatus(id, p.status, p.at, onScreen),
      ).catch(failed);
    } catch {
      failed();
    }
  }

  function change(id: string, e: Entry, status: SessionStatus, at: number) {
    const durable = durableStatus(status);
    if (durable === undefined || durable === e.known) {
      // Back to what core holds, or nothing to write: drop what was held
      if (e.timer) clearTimeout(e.timer);
      e.timer = undefined;
      e.pending = undefined;
      return;
    }
    e.pending = { status: durable, at };
    const since = e.lastWriteAt === undefined ? Infinity : at - e.lastWriteAt;
    if (TURN_END.has(status) || since >= minIntervalMs) {
      write(id, e);
    } else if (!e.timer) {
      e.timer = setTimeout(() => write(id, e), minIntervalMs - since);
    }
  }

  function correct(id: string, e: Entry, stored: RootState, at: number): void {
    const status = durableStatus(e.seen);
    if (e.changed || !status || GOES_ON.has(status)) return;
    const listed = stored.session.allSessionMetadata.find(
      (m) => m.sessionId === id,
    );
    if (!GOES_ON.has(listed?.status)) return;
    e.corrected = true;
    // Not corrected: it is tried again when the session closes or is opened
    void Promise.resolve(sink.correctStatus?.(id, status, at)).catch(() => {});
  }

  let lastList: unknown;

  function look(): void {
    const state = store.getState();
    // The list arrives after the first session does
    const listChanged = state.session.allSessionMetadata !== lastList;
    lastList = state.session.allSessionMetadata;
    const liveIds = new Set(selectLiveRuntimeIds(state));
    const at = now();
    for (const id of liveIds) {
      const rt = selectRuntime(state, id);
      if (!rt) continue;
      const status = deriveStatus(rt, liveFlags(rt));
      const e = entries.get(id);
      if (!e) {
        const first = { known: durableStatus(status), seen: status };
        entries.set(id, first);
        correct(id, first, state, at);
        continue;
      }
      if (e.seen === status) {
        if (listChanged && !e.corrected) correct(id, e, state, at);
        continue;
      }
      e.seen = status;
      e.changed = true;
      change(id, e, status, at);
    }
    for (const [id, e] of entries) {
      if (liveIds.has(id)) continue;
      if (e.changed) {
        change(id, e, statusAtClose(e.seen), at);
        write(id, e);
      } else {
        correct(id, e, state, at);
      }
      entries.delete(id);
    }
  }

  look();
  const unsubscribe = store.subscribe(look);
  return {
    check: look,
    flush: () => {
      for (const [id, e] of entries) write(id, e);
    },
    dispose: () => {
      unsubscribe();
      for (const [id, e] of entries) write(id, e);
      entries.clear();
    },
  };
}
