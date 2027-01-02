import { describe, expect, it } from "vitest";
import type { ChatMessage } from "..";
import {
  chunkTranscript,
  RECORD_HEADING,
  stripReasoning,
  summariseSpan,
  SUMMARY_SECTIONS,
  type SummaryRequest,
  summaryReplyTokens,
  withoutRecord,
} from "./compactionSummarizer";

const count = (text: string) => Math.ceil(text.length / 4);

/**
 * A long session over many topics: each topic is a request, a file read
 * repeated three times (deduplicated), an edit and a test run.
 */
function multiTopicHistory(topics: number): ChatMessage[] {
  const out: ChatMessage[] = [];
  for (let t = 0; t < topics; t++) {
    out.push({ role: "user", content: `Please work on TOPIC-${t}` });
    for (let r = 0; r < 3; r++) {
      const id = `t${t}r${r}`;
      out.push({
        role: "assistant",
        content: "",
        toolCalls: [
          {
            id,
            type: "function",
            function: {
              name: "read_file",
              arguments: JSON.stringify({ filepath: `src/topic${t}.ts` }),
            },
          },
        ],
      });
      out.push({
        role: "tool",
        toolCallId: id,
        content: `// topic${t}.ts read ${r} FILE-${t}\n${"code ".repeat(400)}`,
      });
    }
    out.push({
      role: "assistant",
      content: `Fixed TOPIC-${t}; DECISION-${t}: kept the old API.`,
    });
  }
  return out;
}

/** A fake model: answers with every marker it was shown, in sections. */
function echoModel() {
  const requests: SummaryRequest[] = [];
  const complete = async (request: SummaryRequest) => {
    requests.push(request);
    const markers = [
      ...new Set(request.prompt.match(/(TOPIC|DECISION|FILE)-\d+/g) ?? []),
    ];
    return `<think>planning the summary</think>${SUMMARY_SECTIONS.map((s) => `## ${s}`).join("\n")}\n${markers.join(" ")}`;
  };
  return { requests, complete };
}

const markersIn = (text: string) =>
  new Set(text.match(/(TOPIC|DECISION|FILE)-\d+/g) ?? []);

