import type { ChatMessage, MessagePart, TaskPlan } from "../index.js";
import { type DedupStats, dedupeForSummary } from "./compactionDedup.js";

/**
 * Summarises the messages accumulated since the last checkpoint (the system
 * message and tools, or the previous summary) for a compaction. Shared by
 * core (the IDE's Compact and planned compaction) and the CLI; the model call
 * is injected, so this file has no I/O.
 *
 *  - The span is deduplicated first (compactionDedup.ts), then rendered as a
 *    numbered transcript, so the request is spent on content, not repeats.
 *  - The prompt asks for every topic, in fixed sections, and carries the
 *    previous summary forward item by item instead of "removing outdated
 *    details", which is how earlier topics wore away summary by summary.
 *  - A transcript too large for one request is cut into parts at message
 *    boundaries; each part is summarised and the parts are merged. Nothing is
 *    dropped to make a request fit.
 *  - The reply budget grows with the span and the model's reasoning is never
 *    part of the summary (the caller's `complete` returns the answer only;
 *    `stripReasoning` removes inline think blocks).
 *  - A short compaction record (what was deduplicated, how many parts) is
 *    appended, so the person can see what compaction did.
 */

export const SUMMARY_SECTIONS = [
  "Goals and requests",
  "Topics covered",
  "Decisions",
  "Files touched",
  "Commands and outcomes",
  "Open items and next step",
] as const;

const SECTIONS_TEXT = SUMMARY_SECTIONS.map((s) => `## ${s}`).join("\n");

const COVERAGE =
  "Every topic, task, request, decision and open question in the material below must appear in the summary, even if only as one line. Do not keep only the most recent or most important ones: a topic that is missing from the summary is lost for good.";

const SECTION_GUIDE = `Use exactly these sections, in this order:\n${SECTIONS_TEXT}\nUnder "Goals and requests", list each request the person made, briefly quoted, with its status. Under "Topics covered", one entry per topic in the order they came up, with what was found or done. Under "Decisions", what was decided and why. Under "Files touched", each file with its current state and what changed. Under "Commands and outcomes", the commands, tests and builds that mattered and their results. Under "Open items and next step", everything unfinished and what was being worked on at the end. Keep file paths, function names, identifiers, error messages and numbers exact.`;

const CARRY_FORWARD =
  "A previous summary covers the conversation before these messages. Carry every item of it forward: keep each goal, topic, decision, file and open item, and update its status where the new messages change it. Mark finished items as done instead of deleting them.";

const RULES =
  "Messages marked [deduplicated: ...] stand for content that appears in full in the message they name; use that copy and do not describe the duplication. Write the summary itself, with no preamble, no plan and no notes about these instructions. Do not call any tool. The task list, if there is one, is kept separately and sent again after the summary, so do not restate its items; say only which item was being worked on at the end. Standing user constraints, scope exclusions and process rules are kept separately and sent again after the summary, so do not rely on restating them.";

export const RECORD_HEADING = "## Compaction record";

export interface SummaryRequest {
  /** The prompt, sent as one user message. */
  prompt: string;
  /** The most the reply may use. */
  maxTokens: number;
  kind: "single" | "part" | "merge";
}

export interface SummariseSpanInput {
  /** The summary the span continues from, if any. */
  previousSummary?: string;
  /** The span, oldest first: user, assistant and tool messages. */
  messages: readonly ChatMessage[];
  /** Tokens one request may carry, prompt and reply together. */
  requestTokens: number;
  countTokens: (text: string) => number;
  complete: (request: SummaryRequest) => Promise<string>;
  /** Earlier messages left out of the span, described in the record. */
  notes?: string[];
  /** The session task list, so the active item can be copied into the record. */
  taskPlan?: TaskPlan;
  /** The active item's text, when the caller has it and not the whole plan. */
  activeTaskItem?: string;
}

export interface CompactionRecord {
  messages: number;
  parts: number;
  requests: number;
  dedup: DedupStats;
  notes: string[];
  /** Copied from the span, never paraphrased. */
  failingTest?: string;
  assertion?: string;
  lastToolError?: string;
  touchedPaths: string[];
  activeTaskItem?: string;
}

