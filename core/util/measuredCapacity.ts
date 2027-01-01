/**
 * The conversation size a model's server ran out of room at, per model and
 * server, kept in the measured-facts file (measuredFacts.ts) beside the
 * probe results, under its own key `capacity`.
 *
 * A server's room for one conversation can be smaller than the window the
 * model is configured with: Basalt advertised a ceiling of about 2 million
 * positions and the model was configured for 1,048,576, but a conversation
 * stopped growing at about 625,000 because the GPU memory was shared with
 * other requests (capacityOverflow.ts). Compaction planned against the
 * configured window (70% and 85% of it) never came before that.
 *
 * So the size at the failure is remembered, less a margin. The window
 * compaction plans for becomes the smaller of the configured one and that
 * only after the person accepts the lower cap. An entry that was recorded
 * without that acceptance is kept for display and does not lower the
 * window. It only ever lowers a window: a later failure at a larger size
 * keeps the smaller limit, and nothing here raises one. An entry expires
 * after CAPACITY_TTL_DAYS (the server may be restarted with more memory, or
 * run alone), and `continuous facts --clear-capacity` or the model settings
 * clear it at once. Another server or another model is another entry.
 *
 * Privacy: as the probe entries, provider, host NAME (no port, scheme or
 * path), model, counts and dates. Never a key, a URL, a prompt or a reply.
 * With `probes.record: false` nothing is written; the limit still holds for
 * this process.
 */
import fs from "node:fs";
import path from "node:path";
import {
  endpointHost,
  measuredFactsPath,
  readMeasuredFile,
  recordingEnabled,
  writeMeasuredFile,
} from "./measuredFacts.js";

/** The window planned for is this share of the size that failed. */
export const CAPACITY_MARGIN = 0.9;
/** How long a remembered limit holds before it is dropped. */
export const CAPACITY_TTL_DAYS = 7;
const MAX_ENTRIES = 100;

export interface CapacityEntry {
  provider: string;
  /** Host name only. */
  host: string;
  model: string;
  /** Positions (prompt and reply tokens) the conversation held when the server had no room. */
  failedAt: number;
  /** The window compaction plans for: `failedAt` less CAPACITY_MARGIN. */
  limit: number;
  /** Failures seen while the entry held. */
  count: number;
  /** YYYY-MM-DD of the first failure. */
  firstSeen: string;
  /** YYYY-MM-DD of the last failure. */
  readOn: string;
  /** YYYY-MM-DD after which the entry is dropped. */
  expires: string;
  /**
   * True after the person agreed to plan for the lower window. An older
   * entry without this flag is not applied.
   */
  accepted?: boolean;
}

export interface CapacityQuery {
  provider: string;
  apiBase?: string;
  model: string;
}

export function capacityLimitOf(failedAt: number): number {
  return Math.max(1, Math.floor(failedAt * CAPACITY_MARGIN));
}

function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function today(now = new Date()): string {
  return now.toISOString().slice(0, 10);
}

function isEntry(v: unknown): v is CapacityEntry {
  const e = v as CapacityEntry;
  return (
    !!e &&
    typeof e.provider === "string" &&
    typeof e.host === "string" &&
    typeof e.model === "string" &&
    Number.isFinite(e.failedAt) &&
    e.failedAt > 0 &&
    Number.isFinite(e.limit) &&
    e.limit > 0 &&
    typeof e.readOn === "string" &&
    typeof e.expires === "string"
  );
}

const sameKey = (
  e: Pick<CapacityEntry, "provider" | "host" | "model">,
  q: Pick<CapacityEntry, "provider" | "host" | "model">,
) => e.provider === q.provider && e.host === q.host && e.model === q.model;

/**
 * The entries of the file, cached by its modification time so the model
 * objects can ask on every request. Entries this process recorded while
 * recording was off live only in `unsaved`.
 */
let cache: { file: string; mtimeMs: number; entries: CapacityEntry[] } = {
  file: "",
  mtimeMs: -1,
  entries: [],
};
const unsaved = new Map<string, CapacityEntry>();
const keyOf = (e: Pick<CapacityEntry, "provider" | "host" | "model">) =>
  `${e.provider}\n${e.host}\n${e.model}`;

/** Entries of the file, expired ones included; empty when it is missing or unreadable. */
export function readCapacityEntries(
  file = measuredFactsPath(),
): CapacityEntry[] {
  let mtimeMs: number;
  try {
    mtimeMs = fs.statSync(file).mtimeMs;
  } catch {
    return [];
  }
  if (cache.file === file && cache.mtimeMs === mtimeMs) return cache.entries;
  const raw = readMeasuredFile(file).capacity;
  const entries = Array.isArray(raw) ? raw.filter(isEntry) : [];
  cache = { file, mtimeMs, entries };
  return entries;
}

function keyFor(q: CapacityQuery): CapacityEntry["host"] | undefined {
  return endpointHost(q.apiBase);
}

/**
 * The limit in force for a model on a server: recorded, and not expired on
 * `now` (YYYY-MM-DD). Undefined when there is none, or the model has no
 * address to key it by.
 */
export function findCapacityLimit(
  q: CapacityQuery,
  now = today(),
  file = measuredFactsPath(),
): CapacityEntry | undefined {
  const host = keyFor(q);
  if (!host) return undefined;
  const key = { provider: q.provider, host, model: q.model };
  const entry =
    unsaved.get(keyOf(key)) ??
    readCapacityEntries(file).find((e) => sameKey(e, key));
  if (!entry || entry.expires < now) return undefined;
  return entry;
}

