import type { ChatHistoryItem } from "../index.js";
import { NO_REWRITE } from "../tools/emptySearch";
import { indexResults, staleResults } from "./historyIndex";
import { renderChatMessage } from "./messageContent";

/**
 * BM25 search over a session's own history: what the person and the model
 * said and what the tools returned (the `search_history` tool of core and the
 * CLI's `SearchHistory`). It finds what a compaction summarised away or
 * history ageing masked, by its words, and answers with the ids `recall`
 * takes (historyIndex.ts).
 *
 * Each message and result is cut into passages of a few lines; a passage is a
 * BM25 document. Only the query's terms are counted, in one pass over the
 * text, so nothing is kept between calls and a long session costs one scan.
 *
 * The answer is capped (SEARCH_MAX_CHARS): a hit is a few lines, and its last
 * line is the exact call that returns the whole passage.
 */

export const SEARCH_DEFAULT_LIMIT = 5;
export const SEARCH_MAX_LIMIT = 10;
/** Most characters of one answer (about 600 tokens). */
export const SEARCH_MAX_CHARS = 2400;
/** Most characters of one hit's excerpt. */
export const SEARCH_EXCERPT_CHARS = 320;
/** Lines and characters of one passage. */
export const PASSAGE_LINES = 30;
export const PASSAGE_CHARS = 1500;

const BM25_K1 = 1.2;
const BM25_B = 0.75;

/** Tools whose results are answers about the history, not part of it. */
const HISTORY_TOOLS = new Set([
  "search_history",
  "recall",
  "recall_masked_result",
  "SearchHistory",
  "Recall",
]);

export interface SearchToolNames {
  recall: string;
  /** The tool that searches files, named when the history holds no match. */
  searchFiles?: string;
}

export interface SearchRequest {
  query: string;
  limit?: number;
}

export interface SearchHit {
  /** `rN` or `mN`. */
  id: string;
  /** What the entry is: a call's label, or whose message. */
  label: string;
  /** First and last line of the passage within the entry, 1-based. */
  firstLine: number;
  lastLine: number;
  totalLines: number;
  score: number;
  excerpt: string;
  /** For a stale result: the id that replaced it and why. */
  stale?: string;
  /** Other passages of the same entry that matched. */
  moreInEntry: number;
}

export interface SearchOutcome {
  hits: SearchHit[];
  /** Entries that matched at all. */
  matchedEntries: number;
  entries: number;
  /** Query terms as searched. */
  terms: string[];
  /** Words of the history that start like a query term that found nothing. */
  nearby: string[];
}

const WORD = /[A-Za-z0-9_]+/g;

/**
 * The terms of a text: each run of letters, digits and underscores in lower
 * case, and the parts of a snake_case or camelCase name, so `parseConfig`
 * finds `parse_config` and the other way round.
 */
export function termsOf(text: string, into: (term: string) => void): number {
  let n = 0;
  for (const match of text.matchAll(WORD)) {
    const word = match[0];
    if (word.length < 2) continue;
    into(word.toLowerCase());
    n++;
    if (!/[_]|[a-z0-9][A-Z]/.test(word)) continue;
    const parts = word
      .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
      .split("_")
      .filter((p) => p.length >= 2);
    if (parts.length < 2) continue;
    for (const part of parts) {
      into(part.toLowerCase());
      n++;
    }
  }
  return n;
}

export function queryTerms(query: string): string[] {
  const terms = new Set<string>();
  termsOf(query, (t) => terms.add(t));
  return [...terms];
}

interface Entry {
  id: string;
  label: string;
  text: string;
  stale?: string;
}

/** What the search covers: the messages and results of `history`, oldest first. */
function entriesOf(history: readonly ChatHistoryItem[]): Entry[] {
  const results = indexResults(history);
  const stale = staleResults(results);
  const byAt = new Map<number, typeof results>();
  for (const r of results) {
    byAt.set(r.at, [...(byAt.get(r.at) ?? []), r]);
  }
  const entries: Entry[] = [];
  history.forEach((item, at) => {
    const role = item.message.role;
    if (
      (role === "user" || role === "assistant") &&
      !item.removedByUser?.turn
    ) {
      const text = renderChatMessage(item.message);
      if (text.trim()) {
        entries.push({
          id: `m${at}`,
          label: role === "user" ? "the person" : "you",
          text,
        });
      }
    }
    for (const r of byAt.get(at) ?? []) {
      if (r.removed || r.note || HISTORY_TOOLS.has(r.tool) || !r.text.trim()) {
        continue;
      }
      const mark = stale.get(r.ordinal);
      entries.push({
        id: r.id,
        label: r.label,
        text: r.text,
        ...(mark && {
          stale:
            mark.reason === "edited"
              ? `file changed by r${mark.by}`
              : mark.reason === "reread"
                ? `read again as r${mark.by}`
                : `run again as r${mark.by}`,
        }),
      });
    }
  });
  return entries;
}

