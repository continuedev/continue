/**
 * The request cap (plans/design/session-runtime.md, section 4.4): at most
 * MAX_RUNNING_SESSIONS model requests at once across the sessions of this
 * window, one of them always free for the session on screen.
 *
 * What is counted is the chat's own model request, not a turn: a slot is held
 * from just before the request is sent until its stream ends. Tools,
 * approvals and compaction hold none. A Loop worker or a subagent has its own
 * limit (`subagentSlots`).
 *
 * - The session on screen never waits. Its request starts in the same tick,
 *   so with one session nothing here is awaited and no message is sent.
 * - A session that is not on screen may use all slots but one. Beyond that it
 *   waits its turn, first come first served, and reads as `queued`. Showing it
 *   lets its request go at once; Stop and Pause give up its place.
 * - A request goes on when its session is left. Leaving several this way can put
 *   more than MAX_RUNNING_SESSIONS in flight until they end; no new one starts
 *   in the background until there is room again.
 *
 * A model server that says how many requests it serves shares
 * `subagentServerSlots` with these requests. A subagent holds its server slot
 * for its whole run, also while it waits for an approval, so:
 *
 * - the session on screen takes its slot without waiting (`Semaphore.take`),
 *   beyond the limit if need be. It can then never wait for its own subagents,
 *   nor for a hidden chat's approval; the server queues what it cannot serve;
 * - a hidden session waits, except while its own subagents or Loop workers are
 *   live;
 * - the server's slot is taken before one of the window's. Whoever holds one of
 *   the window's is streaming and waits for nothing, so no cycle is possible.
 *
 * Imports: `streamNormalInput.ts` imports this module, so it takes only types
 * from the slices, and the action types it listens for are spelled out
 * (`sessionActionTypes.test.ts` checks them).
 */
import { createAction, type Middleware } from "@reduxjs/toolkit";
import type { IIdeMessenger } from "../../context/IdeMessenger";
import { subagentServerSlots } from "../../util/subagents/registry";
import type { AppThunkDispatch, RootState } from "../store";
import { registerRuntimeCase, type SessionRuntime } from "./runtime";
import { liveFlagsOf } from "./status";

/** Model requests at once, of which one is kept for the session on screen */
export const MAX_RUNNING_SESSIONS = 3;

/** How long a server's answer about its slots is used again */
const SERVER_LIMIT_MS = 30_000;

/** The request has to wait. `server`: for a slot of that model server */
export const waitForSlot = createAction<{ since: number; server?: string }>(
  "session/waitForSlot",
);
export const slotWaitOver = createAction("session/slotWaitOver");

registerRuntimeCase(waitForSlot, (state, { payload }) => {
  state.run = {
    ...state.run,
    waitingForSlotSince: payload.since,
    waitingForServer: payload.server,
  };
});

registerRuntimeCase(slotWaitOver, (state) => {
  if (!state.run) return;
  delete state.run.waitingForSlotSince;
  delete state.run.waitingForServer;
});

/** `go`: send it. `paused`: a pause was asked for while it waited */
export type SlotOutcome = "go" | "stopped" | "paused";

export interface SlotRequest {
  sessionId: string;
  model: { title: string; apiBase?: string };
  /** The turn's signal: the slot, or the place in the queue, goes with it */
  signal: AbortSignal;
  dispatch: AppThunkDispatch;
  getState: () => RootState;
  /** False: a pause does not end the wait, the request goes when it can */
  holdOnPause: boolean;
}

export interface Slot {
  /** Absent when the request may be sent now */
  wait?: Promise<SlotOutcome>;
  /** Call on every way out. Calling it again does nothing */
  release: () => void;
}

interface Entry extends SlotRequest {
  outcome?: SlotOutcome;
  /** Aborts when `outcome` is set, which ends whatever `enter` awaits */
  settled: AbortController;
  entering: boolean;
  released: boolean;
  releaseServer?: () => void;
  askedServer?: boolean;
}