/** True when the person accepted planning for this remembered limit. */
export function capacityAccepted(
  entry: Pick<CapacityEntry, "accepted"> | undefined,
): boolean {
  return entry?.accepted === true;
}

/**
 * The window to plan for: the configured one, lowered to the limit only
 * after the person accepted it.
 */
export function effectiveContextLength(
  configured: number,
  entry: Pick<CapacityEntry, "limit" | "accepted"> | undefined,
): number {
  return capacityAccepted(entry) && entry
    ? Math.min(configured, entry.limit)
    : configured;
}

/**
 * The entry after one more failure at `failedAt` positions; pure. An entry
 * still in force keeps the smaller limit; an expired one starts over.
 */
export function withCapacityFailure(
  prev: CapacityEntry | undefined,
  key: Pick<CapacityEntry, "provider" | "host" | "model">,
  failedAt: number,
  now: string,
  accepted = false,
): CapacityEntry {
  const live = prev && prev.expires >= now ? prev : undefined;
  const limit = capacityLimitOf(failedAt);
  const lower = !live || limit < live.limit;
  return {
    ...key,
    failedAt: lower ? failedAt : live.failedAt,
    limit: lower ? limit : live.limit,
    count: (live?.count ?? 0) + 1,
    firstSeen: live?.firstSeen ?? now,
    readOn: now,
    expires: addDays(now, CAPACITY_TTL_DAYS),
    ...(accepted || live?.accepted ? { accepted: true } : {}),
  };
}

function writeEntries(file: string, entries: CapacityEntry[]): boolean {
  try {
    const body = readMeasuredFile(file);
    const capacity = entries
      .sort((a, b) => a.readOn.localeCompare(b.readOn))
      .slice(-MAX_ENTRIES);
    writeMeasuredFile(file, {
      ...body,
      schemaVersion: 1,
      entries: Array.isArray(body.entries) ? body.entries : [],
      capacity,
    });
    // Two writes within the clock's resolution would leave the same time
    cache = { file, mtimeMs: fs.statSync(file).mtimeMs, entries: capacity };
    return true;
  } catch {
    return false;
  }
}

/**
 * Remember that the server had no room at `failedAt` positions. Returns the
 * entry in force afterwards, or undefined when the model has no address to
 * key it by or the size is not a positive number. Never throws.
 */
export function recordCapacityFailure(
  q: CapacityQuery & { failedAt: number; accepted?: boolean },
  now = today(),
  file = measuredFactsPath(),
  configFile?: string,
): CapacityEntry | undefined {
  const host = keyFor(q);
  if (!host || !(q.failedAt > 0)) return undefined;
  const key = { provider: q.provider, host, model: q.model };
  try {
    const entries = readCapacityEntries(file);
    const prev =
      unsaved.get(keyOf(key)) ?? entries.find((e) => sameKey(e, key));
    const entry = withCapacityFailure(
      prev,
      key,
      Math.round(q.failedAt),
      now,
      q.accepted === true,
    );
    const saved =
      recordingEnabled(
        configFile ?? path.join(path.dirname(file), "config.yaml"),
      ) &&
      writeEntries(file, [...entries.filter((e) => !sameKey(e, key)), entry]);
    if (saved) unsaved.delete(keyOf(key));
    else unsaved.set(keyOf(key), entry);
    return entry;
  } catch {
    return undefined;
  }
}

/**
 * Accept a remembered limit so compaction, the meter and prune plan for it.
 * Returns the entry afterwards, or undefined when there is none.
 */
export function acceptCapacityLimit(
  q: CapacityQuery,
  file = measuredFactsPath(),
): CapacityEntry | undefined {
  const host = keyFor(q);
  if (!host) return undefined;
  const key = { provider: q.provider, host, model: q.model };
  const prev =
    unsaved.get(keyOf(key)) ??
    readCapacityEntries(file).find((e) => sameKey(e, key));
  if (!prev) return undefined;
  const entry = { ...prev, accepted: true };
  const saved =
    recordingEnabled(path.join(path.dirname(file), "config.yaml")) &&
    writeEntries(file, [
      ...readCapacityEntries(file).filter((e) => !sameKey(e, key)),
      entry,
    ]);
  if (saved) unsaved.delete(keyOf(key));
  else unsaved.set(keyOf(key), entry);
  return entry;
}

/** Forget the limit for a model on a server. True when there was one. */
export function clearCapacityLimit(
  q: CapacityQuery,
  file = measuredFactsPath(),
): boolean {
  const host = keyFor(q);
  if (!host) return false;
  const key = { provider: q.provider, host, model: q.model };
  const hadUnsaved = unsaved.delete(keyOf(key));
  const entries = readCapacityEntries(file);
  const rest = entries.filter((e) => !sameKey(e, key));
  if (rest.length === entries.length) return hadUnsaved;
  return writeEntries(file, rest) || hadUnsaved;
}

/** One line for the person: what failed, what is planned for, until when. */
export function describeCapacityLimit(entry: CapacityEntry): string {
  const size = `the server had no room at ${entry.failedAt.toLocaleString("en-US")} positions (read ${entry.readOn})`;
  if (entry.accepted !== true) {
    return `${size}; the configured window is still in use until the lower cap is accepted (${entry.limit.toLocaleString("en-US")} until ${entry.expires})`;
  }
  return `${size}; compaction plans for ${entry.limit.toLocaleString("en-US")} until ${entry.expires}`;
}

/** For tests. */
export function resetCapacityCache(): void {
  cache = { file: "", mtimeMs: -1, entries: [] };
  unsaved.clear();
}