interface Passage {
  entry: number;
  firstLine: number;
  lastLine: number;
  totalLines: number;
  text: string;
}

/** `text` in passages of at most PASSAGE_LINES lines and about PASSAGE_CHARS characters. */
export function passagesOf(
  text: string,
): { firstLine: number; lastLine: number; text: string }[] {
  const lines = text.split("\n");
  const out: { firstLine: number; lastLine: number; text: string }[] = [];
  let start = 0;
  let chars = 0;
  for (let i = 0; i < lines.length; i++) {
    chars += lines[i].length + 1;
    const full = i - start + 1 >= PASSAGE_LINES || chars >= PASSAGE_CHARS;
    if (full || i === lines.length - 1) {
      out.push({
        firstLine: start + 1,
        lastLine: i + 1,
        text: lines.slice(start, i + 1).join("\n"),
      });
      start = i + 1;
      chars = 0;
    }
  }
  return out;
}

/** The lines of a passage that hold a query term, within `max` characters. */
function excerptOf(passage: string, terms: readonly string[], max: number) {
  const wanted = new Set(terms);
  const lines = passage.split("\n");
  const picked: string[] = [];
  let used = 0;
  for (const line of lines) {
    let hit = false;
    termsOf(line, (t) => {
      if (wanted.has(t)) hit = true;
    });
    if (!hit) continue;
    const one = line.trim().replace(/\s+/g, " ");
    const room = max - used;
    if (room <= 20) break;
    const shown = one.length > room ? `${one.slice(0, room - 3)}...` : one;
    picked.push(shown);
    used += shown.length + 1;
  }
  return picked.join("\n");
}

export function searchHistory(
  history: readonly ChatHistoryItem[],
  request: SearchRequest,
): SearchOutcome {
  const terms = queryTerms(request.query ?? "");
  const limit = Math.min(
    SEARCH_MAX_LIMIT,
    Math.max(1, Math.floor(request.limit ?? SEARCH_DEFAULT_LIMIT)),
  );
  const entries = entriesOf(history);
  if (!terms.length) {
    return {
      hits: [],
      matchedEntries: 0,
      entries: entries.length,
      terms,
      nearby: [],
    };
  }
  const termIndex = new Map(terms.map((t, i) => [t, i]));
  const prefixes = terms.filter((t) => t.length >= 4).map((t) => t.slice(0, 4));
  const nearby = new Map<string, number>();

  const passages: Passage[] = [];
  const lengths: number[] = [];
  const counts: Uint32Array[] = [];
  const df = new Uint32Array(terms.length);
  let totalLength = 0;

  entries.forEach((entry, e) => {
    const parts = passagesOf(entry.text);
    const totalLines = parts.length ? parts[parts.length - 1].lastLine : 0;
    for (const part of parts) {
      const tf = new Uint32Array(terms.length);
      const length = termsOf(part.text, (t) => {
        const at = termIndex.get(t);
        if (at !== undefined) tf[at]++;
        else if (prefixes.length && t.length >= 4) {
          const head = t.slice(0, 4);
          if (prefixes.includes(head) && (nearby.size < 400 || nearby.has(t))) {
            nearby.set(t, (nearby.get(t) ?? 0) + 1);
          }
        }
      });
      if (length === 0) continue;
      let any = false;
      for (let i = 0; i < tf.length; i++) {
        if (tf[i] > 0) {
          df[i]++;
          any = true;
        }
      }
      totalLength += length;
      lengths.push(length);
      // Only a passage that matched keeps its counts: the rest only count toward the averages
      counts.push(any ? tf : EMPTY);
      passages.push({ entry: e, ...part, totalLines });
    }
  });

  const n = passages.length;
  const average = n ? totalLength / n : 1;
  const idf = Array.from(df, (d) => Math.log(1 + (n - d + 0.5) / (d + 0.5)));
  const scored: { passage: number; score: number }[] = [];
  for (let p = 0; p < n; p++) {
    const tf = counts[p];
    if (tf === EMPTY) continue;
    let score = 0;
    for (let i = 0; i < tf.length; i++) {
      if (!tf[i]) continue;
      score +=
        (idf[i] * tf[i] * (BM25_K1 + 1)) /
        (tf[i] + BM25_K1 * (1 - BM25_B + (BM25_B * lengths[p]) / average));
    }
    scored.push({ passage: p, score });
  }
  // Best first; the newer passage wins a tie, as the more likely to still hold
  scored.sort((a, b) => b.score - a.score || b.passage - a.passage);

  const perEntry = new Map<number, number>();
  for (const s of scored) {
    const e = passages[s.passage].entry;
    perEntry.set(e, (perEntry.get(e) ?? 0) + 1);
  }
  const hits: SearchHit[] = [];
  const taken = new Set<number>();
  for (const s of scored) {
    if (hits.length >= limit) break;
    const passage = passages[s.passage];
    if (taken.has(passage.entry)) continue;
    taken.add(passage.entry);
    const entry = entries[passage.entry];
    hits.push({
      id: entry.id,
      label: entry.label,
      firstLine: passage.firstLine,
      lastLine: passage.lastLine,
      totalLines: passage.totalLines,
      score: s.score,
      excerpt: excerptOf(passage.text, terms, SEARCH_EXCERPT_CHARS),
      ...(entry.stale && { stale: entry.stale }),
      moreInEntry: (perEntry.get(passage.entry) ?? 1) - 1,
    });
  }

  const missing = terms.filter((_, i) => df[i] === 0);
  const near = [...nearby.entries()]
    .filter(([word]) => missing.some((t) => word.startsWith(t.slice(0, 4))))
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8)
    .map(([word]) => word);
  return {
    hits,
    matchedEntries: perEntry.size,
    entries: entries.length,
    terms,
    nearby: near,
  };
}

