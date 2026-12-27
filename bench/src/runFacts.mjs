// What the runner records about how a run ended: why a request to the serve
// failed, which budget stopped the run, and how many tokens the run has
// processed. Pure functions with no imports, so a test can load them without
// starting a run (runner.mjs calls main() when it is loaded).

const CAUSE_DEPTH = 5;
const CAUSE_LIMIT = 8;
const CAUSE_FIELDS = ["code", "errno", "syscall", "address", "port"];

function causeEntry(e) {
  const entry = {
    name: e?.name ?? typeof e,
    message: String(e?.message ?? e).slice(0, 500),
  };
  for (const field of CAUSE_FIELDS) {
    if (e?.[field] !== undefined && e?.[field] !== null)
      entry[field] = e[field];
  }
  return entry;
}

/**
 * An error with the chain under it: `{ name, message, cause: [...] }`, the
 * nearest cause first. Node's fetch throws "TypeError: fetch failed" for
 * every network failure and puts the reason (ECONNREFUSED, ECONNRESET,
 * UND_ERR_SOCKET, with the address and port) in `cause`; a connect that tried
 * several addresses carries an AggregateError whose `errors` are walked too.
 * `code`, `errno`, `syscall`, `address` and `port` are kept when present.
 */
export function errorFacts(error) {
  const cause = [];
  const seen = new Set();
  const walk = (e, depth) => {
    if (e === undefined || e === null) return;
    if (depth > CAUSE_DEPTH || cause.length >= CAUSE_LIMIT || seen.has(e))
      return;
    if (typeof e === "object") seen.add(e);
    cause.push(causeEntry(e));
    for (const inner of Array.isArray(e?.errors) ? e.errors : [])
      walk(inner, depth + 1);
    walk(e?.cause, depth + 1);
  };
  for (const inner of Array.isArray(error?.errors) ? error.errors : [])
    walk(inner, 1);
  walk(error?.cause, 1);
  return {
    name: error?.name ?? typeof error,
    message: String(error?.message ?? error).slice(0, 500),
    cause,
  };
}

/** The first error code in the chain (ECONNREFUSED, ...), or null. */
export function causeCode(facts) {
  return facts?.cause?.find((c) => c.code !== undefined)?.code ?? null;
}

/** One line for a log: "TypeError: fetch failed (ECONNREFUSED 127.0.0.1:8123)". */
export function causeText(facts) {
  const first =
    facts?.cause?.find((c) => c.code !== undefined) ?? facts?.cause?.[0];
  const head = `${facts?.name ?? "Error"}: ${facts?.message ?? ""}`;
  if (!first) return head;
  const where =
    first.address !== undefined
      ? ` ${first.address}${first.port !== undefined ? `:${first.port}` : ""}`
      : "";
  return `${head} (${first.code ?? first.message}${where})`;
}

/**
 * Tokens a run has processed, from the CLI's session totals: prompt plus
 * completion. `promptTokens` there is already the processed input for every
 * provider and family (uncached input plus cache reads plus cache writes):
 * the CLI's Session.trackUsage adds `totalInputTokens` per request
 * (core/llm/utils/cacheStats.ts). So the cache counts in `promptTokensDetails`
 * are a breakdown of `promptTokens`, never an addition to it, and there is no
 * per-family rule here to drift from the CLI's.
 */
export function processedTokens(usage) {
  return (usage?.promptTokens ?? 0) + (usage?.completionTokens ?? 0);
}

/**
 * The part of the session's `promptTokens` that was neither read from the
 * cache nor written to it. Same rule as `processedTokens`: the cache counts
 * are inside `promptTokens`.
 */
export function uncachedInputTokens(usage) {
  const read = usage?.promptTokensDetails?.cachedTokens ?? 0;
  const write = usage?.promptTokensDetails?.cacheWriteTokens ?? 0;
  return Math.max(0, (usage?.promptTokens ?? 0) - read - write);
}

/**
 * Which budget a run is over, or null: `{ kind, observed, limit }` with kind
 * "requests", "tokens" or "deadline" (checked in that order). For the
 * deadline, observed and limit are seconds since the run started.
 */
export function budgetStop(observed, budget, now, deadline) {
  if (observed.requests > budget.maxRequests)
    return {
      kind: "requests",
      observed: observed.requests,
      limit: budget.maxRequests,
    };
  if (observed.tokens > budget.maxTokens)
    return {
      kind: "tokens",
      observed: observed.tokens,
      limit: budget.maxTokens,
    };
  if (now > deadline)
    return {
      kind: "deadline",
      observed: budget.deadlineSeconds + Math.ceil((now - deadline) / 1000),
      limit: budget.deadlineSeconds,
    };
  return null;
}

/** The stop as the report and the console print it. */
export function budgetStopText(stop) {
  return stop.kind === "deadline"
    ? `deadline ${stop.limit}s`
    : `${stop.kind} ${stop.observed} > ${stop.limit}`;
}

/** What `result.killed` holds for a budget stop. */
export function killedRecord(stop, budget, atSeconds) {
  return {
    kind: stop.kind,
    observed: stop.observed,
    limit: stop.limit,
    budget,
    reason: budgetStopText(stop),
    at: atSeconds,
  };
}

/**
 * Whether the serve died: a non-zero exit code, or a signal (a serve killed
 * by a signal has code null). Read from the exit recorded before the runner
 * itself asks the serve to exit.
 */
export function serveDied(serveExit) {
  return Boolean(serveExit && (serveExit.code || serveExit.signal));
}

/** "code 1", "signal SIGKILL" or "code 1, signal SIGTERM", for a message. */
export function serveExitText(serveExit) {
  const parts = [];
  if (serveExit?.code !== null && serveExit?.code !== undefined)
    parts.push(`code ${serveExit.code}`);
  if (serveExit?.signal) parts.push(`signal ${serveExit.signal}`);
  return parts.join(", ") || "no code";
}