function runtimeOf(entry: SlotRequest): SessionRuntime | undefined {
  const { session, runtimes } = entry.getState();
  return session.id === entry.sessionId
    ? session
    : runtimes?.parked[entry.sessionId];
}

const inBackground = (entry: SlotRequest): boolean =>
  !!entry.getState().runtimes?.parked[entry.sessionId];

function hasOwnWork(entry: SlotRequest): boolean {
  const runtime = runtimeOf(entry);
  if (!runtime) return false;
  const live = liveFlagsOf(runtime);
  return live.subagentsLive || live.loopWorkersLive;
}

function onceAborted(signal: AbortSignal): Promise<undefined> {
  return new Promise((resolve) => {
    if (signal.aborted) resolve(undefined);
    else signal.addEventListener("abort", () => resolve(undefined));
  });
}

let lastSince = 0;
/** Never the same twice, so the order of two waits can be read from it */
function nextSince(): number {
  lastSince = Math.max(Date.now(), lastSince + 1);
  return lastSince;
}

/** The slots of one window */
export class RequestSlots {
  /** Requests being sent or streaming */
  private readonly running = new Set<Entry>();
  /** Requests of hidden sessions that have not been let through */
  private readonly entering = new Set<Entry>();
  /** Those of them that wait for one of the window's slots, in order */
  private queue: Entry[] = [];
  private readonly limits = new Map<
    string,
    { at: number; limit: Promise<number | undefined> }
  >();

  constructor(private readonly ideMessenger: IIdeMessenger) {}

  /** How many requests hold a slot */
  get inFlight(): number {
    return this.running.size;
  }

  request(input: SlotRequest): Slot {
    const entry: Entry = {
      ...input,
      settled: new AbortController(),
      entering: false,
      released: false,
    };
    // Aborts come from inside a reducer, where nothing may be dispatched or
    // read, so what follows from one waits for the end of the dispatch
    const onAbort = () => {
      this.settle(entry, "stopped");
      queueMicrotask(release);
    };
    const release = () => {
      input.signal.removeEventListener("abort", onAbort);
      this.release(entry);
    };
    input.signal.addEventListener("abort", onAbort, { once: true });

    const free =
      !inBackground(entry) || (!entry.model.apiBase && this.hasRoom());
    if (free) {
      this.start(entry);
      this.shareServer(entry);
      return { release };
    }
    entry.entering = true;
    this.entering.add(entry);
    return { wait: this.enter(entry), release };
  }

  /**
   * Looks again after something changed: a session was shown or left, a pause
   * was asked for, a slot came free.
   */
  update(): void {
    for (const entry of [...this.entering]) {
      if (entry.outcome) continue;
      if (!inBackground(entry)) this.start(entry);
      else if (this.shouldHold(entry) && this.isMarked(entry)) {
        this.settle(entry, "paused");
      }
    }
    this.queue = this.queue.filter((entry) => !entry.outcome);
    while (this.queue.length > 0 && this.hasRoom()) {
      this.start(this.queue.shift()!);
    }
    for (const entry of this.running) this.shareServer(entry);
  }

  private hasRoom(): boolean {
    let background = 0;
    for (const entry of this.running) if (inBackground(entry)) background++;
    return background < MAX_RUNNING_SESSIONS - 1;
  }

  private settle(entry: Entry, outcome: SlotOutcome): void {
    if (entry.outcome) return;
    entry.outcome = outcome;
    entry.settled.abort();
  }

  private start(entry: Entry): void {
    this.running.add(entry);
    this.settle(entry, "go");
  }

  private release(entry: Entry): void {
    if (entry.released) return;
    entry.released = true;
    this.settle(entry, "stopped");
    this.running.delete(entry);
    entry.releaseServer?.();
    entry.releaseServer = undefined;
    this.update();
  }

