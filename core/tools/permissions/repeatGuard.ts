/**
 * Notices when the agent sends the same call again and again, so the harness
 * can say so instead of letting it spin. Gemini-style loop guards and
 * OpenHands' stuck detector do the same: count consecutive repeats and feed
 * back, rather than stop the run.
 *
 * Two kinds of repeat, because they need different words:
 *  - a call that was refused, sent again (or rewritten a little and sent again:
 *    a model that is told a command was refused tends to resend it with small
 *    edits, which a byte-for-byte comparison never sees);
 *  - a call that ran and gave the same result as the last time.
 *
 * Only calls that follow each other count: any different call in between
 * starts the count again. The text goes in the tool result, which is what the
 * model reads. This file imports nothing from Node and keeps its state in
 * memory, per session.
 */

/** A call that ran and gave this result is a repeat from the third time. */
export const REPEAT_RESULT_LIMIT = 3;
/** A refused call sent again is a repeat from the second time. */
export const REPEAT_REFUSAL_LIMIT = 2;

/** Two commands whose words overlap at least this much count as the same one. */
const SIMILAR = 0.8;

/** Search tools whose query, pattern or path a model rewrites a little and sends again. */
const SEARCH_TOOLS = new Set([
  "grep_search",
  "file_glob_search",
  "ls",
  "codebase",
  "codebase_tool",
  "Search",
  "List",
  "search_web",
  "code_navigation",
  "search_tools",
  "SearchTools",
  "search_history",
  "SearchHistory",
]);

/** Argument names that carry the query, pattern or path of a search tool. */
const SEARCH_KEYS = [
  "query",
  "pattern",
  "path",
  "dirPath",
  "dirpath",
  "file_pattern",
  "symbol",
  "filepath",
  "operation",
] as const;

interface Last {
  tool: string;
  text: string;
  kind: "refused" | "ran";
  outcome: string;
  count: number;
  callId?: string;
}

const lastBySession = new Map<string, Last>();
const MAX_SESSIONS = 200;
/** Tool of the last call that ran, so resultSteer can name a command or a call. */
let lastRanTool = "";

/** The part of a call that says what it does: a command, or the arguments. */
export function callText(toolName: string, args: unknown): string {
  const a = (args ?? {}) as Record<string, unknown>;
  if (toolName === "run_terminal_command" && typeof a.command === "string") {
    return a.command.replace(/\s+/g, " ").trim();
  }
  try {
    const sorted = Object.fromEntries(
      Object.entries(a).sort(([x], [y]) => x.localeCompare(y)),
    );
    return JSON.stringify(sorted);
  } catch {
    return String(toolName);
  }
}

function words(text: string): Set<string> {
  return new Set(text.match(/[A-Za-z0-9_./\\-]{2,}/g) ?? []);
}

function overlap(a: string, b: string): number {
  const wa = words(a);
  const wb = words(b);
  if (wa.size === 0 || wb.size === 0) return 0;
  let both = 0;
  for (const w of wa) if (wb.has(w)) both++;
  return both / (wa.size + wb.size - both);
}

/** The query, pattern and path of a search call, or the stored arguments. */
function searchText(text: string): string {
  try {
    const parsed = JSON.parse(text) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return text;
    }
    const a = parsed as Record<string, unknown>;
    const parts: string[] = [];
    for (const key of SEARCH_KEYS) {
      const v = a[key];
      if (typeof v === "string" && v.trim()) parts.push(v.trim());
    }
    return parts.length ? parts.join(" ") : text;
  } catch {
    return text;
  }
}

/**
 * Empty search results name the query, so a small rewrite would look like a
 * new outcome. Those messages count as one empty result.
 */
function emptySearchOutcome(tool: string, text: string): string | undefined {
  if (!SEARCH_TOOLS.has(tool)) return undefined;
  if (
    /\bNo matches\./.test(text) ||
    /\bNo files matched\./.test(text) ||
    /has no files or folders/.test(text) ||
    /No relevant code found for query:/.test(text) ||
    (/Codebase search finished\./.test(text) && /\bNo results\./.test(text)) ||
    (/search_web finished\./.test(text) && /\bNo results\./.test(text)) ||
    /\bNo symbols match\./.test(text) ||
    /No (?:definition|type definition) found for /.test(text) ||
    /No references to .+ found\./.test(text) ||
    /\bNo tool matches\./.test(text) ||
    /Nothing in this conversation's \d+ messages/.test(text)
  ) {
    return "empty-search";
  }
  return undefined;
}

