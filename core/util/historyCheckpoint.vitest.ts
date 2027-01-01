import { describe, expect, it } from "vitest";
import {
  CHECKPOINT_HEADING,
  CHECKPOINT_TOOL_NAMES,
  checkpointIndex,
  pickCheckpointEntries,
  withCheckpointIndex,
  type CheckpointCandidate,
} from "./historyCheckpoint";
import { body, calls, edit, read, shell, user } from "./historyTestFixtures";

const candidate = (
  ordinal: number,
  over: Partial<CheckpointCandidate> = {},
): CheckpointCandidate => ({
  ordinal,
  kind: "read",
  pathKey: `src/f${ordinal}.ts`,
  argKey: `read_file:f${ordinal}`,
  chars: 4000,
  error: false,
  stale: false,
  ...over,
});

describe("pickCheckpointEntries", () => {
  it("lists results oldest first and leaves out what is not worth a line", () => {
    const picked = pickCheckpointEntries([
      candidate(1),
      candidate(2, { stale: true }),
      candidate(3, { error: true }),
      candidate(4, { chars: 120 }),
      candidate(5, { kind: "write" }),
      candidate(6, { kind: "shell", pathKey: undefined }),
    ]);
    expect(picked).toEqual([1, 3, 6]);
  });

  it("keeps one line per file read and per identical call: the newest", () => {
    const picked = pickCheckpointEntries([
      candidate(1, { pathKey: "src/a.ts" }),
      candidate(2, { pathKey: "src/a.ts" }),
      candidate(3, { kind: "shell", pathKey: undefined, argKey: "npm test" }),
      candidate(4, { kind: "shell", pathKey: undefined, argKey: "npm test" }),
    ]);
    expect(picked).toEqual([2, 4]);
  });

  it("keeps the newest when there are more than the cap", () => {
    const many = Array.from({ length: 40 }, (_, i) => candidate(i + 1));
    expect(pickCheckpointEntries(many, 3)).toEqual([38, 39, 40]);
  });
});

describe("checkpointIndex", () => {
  const history = [
    user("fix the parser"),
    calls("", read("src/parser.ts", body("parser", 40))),
    calls("", shell("npm test", body("test output", 30))),
    calls("", edit("src/parser.ts")),
    calls("", read("src/lexer.ts", "short")),
    user("now the lexer"),
    calls("", read("src/lexer.ts", body("lexer", 40))),
  ];

  it("names each result the summary replaced with its id, call and size", () => {
    const index = checkpointIndex(history, 4, CHECKPOINT_TOOL_NAMES);
    const lines = index.split("\n");
    expect(lines[0]).toBe(
      `${CHECKPOINT_HEADING} (recall with the id returns the full text):`,
    );
    expect(lines[1]).toMatch(/^r1 read_file src\/parser\.ts, \d+ chars$/);
    expect(lines[2]).toMatch(/^r2 run_terminal_command npm test, \d+ chars$/);
    // The edit's confirmation and the short read are counted, not listed
    expect(lines[3]).toBe(
      "2 more are not listed: search_history finds them by keyword.",
    );
    expect(lines).toHaveLength(4);
  });

  it("leaves out a read the kept tail holds again", () => {
    const again = [
      ...history.slice(0, 5),
      calls("", read("src/parser.ts", body("parser", 40))),
    ];
    const index = checkpointIndex(again, 4, CHECKPOINT_TOOL_NAMES);
    expect(index).not.toContain("r1 ");
    expect(index).toContain("r2 ");
  });

  it("is empty when the span has nothing to list, and the summary is then unchanged", () => {
    const index = checkpointIndex(
      [user("hello"), calls("", read("a.ts", "tiny"))],
      1,
      CHECKPOINT_TOOL_NAMES,
    );
    expect(index).toBe("");
    expect(withCheckpointIndex("Summary.", index)).toBe("Summary.");
  });

  it("stays under its size, and says how many it left out", () => {
    const long = [
      user("go"),
      ...Array.from({ length: 60 }, (_, i) =>
        calls("", read(`src/dir/file${i}.ts`, body(`f${i}`, 40))),
      ),
    ];
    const index = checkpointIndex(long, 60, CHECKPOINT_TOOL_NAMES, {
      maxChars: 600,
    });
    expect(index.length).toBeLessThanOrEqual(600);
    const listed = index.split("\n").filter((l) => /^r\d+ /.test(l)).length;
    expect(listed).toBeGreaterThan(5);
    expect(index).toContain(`${60 - listed} more are not listed`);
    // The newest are the ones kept
    expect(index).toContain("r60 ");
    expect(index).not.toContain("r1 ");
  });

  it("is added once: a summary that carries an index is left alone", () => {
    const index = checkpointIndex(history, 4, CHECKPOINT_TOOL_NAMES);
    const once = withCheckpointIndex("Summary.\n", index);
    expect(once).toBe(`Summary.\n\n${index}`);
    expect(withCheckpointIndex(once, index)).toBe(once);
  });

  it("lists a failed call, including a short failing-test result", () => {
    const failed = [
      user("fix the parser"),
      calls("", read("src/parser.ts", body("parser", 40))),
      calls(
        "",
        shell(
          "npm test",
          "FAIL src/parser.test.ts\nAssertionError: expected 3\n1 failed",
        ),
      ),
    ];
    const index = checkpointIndex(failed, 2, CHECKPOINT_TOOL_NAMES);
    expect(index).toContain("r1 ");
    expect(index).toMatch(/r2 .*failed/);
    expect(index).not.toMatch(/\/btw/i);
  });

  it("uses the CLI's tool names when given them", () => {
    const cli = checkpointIndex(history, 4, {
      recall: "Recall",
      search: "SearchHistory",
    });
    expect(cli).toContain("(Recall with the id");
    expect(cli).toContain("SearchHistory finds them");
  });
});
