import { beforeEach, describe, expect, it } from "vitest";
import { emptyGrepResult } from "../emptySearch";
import {
  callText,
  recordRefusal,
  recordResult,
  REPEAT_REFUSAL_LIMIT,
  REPEAT_RESULT_LIMIT,
  refusalSteer,
  resetRepeatGuard,
  resultSteer,
  sameCall,
} from "./repeatGuard";

const CMD = "run_terminal_command";
const long = (tail: string) =>
  `cd D:\\code\\gta6; python -c "import re,sys;sys.path.insert(0,'.');from gta6.config import load_paths; p=load_paths(); print(p.game_exe, ${tail})"`;

beforeEach(() => resetRepeatGuard());

describe("calls that are the same", () => {
  it("a command with other spacing is the same command", () => {
    expect(
      sameCall(CMD, callText(CMD, { command: "git  status " }), "git status"),
    ).toBe(true);
  });

  it("a long command rewritten a little is the same command", () => {
    expect(
      sameCall(
        CMD,
        callText(CMD, { command: long("1") }),
        callText(CMD, { command: long("2") }),
      ),
    ).toBe(true);
  });

  it("a short command that differs is a different command", () => {
    expect(sameCall(CMD, "git status", "git diff")).toBe(false);
  });

  it("a different tool is never the same call", () => {
    expect(sameCall("read_file", "{}", "{}", CMD)).toBe(false);
  });

  it("identical short search args are the same call", () => {
    const text = callText("grep_search", { query: "foo" });
    expect(sameCall("grep_search", text, text)).toBe(true);
  });

  it("a grep query rewritten a little is the same call", () => {
    expect(
      sameCall(
        "grep_search",
        callText("grep_search", {
          query:
            "Find the authentication helper used by the login form in the session store",
        }),
        callText("grep_search", {
          query:
            "Find the authentication helper used by the login forms in the session store",
        }),
      ),
    ).toBe(true);
  });

  it("a clearly different grep query is a different call", () => {
    expect(
      sameCall(
        "grep_search",
        callText("grep_search", {
          query:
            "Find the authentication helper used by the login form in the session store",
        }),
        callText("grep_search", {
          query: "List all network sockets opened at startup",
        }),
      ),
    ).toBe(false);
  });
});

describe("a call that was refused and comes back", () => {
  it("says nothing the first time", () => {
    expect(
      refusalSteer(recordRefusal("s", CMD, { command: long("1") }, "c1")),
    ).toBeNull();
  });

  it("tells the model not to send the call again the second time, for a small rewrite too", () => {
    recordRefusal("s", CMD, { command: long("1") }, "c1");
    const count = recordRefusal("s", CMD, { command: long("2") }, "c2");
    expect(count).toBe(REPEAT_REFUSAL_LIMIT);
    const note = refusalSteer(count)!;
    expect(note).toContain("2 times in a row");
    expect(note).toContain("Do not send this call again");
    expect(note).toContain("refused the same way");
  });

  it("counts a re-evaluation of one call once", () => {
    recordRefusal("s", CMD, { command: long("1") }, "c1");
    expect(recordRefusal("s", CMD, { command: long("1") }, "c1")).toBe(1);
  });

  it("starts again after a different call", () => {
    recordRefusal("s", CMD, { command: long("1") }, "c1");
    recordResult("s", "read_file", { filepath: "a.ts" }, "text", "c2");
    expect(recordRefusal("s", CMD, { command: long("1") }, "c3")).toBe(1);
  });

  it("keeps each session to itself", () => {
    recordRefusal("a", CMD, { command: long("1") }, "c1");
    expect(recordRefusal("b", CMD, { command: long("1") }, "c2")).toBe(1);
  });
});