/** Lines copied into the record: a failing test, its assertion, a tool error. */
export interface CompactionFacts {
  failingTest?: string;
  assertion?: string;
  lastToolError?: string;
  touchedPaths: string[];
  activeTaskItem?: string;
}

export interface SummariseSpanResult {
  /** The summary with its compaction record appended. */
  summary: string;
  record: CompactionRecord;
}

/** Inline reasoning some servers leave in the answer. */
export function stripReasoning(text: string): string {
  return text
    .replace(/<think(?:ing)?>[\s\S]*?<\/think(?:ing)?>/gi, "")
    .replace(/^[\s\S]*?<\/think(?:ing)?>/i, "")
    .trim();
}

/** The previous summary without its compaction record. */
export function withoutRecord(summary: string): string {
  const at = summary.indexOf(`\n${RECORD_HEADING}`);
  return (at >= 0 ? summary.slice(0, at) : summary).trim();
}

function contentText(content: ChatMessage["content"]): string {
  if (typeof content === "string") return content;
  return content
    .map((p: MessagePart) => (p.type === "text" ? p.text : "[image]"))
    .join("\n");
}

/** One transcript entry per message, numbered as the dedup stubs refer. */
export function renderTranscript(messages: readonly ChatMessage[]): string[] {
  const names = new Map<string, string>();
  return messages.map((m, i) => {
    const n = `#${i + 1}`;
    switch (m.role) {
      case "user":
        return `${n} USER:\n${contentText(m.content)}`;
      case "assistant": {
        const calls = (m.toolCalls ?? []).map((c) => {
          if (c.id) names.set(c.id, c.function?.name ?? "tool");
          return `-> tool call ${c.function?.name ?? "tool"} ${c.function?.arguments ?? ""}`;
        });
        return [`${n} ASSISTANT:`, contentText(m.content), ...calls]
          .filter((s) => s.trim())
          .join("\n");
      }
      case "tool":
        return `${n} TOOL RESULT (${names.get(m.toolCallId) ?? "tool"}):\n${m.content}`;
      case "thinking":
        return "";
      default:
        return `${n} ${m.role.toUpperCase()}:\n${contentText(m.content)}`;
    }
  });
}

/**
 * Groups entries into parts of at most `budget` tokens, in order. An entry
 * larger than the budget is split into consecutive pieces, each marked as a
 * continuation, so it is summarised whole rather than cut off.
 */
export function chunkTranscript(
  entries: readonly string[],
  budget: number,
  countTokens: (text: string) => number,
): string[] {
  const parts: string[] = [];
  let current: string[] = [];
  let used = 0;
  const flush = () => {
    if (current.length) parts.push(current.join("\n\n"));
    current = [];
    used = 0;
  };
  for (const entry of entries) {
    if (!entry) continue;
    const tokens = countTokens(entry);
    if (tokens > budget) {
      flush();
      const charsPerToken = entry.length / Math.max(1, tokens);
      const size = Math.max(1, Math.floor(budget * charsPerToken * 0.95));
      for (let at = 0; at < entry.length; at += size) {
        const piece = entry.slice(at, at + size);
        parts.push(at === 0 ? piece : `(continued)\n${piece}`);
      }
      continue;
    }
    if (used + tokens > budget) flush();
    current.push(entry);
    used += tokens;
  }
  flush();
  return parts;
}

/**
 * Room for the reply: about an eighth of what is summarised plus the
 * previous summary, at least 4k and at most 32k tokens, and never more than
 * a quarter of the request.
 */
export function summaryReplyTokens(
  inputTokens: number,
  previousTokens: number,
  requestTokens: number,
): number {
  const wanted = Math.ceil(inputTokens / 8) + previousTokens;
  return Math.max(
    256,
    Math.min(Math.max(4_096, Math.min(32_768, wanted)), requestTokens / 4),
  );
}

function singlePrompt(transcript: string, previous?: string): string {
  return [
    "Summarise the conversation messages below. The summary replaces them: after this, only the summary and the messages that come after them are kept.",
    COVERAGE,
    ...(previous ? [CARRY_FORWARD] : []),
    SECTION_GUIDE,
    RULES,
    ...(previous
      ? [`<previous_summary>\n${previous}\n</previous_summary>`]
      : []),
    `<messages>\n${transcript}\n</messages>`,
    "Now write the summary.",
  ].join("\n\n");
}

