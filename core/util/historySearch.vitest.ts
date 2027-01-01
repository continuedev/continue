import { describe, expect, it } from "vitest";
import { recallFromHistory } from "./historyRecall";
import {
  formatSearchAnswer,
  passagesOf,
  PASSAGE_LINES,
  queryTerms,
  SEARCH_MAX_CHARS,
  searchHistory,
  searchHistoryAnswer,
  type SearchToolNames,
} from "./historySearch";
import {
  body,
  calls,
  ideCalls,
  read,
  say,
  shell,
  user,
} from "./historyTestFixtures";

const names: SearchToolNames = { recall: "recall", searchFiles: "grep_search" };

const history = [
  user("the tokenizer loses the final token"),
  ...ideCalls(
    "reading",
    read(
      "src/tokenizer.ts",
      `${body("filler", 60)}\nexport function flushPending(state) {\n  return state.pending;\n}`,
    ),
  ),
  ...ideCalls(
    "",
    shell("npm test", "FAIL tokenizer.test.ts\nexpected 4 tokens, received 3"),
  ),
  ...ideCalls("", read("README.md", body("readme", 5))),
  say("flushPending is never called at end of input."),
];

describe("search over the session's own history", () => {
  it("ranks the passage that holds the words, with its id and lines", () => {
    const { hits } = searchHistory(history, { query: "flushPending state" });
    expect(hits[0].id).toBe("r1");
    expect(hits[0].firstLine).toBe(61);
    expect(hits[0].excerpt).toContain("flushPending");
    expect(hits.map((h) => h.id)).toContain("m7");
  });

  it("finds a camelCase name by its words and the other way round", () => {
    expect(queryTerms("flushPending")).toEqual([
      "flushpending",
      "flush",
      "pending",
    ]);
    expect(searchHistory(history, { query: "flush_pending" }).hits[0].id).toBe(
      "r1",
    );
  });

  it("a rare word outranks a common one", () => {
    const { hits } = searchHistory(history, { query: "file received" });
    expect(hits[0].id).toBe("r2");
  });

  it("the call shown for a hit returns the passage the hit came from", () => {
    const answer = searchHistoryAnswer(
      history,
      { query: "flushPending" },
      names,
    );
    const call = /-> recall (\{[^}]*\})/.exec(answer);
    expect(call).not.toBeNull();
    const recalled = recallFromHistory(history, JSON.parse(call![1]), {
      recall: "recall",
      search: "search_history",
      readFile: "read_file",
    });
    expect(recalled).toContain("export function flushPending");
  });

  it("the answer is capped whatever the history holds", () => {
    const big = [
      user("go"),
      ...Array.from({ length: 40 }, (_, i) =>
        calls(
          "",
          read(`f${i}.ts`, `needle ${"pad ".repeat(200)}\nneedle again ${i}`),
        ),
      ),
    ];
    const answer = searchHistoryAnswer(
      big,
      { query: "needle", limit: 10 },
      names,
    );
    expect(answer.length).toBeLessThanOrEqual(SEARCH_MAX_CHARS);
    expect(answer).toMatch(/^\d+ of 40 matching/);
    expect(answer).toContain("call recall with the id and line shown");
  });

  it("one hit per message or result, with a count of its other passages", () => {
    const repeated = [
      calls(
        "",
        read("a.ts", Array.from({ length: 90 }, () => "needle").join("\n")),
      ),
    ];
    const { hits } = searchHistory(repeated, { query: "needle" });
    expect(hits).toHaveLength(1);
    expect(hits[0].moreInEntry).toBe(2);
  });

  it("a miss names the words that do occur and the tool that searches files", () => {
    const answer = searchHistoryAnswer(history, { query: "tokenise" }, names);
    expect(answer).toContain('holds "tokenise"');
    expect(answer).toContain("tokenizer");
    expect(answer).toContain("grep_search searches the files");
    expect(answer).not.toMatch(/try again|retry/i);
  });

  it("a query with no words says so and does not ask for a rewrite", () => {
    const answer = searchHistoryAnswer(history, { query: "?? !" }, names);
    expect(answer).toContain("no words to search for");
    expect(answer).not.toMatch(/try |refine|Give two to five/i);
  });

  it("marks a stale result and leaves out removed ones and the search's own answers", () => {
    const stale = [
      calls("", read("a.ts", "needle v1", { id: "c1" })),
      calls("", read("a.ts", "needle v2")),
      calls("", {
        tool: "search_history",
        args: { query: "needle" },
        result: "needle",
      }),
      calls("", read("b.ts", "needle removed", { id: "c4" })),
    ];
    stale[3].removedByUser = { toolResults: ["c4"] };
    const { hits } = searchHistory(stale, { query: "needle" });
    expect(hits.map((h) => h.id).sort()).toEqual(["r1", "r2"]);
    expect(hits.find((h) => h.id === "r1")?.stale).toBe("read again as r2");
    expect(
      formatSearchAnswer(
        { query: "needle" },
        searchHistory(stale, { query: "needle" }),
        names,
      ),
    ).toContain("stale: read again as r2");
  });

  it("passages cover the text once, in order", () => {
    const text = body("x", PASSAGE_LINES * 2 + 3);
    const parts = passagesOf(text);
    expect(parts.map((p) => p.text).join("\n")).toBe(text);
    expect(parts[0].firstLine).toBe(1);
    expect(parts[1].firstLine).toBe(parts[0].lastLine + 1);
  });
});