  private async enter(entry: Entry): Promise<SlotOutcome> {
    const { signal } = entry.settled;
    try {
      const { apiBase, title } = entry.model;
      if (apiBase) {
        const limit = await Promise.race([
          this.serverLimit(title),
          onceAborted(signal),
        ]);
        if (limit && !entry.outcome) {
          const slots = subagentServerSlots(apiBase, limit);
          if (hasOwnWork(entry)) {
            entry.releaseServer = slots.take();
          } else {
            if (!slots.free) this.mark(entry, apiBase);
            // Rejects when the wait was settled another way
            entry.releaseServer = await slots
              .acquire(signal)
              .catch(() => undefined);
          }
        }
      }
      if (!entry.outcome) {
        if (this.queue.length === 0 && this.hasRoom()) {
          this.start(entry);
        } else {
          this.queue.push(entry);
          this.mark(entry);
          await onceAborted(signal);
        }
      }
    } finally {
      this.entering.delete(entry);
      entry.entering = false;
      if (this.isMarked(entry)) this.stamp(entry, slotWaitOver());
    }
    if (entry.signal.aborted || entry.released) entry.outcome = "stopped";
    if (entry.outcome === "go") {
      this.shareServer(entry);
      return "go";
    }
    // `release` may have run before the server's slot arrived
    entry.releaseServer?.();
    entry.releaseServer = undefined;
    return entry.outcome!;
  }

  /** Shows the session as queued, or holds it when a pause was asked for */
  private mark(entry: Entry, server?: string): void {
    if (this.shouldHold(entry)) {
      this.settle(entry, "paused");
      return;
    }
    this.stamp(entry, waitForSlot({ since: nextSince(), server }));
  }

  private isMarked(entry: Entry): boolean {
    return runtimeOf(entry)?.run?.waitingForSlotSince !== undefined;
  }

  /**
   * Asked for and not reached: a message the person sends in a chat that is
   * paused already is not held by that pause
   */
  private shouldHold(entry: Entry): boolean {
    return entry.holdOnPause && !!runtimeOf(entry)?.run?.pauseRequested;
  }

  private stamp(entry: Entry, action: { type: string }): void {
    entry.dispatch({ ...action, meta: { sessionId: entry.sessionId } });
  }

  private serverLimit(title: string): Promise<number | undefined> {
    const known = this.limits.get(title);
    if (known && Date.now() - known.at < SERVER_LIMIT_MS) return known.limit;
    const ask = async () => {
      try {
        const res = await this.ideMessenger.request(
          "models/serverConcurrency",
          { title },
        );
        return res.status === "success" ? res.content : undefined;
      } catch {
        return undefined;
      }
    };
    const limit = ask();
    this.limits.set(title, { at: Date.now(), limit });
    return limit;
  }

  /**
   * Counts a running request on its model server, without waiting, once
   * another session is alive that it could get in the way of.
   */
  private shareServer(entry: Entry): void {
    const { apiBase, title } = entry.model;
    if (!apiBase || entry.entering || entry.releaseServer) return;
    if (entry.askedServer) return;
    if (Object.keys(entry.getState().runtimes?.parked ?? {}).length === 0) {
      return;
    }
    entry.askedServer = true;
    void this.serverLimit(title).then((limit) => {
      if (limit && !entry.released) {
        entry.releaseServer = subagentServerSlots(apiBase, limit).take();
      }
    });
  }
}

const windows = new WeakMap<IIdeMessenger, RequestSlots>();

/** The slots of the window that `ideMessenger` belongs to */
export function requestSlots(ideMessenger: IIdeMessenger): RequestSlots {
  let slots = windows.get(ideMessenger);
  if (!slots)
    windows.set(ideMessenger, (slots = new RequestSlots(ideMessenger)));
  return slots;
}

/** After these a waiting request may go, or has to give up its place */
export const SLOT_ACTION_TYPES: ReadonlySet<string> = new Set([
  "runtimes/switchSession",
  "runtimes/runtimeClosed",
  "session/requestPause",
]);

export function slotsMiddleware(ideMessenger: IIdeMessenger): Middleware {
  return () => (next) => (action) => {
    const result = next(action);
    if (SLOT_ACTION_TYPES.has((action as { type?: string }).type ?? "")) {
      requestSlots(ideMessenger).update();
    }
    return result;
  };
}