/** Whether `b` is the call `a` again, or a small rewrite of it. */
export function sameCall(
  tool: string,
  a: string,
  b: string,
  otherTool = tool,
): boolean {
  if (tool !== otherTool) return false;
  if (a === b) return true;
  if (tool === "run_terminal_command") {
    // A short command that differs is a different command
    if (Math.min(a.length, b.length) < 40) return false;
    return overlap(a, b) >= SIMILAR;
  }
  if (!SEARCH_TOOLS.has(tool)) return false;
  const sa = searchText(a);
  const sb = searchText(b);
  if (sa === sb) return true;
  return overlap(sa, sb) >= SIMILAR;
}

/** A short stand-in for a result, to tell two results apart. */
export function outcomeKey(text: string): string {
  // A blank line and no output are the same empty result: a search that
  // prints nothing should not look like a new outcome each time.
  const normalized = text.trim() === "" ? "" : text;
  let h = 5381;
  for (let i = 0; i < normalized.length; i++)
    h = ((h << 5) + h + normalized.charCodeAt(i)) | 0;
  return `${normalized.length}:${h >>> 0}`;
}

function remember(session: string, last: Last): void {
  if (!lastBySession.has(session) && lastBySession.size >= MAX_SESSIONS) {
    const oldest = lastBySession.keys().next().value;
    if (oldest !== undefined) lastBySession.delete(oldest);
  }
  lastBySession.set(session, last);
}

function record(
  session: string,
  tool: string,
  text: string,
  kind: Last["kind"],
  outcome: string,
  callId: string | undefined,
): number {
  const prev = lastBySession.get(session);
  // The same call asked about twice (a re-evaluation) is one call
  if (prev && callId && prev.callId === callId && prev.kind === kind) {
    return prev.count;
  }
  const repeat =
    prev !== undefined &&
    prev.kind === kind &&
    sameCall(tool, prev.text, text, prev.tool) &&
    (kind === "refused" || prev.outcome === outcome);
  const count = repeat ? prev.count + 1 : 1;
  remember(session, { tool, text, kind, outcome, count, callId });
  return count;
}

/** A call was refused: how many times in a row this call, or one like it, has been. */
export function recordRefusal(
  session: string,
  toolName: string,
  args: unknown,
  callId?: string,
): number {
  return record(
    session,
    toolName,
    callText(toolName, args),
    "refused",
    "",
    callId,
  );
}

/** A call ran: how many times in a row it has run with this same result. */
export function recordResult(
  session: string,
  toolName: string,
  args: unknown,
  resultText: string,
  callId?: string,
): number {
  lastRanTool = toolName;
  return record(
    session,
    toolName,
    callText(toolName, args),
    "ran",
    emptySearchOutcome(toolName, resultText) ?? outcomeKey(resultText),
    callId,
  );
}

const WAYS_OUT =
  "Do not send this call again, or a small rewrite of it. The result above is what this call does. Tell the person what is in the way if the work cannot continue.";

/** What the model is told when a refused call comes back, or null before the limit. */
export function refusalSteer(count: number): string | null {
  if (count < REPEAT_REFUSAL_LIMIT) return null;
  return `You have sent this call, or one almost the same, ${count} times in a row and it was refused each time. Sending it again, or a small rewrite of it, will be refused the same way. ${WAYS_OUT}`;
}

/** What the model is told when a call ran with the same result again, or null before the limit. */
export function resultSteer(count: number, toolName?: string): string | null {
  if (count < REPEAT_RESULT_LIMIT) return null;
  const tool = toolName ?? lastRanTool;
  const noun = !tool || tool === "run_terminal_command" ? "command" : "call";
  return `You just ran that same ${noun} ${count} times and got the same result each time. Running it again will not change the outcome. ${WAYS_OUT}`;
}

/** For tests. */
export function resetRepeatGuard(): void {
  lastBySession.clear();
  lastRanTool = "";
}