function partPrompt(part: string, index: number, count: number): string {
  return [
    `These are messages from part ${index + 1} of ${count} of a conversation that is too long to summarise at once. Summarise this part; a later step merges the parts.`,
    COVERAGE,
    SECTION_GUIDE,
    RULES,
    `<messages part="${index + 1}">\n${part}\n</messages>`,
    "Now write the summary of this part.",
  ].join("\n\n");
}

function mergePrompt(summaries: string[], previous?: string): string {
  const blocks = summaries.map(
    (s, i) => `<part_summary part="${i + 1}">\n${s}\n</part_summary>`,
  );
  return [
    "Below are summaries of consecutive parts of one conversation, oldest first" +
      (previous ? ", after the summary of everything before them" : "") +
      ". Merge them into one summary.",
    "Keep every goal, topic, decision, file and open item from every part" +
      (previous ? " and from the previous summary" : "") +
      "; where a later part changes an item, give its latest state and mark finished items as done.",
    SECTION_GUIDE,
    RULES,
    ...(previous
      ? [`<previous_summary>\n${previous}\n</previous_summary>`]
      : []),
    ...blocks,
    "Now write the merged summary.",
  ].join("\n\n");
}

/** The record appended to the summary: see the module comment. */
export function formatRecord(record: CompactionRecord): string {
  const d = record.dedup;
  const lines = [
    `- ${record.messages} messages summarised` +
      (record.parts > 1
        ? ` in ${record.parts} parts, then merged (${record.requests} requests)`
        : ""),
  ];
  const reads = Object.entries(d.supersededReads).sort((a, b) =>
    a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0,
  );
  if (reads.length) {
    const shown = reads
      .slice(0, 10)
      .map(([what, n]) => `${what} (${n})`)
      .join(", ");
    const more = reads.length > 10 ? `, and ${reads.length - 10} more` : "";
    lines.push(`- Earlier reads replaced by a later one: ${shown}${more}`);
  }
  if (d.supersededWrites) {
    lines.push(
      `- File payloads cut to an excerpt because a later write or read shows the file: ${d.supersededWrites}`,
    );
  }
  if (d.identicalOutputs) {
    lines.push(
      `- Tool outputs identical to a later one: ${d.identicalOutputs}`,
    );
  }
  if (d.repeatedAttachments) {
    lines.push(`- Repeated attachments: ${d.repeatedAttachments}`);
  }
  if (d.charsBefore > d.charsAfter) {
    lines.push(
      `- Deduplication: ${d.charsBefore.toLocaleString("en-US")} to ${d.charsAfter.toLocaleString("en-US")} characters before summarising`,
    );
  }
  lines.push(...record.notes.map((n) => `- ${n}`));
  if (record.failingTest) {
    lines.push(`- Failing test: ${record.failingTest}`);
  }
  if (record.assertion) {
    lines.push(`- Assertion: ${record.assertion}`);
  }
  if (record.lastToolError) {
    lines.push(`- Last tool error: ${record.lastToolError}`);
  }
  if (record.touchedPaths.length) {
    lines.push(`- Touched paths: ${record.touchedPaths.join(", ")}`);
  }
  if (record.activeTaskItem) {
    lines.push(`- Active task-list item: ${record.activeTaskItem}`);
  }
  return `${RECORD_HEADING}\n${lines.join("\n")}`;
}

const PATH_KEYS = [
  "filepath",
  "file_path",
  "path",
  "file",
  "filename",
  "target_file",
] as const;

const FAILING_TEST_LINE =
  /(?:^|\s)(?:FAIL(?:ED)?|✕|×|●)\s+\S+|\S+\.(?:test|spec)\.[cm]?[jt]sx?\b/i;
const ASSERTION_LINE =
  /AssertionError\b|^\s*Expected:|^\s*Received:|^\s*expected .+ (?:to|received)/i;