describe("a call that ran with the same result again", () => {
  it("says nothing before the limit", () => {
    for (let i = 1; i < REPEAT_RESULT_LIMIT; i++) {
      const count = recordResult(
        "s",
        CMD,
        { command: "pytest -q" },
        "1 failed",
        `c${i}`,
      );
      expect(resultSteer(count)).toBeNull();
    }
  });

  it("says 'You just ran that same command N times' at the limit", () => {
    let count = 0;
    for (let i = 1; i <= REPEAT_RESULT_LIMIT; i++) {
      count = recordResult(
        "s",
        CMD,
        { command: "pytest -q" },
        "1 failed",
        `c${i}`,
      );
    }
    const note = resultSteer(count)!;
    expect(note).toContain(
      `You just ran that same command ${REPEAT_RESULT_LIMIT} times`,
    );
    expect(note).toContain("Do not send this call again");
    expect(note).not.toMatch(/change what you run|small rewrite of it, will/i);
  });

  it("treats a blank line and no output as the same empty result", () => {
    recordResult(
      "s",
      CMD,
      { command: "Get-ChildItem | Select-Object Name" },
      "",
      "c1",
    );
    const count = recordResult(
      "s",
      CMD,
      { command: "Get-ChildItem | Select-Object Name" },
      "\n",
      "c2",
    );
    expect(count).toBe(2);
  });

  it("does not count a command that gave a different result each time", () => {
    for (let i = 1; i <= 5; i++) {
      const count = recordResult(
        "s",
        CMD,
        { command: "tail -n 5 app.log" },
        `line ${i}`,
        `c${i}`,
      );
      expect(count).toBe(1);
    }
  });

  it("does not count the same command with other calls in between", () => {
    recordResult("s", CMD, { command: "pytest -q" }, "1 failed", "c1");
    recordResult("s", "edit_existing_file", { filepath: "a.py" }, "ok", "c2");
    expect(
      recordResult("s", CMD, { command: "pytest -q" }, "1 failed", "c3"),
    ).toBe(1);
  });

  it("counts grep queries rewritten a little with the same empty result", () => {
    const empty = "No matches.";
    recordResult(
      "s",
      "grep_search",
      {
        query:
          "Find the authentication helper used by the login form in the session store",
      },
      empty,
      "c1",
    );
    recordResult(
      "s",
      "grep_search",
      {
        query:
          "Find the authentication helper used by the login forms in the session store",
      },
      empty,
      "c2",
    );
    const count = recordResult(
      "s",
      "grep_search",
      {
        query:
          "Find the authentication helper used by the login form in the session store",
      },
      empty,
      "c3",
    );
    expect(count).toBe(REPEAT_RESULT_LIMIT);
    const note = resultSteer(count)!;
    expect(note).toContain(
      `You just ran that same call ${REPEAT_RESULT_LIMIT} times`,
    );
    expect(note).toContain("Do not send this call again");
  });

  it("does not count clearly different grep queries as repeats", () => {
    const empty = "No matches.";
    recordResult(
      "s",
      "grep_search",
      {
        query:
          "Find the authentication helper used by the login form in the session store",
      },
      empty,
      "c1",
    );
    const count = recordResult(
      "s",
      "grep_search",
      { query: "List all network sockets opened at startup" },
      empty,
      "c2",
    );
    expect(count).toBe(1);
  });

  it("counts rewritten empty grep results that name the new query", () => {
    const first =
      "Find the authentication helper used by the login form in the session store";
    const second =
      "Find the authentication helper used by the login forms in the session store";
    recordResult(
      "s",
      "grep_search",
      { query: first },
      emptyGrepResult(first),
      "c1",
    );
    const count = recordResult(
      "s",
      "grep_search",
      { query: second },
      emptyGrepResult(second),
      "c2",
    );
    expect(count).toBe(2);
  });

  it("counts rewritten empty codebase results that name the new query", () => {
    const first =
      "Find the authentication helper used by the login form in the session store";
    const second =
      "Find the authentication helper used by the login forms in the session store";
    const empty = (query: string) =>
      `Codebase search finished. Query: ${JSON.stringify(query)}\nNo results.\nThis is not an error: the search ran.`;
    recordResult("s", "codebase", { query: first }, empty(first), "c1");
    const count = recordResult(
      "s",
      "codebase",
      { query: second },
      empty(second),
      "c2",
    );
    expect(count).toBe(2);
  });
});