describe("summariseSpan", () => {
  it("sends every topic of a long multi-topic span to the summariser, in parts, and merges them all", async () => {
    const topics = 40;
    const messages = multiTopicHistory(topics);
    const model = echoModel();
    const { summary, record } = await summariseSpan({
      previousSummary: "## Topics covered\nOLD-TOPIC from before",
      messages,
      requestTokens: 12_000,
      countTokens: count,
      complete: model.complete,
    });

    // Every topic's material reached the model in some request
    const seen = new Set(
      model.requests.flatMap((r) => [...markersIn(r.prompt)]),
    );
    for (let t = 0; t < topics; t++) {
      expect(seen.has(`TOPIC-${t}`)).toBe(true);
      expect(seen.has(`DECISION-${t}`)).toBe(true);
      expect(seen.has(`FILE-${t}`)).toBe(true);
    }
    // ...and survived into the merged summary, with the previous summary
    const kept = markersIn(summary);
    for (let t = 0; t < topics; t++) expect(kept.has(`TOPIC-${t}`)).toBe(true);
    const merge = model.requests[model.requests.length - 1];
    expect(merge.kind).toBe("merge");
    expect(merge.prompt).toContain("OLD-TOPIC");

    expect(record.parts).toBeGreaterThan(1);
    const over = model.requests
      .map((r) => ({ kind: r.kind, tokens: count(r.prompt) + r.maxTokens }))
      .filter((r) => r.tokens > 12_000);
    expect(over).toEqual([]);
    // Repeated reads were deduplicated before any request
    expect(record.dedup.supersededReads["read_file src/topic0.ts"]).toBe(2);
    expect(summary).toContain(RECORD_HEADING);
    expect(summary).not.toContain("planning the summary");
  });

  it("summarises a span that fits in one request, carrying the previous summary forward", async () => {
    const model = echoModel();
    const { summary, record } = await summariseSpan({
      previousSummary: `earlier work\n\n${RECORD_HEADING}\n- 9 messages summarised`,
      messages: multiTopicHistory(2),
      requestTokens: 200_000,
      countTokens: count,
      complete: model.complete,
    });
    expect(model.requests).toHaveLength(1);
    const prompt = model.requests[0].prompt;
    expect(prompt).toContain("Carry every item of it forward");
    expect(prompt).toContain("earlier work");
    // The old record is not fed back
    expect(prompt).not.toContain("9 messages summarised");
    for (const section of SUMMARY_SECTIONS) expect(prompt).toContain(section);
    expect(record.parts).toBe(1);
    expect(summary.match(new RegExp(RECORD_HEADING, "g"))).toHaveLength(1);
  });

  it("copies the failing test, assertion, last tool error, paths and active task into the record", async () => {
    const messages: ChatMessage[] = [
      { role: "user", content: "Fix the parser. Do not commit." },
      {
        role: "assistant",
        content: "",
        toolCalls: [
          {
            id: "c1",
            type: "function",
            function: {
              name: "read_file",
              arguments: JSON.stringify({ filepath: "src/parser.ts" }),
            },
          },
        ],
      },
      {
        role: "tool",
        toolCallId: "c1",
        content: "export function parse() {}",
      },
      {
        role: "assistant",
        content: "",
        toolCalls: [
          {
            id: "c2",
            type: "function",
            function: {
              name: "run_terminal_command",
              arguments: JSON.stringify({ command: "npm test" }),
            },
          },
        ],
      },
      {
        role: "tool",
        toolCallId: "c2",
        content:
          "FAIL src/parser.test.ts\nAssertionError: expected 3 tokens, received 2\n1 failed",
      },
    ];
    const { summary, record } = await summariseSpan({
      messages,
      requestTokens: 100_000,
      countTokens: count,
      complete: async () => "## Goals and requests\nFixed the parser.",
      activeTaskItem: "Fix the parser tests",
    });
    expect(record.failingTest).toBe("FAIL src/parser.test.ts");
    expect(record.assertion).toBe(
      "AssertionError: expected 3 tokens, received 2",
    );
    expect(record.lastToolError).toContain("FAIL src/parser.test.ts");
    expect(record.touchedPaths).toEqual(["src/parser.ts"]);
    expect(record.activeTaskItem).toBe("Fix the parser tests");
    expect(summary).toContain("- Failing test: FAIL src/parser.test.ts");
    expect(summary).toContain(
      "- Assertion: AssertionError: expected 3 tokens, received 2",
    );
    expect(summary).toContain("- Touched paths: src/parser.ts");
    expect(summary).toContain("- Active task-list item: Fix the parser tests");
    expect(summary).not.toMatch(/\/btw/i);
  });

  it("does not treat a passing test file line as a failure", async () => {
    const messages: ChatMessage[] = [
      { role: "user", content: "Run the tests" },
      {
        role: "assistant",
        content: "",
        toolCalls: [
          {
            id: "c2",
            type: "function",
            function: {
              name: "run_terminal_command",
              arguments: JSON.stringify({ command: "npm test" }),
            },
          },
        ],
      },
      {
        role: "tool",
        toolCallId: "c2",
        content: "PASS src/parser.test.ts\n1 passed",
      },
    ];
    const { record, summary } = await summariseSpan({
      messages,
      requestTokens: 100_000,
      countTokens: count,
      complete: async () => "## Goals and requests\nTests passed.",
    });
    expect(record.failingTest).toBeUndefined();
    expect(record.lastToolError).toBeUndefined();
    expect(summary).not.toContain("Failing test:");
  });

  it("rejects an empty reply instead of saving an empty summary", async () => {
    await expect(
      summariseSpan({
        messages: multiTopicHistory(1),
        requestTokens: 100_000,
        countTokens: count,
        complete: async () => "<think>only thinking</think>  ",
      }),
    ).rejects.toThrow("no summary");
  });
});

describe("helpers", () => {
  it("strips inline reasoning", () => {
    expect(stripReasoning("<think>a\nb</think>\nSummary")).toBe("Summary");
    expect(stripReasoning("unclosed start</think>Summary")).toBe("Summary");
    expect(stripReasoning("Plain")).toBe("Plain");
  });

  it("removes the record from a previous summary", () => {
    expect(withoutRecord(`text\n\n${RECORD_HEADING}\n- x`)).toBe("text");
  });

  it("splits an oversized entry into continued pieces instead of cutting it", () => {
    const parts = chunkTranscript(["a".repeat(100), "b".repeat(10)], 10, count);
    expect(parts.join("").replace(/\(continued\)\n/g, "")).toContain(
      "a".repeat(100),
    );
    expect(parts[parts.length - 1]).toBe("b".repeat(10));
  });

  it("sizes the reply to the content", () => {
    expect(summaryReplyTokens(10_000, 0, 1_000_000)).toBe(4_096);
    expect(summaryReplyTokens(160_000, 2_000, 1_000_000)).toBe(22_000);
    expect(summaryReplyTokens(900_000, 0, 1_000_000)).toBe(32_768);
    expect(summaryReplyTokens(900_000, 0, 8_000)).toBe(2_000);
  });
});