const TOOL_ERROR_LINE =
  /^\s*(?:error\b|command failed|exit code [1-9]|exited with (?:code )?[1-9]|traceback \(most recent)/i;

function parseArgs(raw: string | undefined): Record<string, unknown> {
  if (!raw) return {};
  try {
    const value = JSON.parse(raw) as unknown;
    return value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function pathsFromArgs(args: Record<string, unknown>): string[] {
  const out: string[] = [];
  for (const key of PATH_KEYS) {
    const value = args[key];
    if (typeof value === "string" && value.trim()) out.push(value.trim());
  }
  return out;
}

/** A mechanical excerpt: the text itself when short, otherwise its start. */
function clipCopied(text: string, max = 800): string {
  return text.length > max ? text.slice(0, max) : text;
}

function firstMatchingLine(text: string, pattern: RegExp): string | undefined {
  for (const line of text.split(/\r?\n/)) {
    if (pattern.test(line) && !/\/btw\b/i.test(line)) return line;
  }
  return undefined;
}

function activeItemOf(plan: TaskPlan | undefined): string | undefined {
  const item = plan?.items.find((i) => i.status === "in_progress");
  const text = item?.text?.trim();
  return text && !/\/btw\b/i.test(text) ? text : undefined;
}

function carriedFact(
  previous: string | undefined,
  label: string,
): string | undefined {
  if (!previous) return undefined;
  const prefix = `- ${label}: `;
  for (const line of previous.split(/\r?\n/)) {
    if (line.startsWith(prefix)) {
      const value = line.slice(prefix.length);
      return value && !/\/btw\b/i.test(value) ? value : undefined;
    }
  }
  return undefined;
}

/**
 * Facts copied from the span into the compaction record, without paraphrase:
 * the current failing test and assertion if present, the last tool error,
 * touched paths, and the active task-list item.
 */
export function compactionFactsFromMessages(
  messages: readonly ChatMessage[],
  options: {
    taskPlan?: TaskPlan;
    activeTaskItem?: string;
    previousSummary?: string;
  } = {},
): CompactionFacts {
  const paths: string[] = [];
  const seenPath = new Set<string>();
  const addPath = (path: string) => {
    if (seenPath.has(path) || /\/btw\b/i.test(path)) return;
    seenPath.add(path);
    paths.push(path);
  };

  let failingTest: string | undefined;
  let assertion: string | undefined;
  let lastToolError: string | undefined;

  for (const message of messages) {
    if (message.role === "assistant") {
      for (const call of message.toolCalls ?? []) {
        const args = parseArgs(call.function?.arguments);
        for (const path of pathsFromArgs(args)) addPath(path);
      }
      continue;
    }
    if (message.role !== "tool") continue;
    const text = typeof message.content === "string" ? message.content : "";
    if (!text || /\/btw\b/i.test(text.split("\n")[0] ?? "")) continue;
    const testLine = firstMatchingLine(text, FAILING_TEST_LINE);
    if (testLine) failingTest = testLine;
    const assertionLine = firstMatchingLine(text, ASSERTION_LINE);
    if (assertionLine) assertion = assertionLine;
    if (
      TOOL_ERROR_LINE.test(text) ||
      /\b\d+ failed\b/i.test(text) ||
      FAILING_TEST_LINE.test(text)
    ) {
      lastToolError = clipCopied(text);
    }
  }

  const active =
    options.activeTaskItem?.trim() ||
    activeItemOf(options.taskPlan) ||
    carriedFact(options.previousSummary, "Active task-list item");

  return {
    ...(failingTest && { failingTest }),
    ...(assertion && { assertion }),
    ...(lastToolError && { lastToolError }),
    touchedPaths: paths,
    ...(active &&
      !/\/btw\b/i.test(active) && {
        activeTaskItem: active,
      }),
  };
}

/** See the module comment. Throws when the model returns no summary. */
export async function summariseSpan(
  input: SummariseSpanInput,
): Promise<SummariseSpanResult> {
  const { countTokens, complete, requestTokens } = input;
  const previous = input.previousSummary
    ? withoutRecord(input.previousSummary)
    : undefined;
  const { messages, stats } = dedupeForSummary(input.messages);
  const entries = renderTranscript(messages);
  const transcript = entries.filter(Boolean).join("\n\n");
  const previousTokens = previous ? countTokens(previous) : 0;
  const promptTokens = countTokens(singlePrompt("", previous));
  const transcriptTokens = countTokens(transcript);
  let requests = 0;
  const ask = async (request: SummaryRequest) => {
    requests++;
    const text = stripReasoning(await complete(request));
    if (!text) throw new Error("The model returned no summary");
    return text;
  };

  let summary: string;
  let parts = 1;
  const singleReply = summaryReplyTokens(
    transcriptTokens,
    previousTokens,
    requestTokens,
  );
  if (promptTokens + transcriptTokens + singleReply <= requestTokens) {
    summary = await ask({
      prompt: singlePrompt(transcript, previous),
      maxTokens: singleReply,
      kind: "single",
    });
  } else {
    const fixed = countTokens(partPrompt("", 0, 1));
    const partReply = summaryReplyTokens(requestTokens / 2, 0, requestTokens);
    // 2% for the separators between entries and counting error
    const budget = Math.max(
      256,
      Math.floor((requestTokens - fixed - partReply) * 0.98),
    );
    const chunks = chunkTranscript(entries, budget, countTokens);
    parts = chunks.length;
    const partial: string[] = [];
    for (let i = 0; i < chunks.length; i++) {
      partial.push(
        await ask({
          prompt: partPrompt(chunks[i], i, chunks.length),
          maxTokens: partReply,
          kind: "part",
        }),
      );
    }
    summary = await mergeAll(partial, previous, {
      countTokens,
      requestTokens,
      ask,
    });
  }
  const facts = compactionFactsFromMessages(input.messages, {
    taskPlan: input.taskPlan,
    activeTaskItem: input.activeTaskItem,
    previousSummary: input.previousSummary,
  });
  const record: CompactionRecord = {
    messages: input.messages.length,
    parts,
    requests,
    dedup: stats,
    notes: input.notes ?? [],
    touchedPaths: facts.touchedPaths,
    ...(facts.failingTest && { failingTest: facts.failingTest }),
    ...(facts.assertion && { assertion: facts.assertion }),
    ...(facts.lastToolError && { lastToolError: facts.lastToolError }),
    ...(facts.activeTaskItem && { activeTaskItem: facts.activeTaskItem }),
  };
  return { summary: `${summary}\n\n${formatRecord(record)}`, record };
}

/**
 * Merges part summaries into one; when they do not fit one request, merges
 * consecutive groups first and then the results, so nothing is cut to fit.
 */
async function mergeAll(
  partial: string[],
  previous: string | undefined,
  ctx: {
    countTokens: (text: string) => number;
    requestTokens: number;
    ask: (r: SummaryRequest) => Promise<string>;
  },
): Promise<string> {
  const { countTokens, requestTokens, ask } = ctx;
  const size = (s: string[], p?: string) => countTokens(mergePrompt(s, p));
  const reply = (s: string[], p?: string) =>
    summaryReplyTokens(size(s, p), 0, requestTokens);
  let level = partial;
  // A level of one part with no previous summary needs no merge
  while (level.length > 1 || (previous && level.length === 1)) {
    if (size(level, previous) + reply(level, previous) <= requestTokens) {
      return ask({
        prompt: mergePrompt(level, previous),
        maxTokens: reply(level, previous),
        kind: "merge",
      });
    }
    // Merge pairs (or larger runs) without the previous summary first
    const next: string[] = [];
    let group: string[] = [];
    for (const s of level) {
      const trial = [...group, s];
      if (group.length && size(trial) + reply(trial) > requestTokens) {
        next.push(
          group.length === 1
            ? group[0]
            : await ask({
                prompt: mergePrompt(group),
                maxTokens: reply(group),
                kind: "merge",
              }),
        );
        group = [s];
      } else {
        group = trial;
      }
    }
    if (group.length) {
      next.push(
        group.length === 1
          ? group[0]
          : await ask({
              prompt: mergePrompt(group),
              maxTokens: reply(group),
              kind: "merge",
            }),
      );
    }
    if (next.length >= level.length) {
      // Each part alone fills a request: merging cannot shrink further
      throw new Error(
        "The part summaries are too large to merge in one request",
      );
    }
    level = next;
  }
  return level[0];
}
