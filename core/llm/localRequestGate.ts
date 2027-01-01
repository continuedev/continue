/**
 * One chat-sized generation at a time per local model server.
 *
 * A local server's KV cache and VRAM are shared by every request that
 * reaches it. Parent chat, compaction summaries, pre-warm, titles and
 * subagents currently overlap. Decode width (`concurrency.serving`,
 * `total_slots`) is not a VRAM budget, so this gate ignores those numbers
 * and admits one request per address.
 *
 * Cloud addresses, models with no apiBase, autocomplete, embeddings and
 * server-fact probes are not gated. Two different local servers may run
 * at once.
 */
import { Semaphore } from "../subagents/scheduling.js";
import { isLocalApiBase } from "./localServers.js";

const gates = new Map<string, Semaphore>();

/**
 * The map key for a local server: trailing slashes stripped so
 * `http://127.0.0.1:8080/v1` and `.../v1/` share a slot.
 */
export function normalizeLocalApiBase(apiBase: string): string {
  return apiBase.trim().replace(/\/+$/, "");
}

function gateFor(apiBase: string): Semaphore {
  const key = normalizeLocalApiBase(apiBase);
  let gate = gates.get(key);
  if (!gate) {
    gate = new Semaphore(1);
    gates.set(key, gate);
  }
  return gate;
}

/**
 * True when this address is a local server that must run one chat-sized
 * generation at a time.
 */
export function shouldGateLocalRequest(
  apiBase: string | undefined,
): apiBase is string {
  return !!apiBase && isLocalApiBase(apiBase);
}

/**
 * Wait for the local server at `apiBase` to be free. Resolves with a
 * release function. Abort while waiting rejects and does not take the
 * slot. A missing or non-local apiBase skips the gate and returns a
 * no-op release.
 */
export async function acquireLocalRequestSlot(
  apiBase: string | undefined,
  signal?: AbortSignal,
): Promise<() => void> {
  if (!shouldGateLocalRequest(apiBase)) return () => {};
  return gateFor(apiBase).acquire(signal);
}

/** Run `work` while holding the local slot for `apiBase`. */
export async function withLocalRequestGate<T>(
  apiBase: string | undefined,
  signal: AbortSignal | undefined,
  work: () => Promise<T>,
): Promise<T> {
  const release = await acquireLocalRequestSlot(apiBase, signal);
  try {
    return await work();
  } finally {
    release();
  }
}

/**
 * Hold the local slot until `stream` finishes, throws, or is returned
 * early (abort). The caller starts the generator only after the slot is
 * taken, so a waiter does not open a request.
 */
export async function* withLocalRequestGateStream<T, TReturn>(
  apiBase: string | undefined,
  signal: AbortSignal | undefined,
  stream: AsyncGenerator<T, TReturn>,
): AsyncGenerator<T, TReturn> {
  const release = await acquireLocalRequestSlot(apiBase, signal);
  try {
    return yield* stream;
  } finally {
    release();
  }
}

/** Forget every gate (tests). */
export function resetLocalRequestGates(): void {
  gates.clear();
}