const EMPTY = new Uint32Array(0);

function recallCall(names: SearchToolNames, hit: SearchHit): string {
  const args =
    hit.firstLine > 1 ? { id: hit.id, line: hit.firstLine } : { id: hit.id };
  return `${names.recall} ${JSON.stringify(args)}`;
}

/** The text `search_history` answers with, at most `maxChars` characters. */
export function formatSearchAnswer(
  request: SearchRequest,
  outcome: SearchOutcome,
  names: SearchToolNames,
  maxChars = SEARCH_MAX_CHARS,
): string {
  const query = (request.query ?? "").trim().slice(0, 80);
  if (!outcome.terms.length) {
    return `The query has no words to search for.`;
  }
  if (!outcome.hits.length) {
    const near = outcome.nearby.length
      ? ` Words this conversation does hold that start the same way: ${outcome.nearby.join(", ")}.`
      : "";
    const files = names.searchFiles
      ? ` The conversation is all this searches: ${names.searchFiles} searches the files.`
      : "";
    return `Nothing in this conversation's ${outcome.entries} messages and tool results holds ${outcome.terms.length === 1 ? `"${outcome.terms[0]}"` : `any of: ${outcome.terms.join(", ")}`}.${near}${files} This is not an error: the search ran. ${NO_REWRITE}`;
  }
  const head = `${outcome.hits.length} of ${outcome.matchedEntries} matching messages and tool results for "${query}", best first:`;
  const tail = `A hit is what was said or returned at the time. For the whole passage, call ${names.recall} with the id and line shown, for example ${recallCall(names, outcome.hits[0])}.`;
  const blocks: string[] = [];
  let used = head.length + tail.length + 2;
  for (const hit of outcome.hits) {
    const where =
      hit.totalLines > hit.lastLine - hit.firstLine + 1
        ? `, lines ${hit.firstLine}-${hit.lastLine} of ${hit.totalLines}`
        : "";
    const more = hit.moreInEntry
      ? `, ${hit.moreInEntry} more matching passage${hit.moreInEntry === 1 ? "" : "s"}`
      : "";
    const stale = hit.stale ? `, stale: ${hit.stale}` : "";
    const title = `${hit.id} (${hit.label}${where}${more}${stale}) -> ${recallCall(names, hit)}`;
    const room = maxChars - used - title.length - 2;
    if (room < 40 && blocks.length) break;
    const excerpt =
      hit.excerpt.length > room
        ? `${hit.excerpt.slice(0, Math.max(0, room - 3))}...`
        : hit.excerpt;
    const block = excerpt ? `${title}\n${excerpt}` : title;
    blocks.push(block);
    used += block.length + 1;
  }
  const shown =
    blocks.length < outcome.hits.length
      ? head.replace(/^\d+/, String(blocks.length))
      : head;
  return [shown, ...blocks, tail].join("\n");
}

/** `search_history` in one call: search, then the capped text. */
export function searchHistoryAnswer(
  history: readonly ChatHistoryItem[],
  request: SearchRequest,
  names: SearchToolNames,
): string {
  return formatSearchAnswer(request, searchHistory(history, request), names);
}
