import { describe, expect, it } from "vitest";
import {
  pageOfLines,
  RECALL_MAX_CHARS,
  recallFromHistory,
  type RecallToolNames,
} from "./historyRecall";
import {
  body,
  calls,
  edit,
  ideCalls,
  read,
  say,
  shell,
  user,
} from "./historyTestFixtures";

const names: RecallToolNames = {
  recall: "recall",
  search: "search_history",
  readFile: "read_file",
};

const recall = (
  history: Parameters<typeof recallFromHistory>[0],
  id: string,
  line?: number,
) => recallFromHistory(history, { id, line }, names);

describe("recall from the saved history", () => {
  const history = [
    user("fix the parser"),
    ...ideCalls("looking", read("src/parser.ts", body("parser", 3))),
    ...ideCalls("", shell("npm test", "2 failed")),
    say("The parser drops the last token."),
  ];

  it("returns a tool result by its id, with the call it came from", () => {
    const text = recall(history, "r1");
    expect(text.split("\n")[0]).toBe("r1 read_file src/parser.ts");
    expect(text).toContain("parser line 3 of the file");
  });

  it("returns an omitted message and a failed result by id after compaction", () => {
    const compacted = history.map((item, i) =>
      i === 3 ? { ...item, conversationSummary: "summary" } : item,
    );
    expect(recall(compacted, "m0")).toContain("fix the parser");
    expect(recall(compacted, "r2")).toContain("2 failed");
  });

  it("the id still answers after a compaction and a reload", () => {
    const reloaded = JSON.parse(
      JSON.stringify(
        history.map((item, i) =>
          i === 3 ? { ...item, conversationSummary: "summary" } : item,
        ),
      ),
    );
    expect(recall(reloaded, "r1")).toBe(recall(history, "r1"));
    expect(recall(reloaded, "R2")).toContain("2 failed");
  });

  it("returns a message by its id", () => {
    expect(recall(history, "m0")).toBe(
      "m0 message from the person\nfix the parser",
    );
    expect(recall(history, "m5")).toContain("drops the last token");
  });

  it("an id past the end says which ids exist and how to find one", () => {
    const text = recall(history, "r9");
    expect(text).toContain("r1 to r2");
    expect(text).toContain("search_history");
  });

  it("an id that is not one says what an id looks like", () => {
    const text = recall(history, "mask-1a2b3c4d");
    expect(text).toContain("is not an id");
    expect(text).toContain("search_history");
  });

  it("a tool message is not a message id: the answer points at result ids", () => {
    expect(recall(history, "m2")).toContain("starts with r");
  });

  it("a call with no result says so and names the search", () => {
    const running = [
      calls("", { tool: "read_file", args: { filepath: "a.ts" } }),
    ];
    const text = recall(running, "r1");
    expect(text).toContain("r1 (read_file a.ts) has no stored result");
    expect(text).toContain("search_history");
  });

  it("a result the person removed is not returned; a file read names the file", () => {
    const removed = [calls("", read("a.ts", "secret", { id: "c1" }))];
    removed[0].removedByUser = { toolResults: ["c1"] };
    const text = recall(removed, "r1");
    expect(text).not.toContain("secret");
    expect(text).toContain("read_file a.ts reads the file as it is now");
  });

  it("a read the file was edited after says so and where the current text is", () => {
    const edited = [calls("", read("a.ts", "v1")), calls("", edit("a.ts"))];
    const head = recall(edited, "r1").split("\n")[0];
    expect(head).toContain("r2 changed the file afterwards");
    expect(head).toContain("read_file a.ts reads the file as it is now");
  });

  it("a long result comes in parts, each naming the call for the next", () => {
    const long = [calls("", read("big.ts", body("x".repeat(60), 400)))];
    const first = recall(long, "r1");
    expect(first.length).toBeLessThan(RECALL_MAX_CHARS + 300);
    const next = /Next part: recall (\{.*\})\]$/.exec(first);
    expect(next).not.toBeNull();
    const { id, line } = JSON.parse(next![1]);
    expect(id).toBe("r1");
    const second = recall(long, id, line);
    expect(second.split("\n")[0]).toContain(`lines ${line}-`);
    expect(second.split("\n")[1]).toContain(`line ${line} of the file`);
  });

  it("a line past the end names a line that exists", () => {
    const text = recall(history, "r1", 99);
    expect(text).toContain("r1 has 3 lines");
    expect(text).toContain('recall {"id":"r1","line":1}');
  });

  it("no answer asks for the same call again", () => {
    const answers = [
      recall(history, "r9"),
      recall(history, "nonsense"),
      recall(history, "m2"),
      recall(history, "r1", 99),
      recall([], "r1"),
    ];
    for (const text of answers) {
      expect(text).not.toMatch(/try again|again later|retry/i);
    }
  });
});

describe("pageOfLines", () => {
  it("cuts on lines", () => {
    expect(pageOfLines("aa\nbb\ncc", 1, 6)).toMatchObject({
      body: "aa\nbb",
      first: 1,
      last: 2,
      total: 3,
      cut: false,
    });
  });

  it("returns the start of one line longer than the page", () => {
    expect(pageOfLines("x".repeat(50), 1, 10)).toMatchObject({
      body: "x".repeat(10),
      cut: true,
    });
  });
});
