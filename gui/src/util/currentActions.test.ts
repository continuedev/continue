import type { Tool, ToolCallState } from "core";
import { incrementalParseJson } from "core/util/incrementalParseJson";
import { describe, expect, it } from "vitest";
import {
  ACTION_TEXT,
  actionKind,
  type ActionKind,
} from "core/tools/actionText";
import {
  ACTION_LINGER_MS,
  actionEntry,
  type ActionContext,
  selectCurrentActions,
} from "./currentActions";

const T0 = 1_000_000;
const SECRET = "sk-abcdefghijklmnopqrstuvwx";

function call(
  name: string,
  args: Record<string, unknown> | string,
  status: ToolCallState["status"] = "calling",
  extra: Partial<ToolCallState> = {},
): ToolCallState {
  const raw = typeof args === "string" ? args : JSON.stringify(args);
  return {
    toolCallId: name,
    status,
    toolCall: {
      id: name,
      type: "function",
      function: { name, arguments: raw },
    },
    parsedArgs: incrementalParseJson(raw || "{}")[1],
    ...extra,
  };
}

const ctx = (over: Partial<ActionContext> = {}): ActionContext => ({
  now: T0,
  streaming: true,
  ...over,
});
const text = (c: ToolCallState, over: Partial<ActionContext> = {}) =>
  actionEntry(c, ctx(over))?.text;

const mcp = { group: "ghidra", originalFunctionName: "decompile_function" };

describe("the kind of an action", () => {
  it.each<[string, ActionKind]>([
    ["run_terminal_command", "terminal"],
    ["read_command_output", "terminal"],
    ["edit_existing_file", "edit"],
    ["single_find_and_replace", "edit"],
    ["multi_edit", "edit"],
    ["create_new_file", "create"],
    ["read_file", "read"],
    ["read_file_range", "read"],
    ["grep_search", "search"],
    ["file_glob_search", "search"],
    ["ls", "list"],
    ["fetch_url_content", "web"],
    ["search_web", "web"],
    ["subagent", "subagent"],
    ["present_plan", "plan"],
    ["task_list", "plan"],
    ["view_diff", "other"],
  ])("%s is %s", (name, kind) => {
    expect(actionKind(call(name, {}))).toBe(kind);
  });

  it("is the MCP kind for a tool of an MCP server, whatever its name", () => {
    expect(
      actionKind(call("read_file", {}, "calling", { tool: mcp as Tool })),
    ).toBe("mcp");
  });

  it("has a glyph, a label and a composing phrase for every kind", () => {
    for (const words of Object.values(ACTION_TEXT.kind)) {
      expect(words.icon).toMatch(/Icon$/);
      expect(words.label).toBeTruthy();
      expect(words.composing).toMatch(/^(writing|choosing) /);
    }
  });
});

describe("an entry of the actions line, by kind", () => {
  it.each<[string, ToolCallState, string]>([
    [
      "terminal",
      call("run_terminal_command", { command: "npm test\necho done" }),
      "Terminal · npm test · running",
    ],
    [
      "edit",
      call("single_find_and_replace", {
        filepath: "src/foo.ts",
        old_string: "a",
        new_string: "b",
      }),
      "Edit · src/foo.ts · running",
    ],
    [
      "new file",
      call("create_new_file", { filepath: "src/foo.ts", contents: "x" }),
      "New file · src/foo.ts · running",
    ],
    [
      "read with a range",
      call("read_file_range", {
        filepath: "src/foo.ts",
        startLine: 10,
        endLine: 40,
      }),
      "Read · src/foo.ts · lines 10 to 40 · running",
    ],
    [
      "search",
      call("grep_search", { query: "useThrottledValue" }),
      "Search · useThrottledValue · running",
    ],
    ["list", call("ls", { dirPath: "src/util" }), "List · src/util · running"],
    [
      "list with no folder",
      call("ls", {}),
      "List · the workspace folder · running",
    ],
    [
      "web: the host only",
      call("fetch_url_content", {
        url: "https://user:pw@example.com/a/b?token=1",
      }),
      "Web · example.com · running",
    ],
    [
      "MCP: the server, the tool and its target",
      call("mcp_ghidra_decompile", { path: "bin/app" }, "calling", {
        tool: mcp as Tool,
      }),
      "ghidra · decompile_function · bin/app · running",
    ],
    [
      "subagent",
      call("subagent", { description: "Find the parser", prompt: "..." }),
      "Subagent · Find the parser · running",
    ],
    [
      "plan",
      call("present_plan", { title: "Split the reader" }),
      "Plan · Split the reader · running",
    ],
    [
      "another tool, by its title",
      call("view_diff", {}, "calling", {
        tool: { displayTitle: "View Diff", group: "Built-In" } as Tool,
      }),
      "View Diff · running",
    ],
  ])("%s", (_, c, expected) => {
    expect(text(c)).toBe(expected);
  });

  it("shortens a long path to its last two parts and a long command to one line", () => {
    expect(
      text(
        call("read_file", {
          filepath: "packages/app/src/components/deep/nested/Widget.tsx",
        }),
      ),
    ).toBe("Read · …/nested/Widget.tsx · running");
    const long = text(
      call("run_terminal_command", { command: "x".repeat(200) }),
    )!;
    expect(long.length).toBeLessThan(90);
    expect(long).toContain("…");
  });

  it("uses the icon the tool's card uses when the tool names one", () => {
    const tool = { toolCallIcon: "FolderOpenIcon", group: "Built-In" } as Tool;
    expect(actionEntry(call("ls", {}, "calling", { tool }), ctx())?.icon).toBe(
      "FolderOpenIcon",
    );
    expect(actionEntry(call("ls", {}), ctx())?.icon).toBe("FolderIcon");
  });
});

describe("an entry of the actions line, by state", () => {
  it("says what is being written until the object is readable, then the object and its size so far", () => {
    expect(text(call("run_terminal_command", "", "generating"))).toBe(
      "Terminal · writing a command",
    );
    expect(
      text(call("run_terminal_command", '{"command": "npm te', "generating")),
    ).toBe("Terminal · writing a command · 6 characters so far");
    expect(
      text(
        call(
          "create_new_file",
          '{"filepath": "src/foo.ts", "contents": "a\\nb\\nc',
          "generating",
        ),
      ),
    ).toBe("New file · src/foo.ts · 3 lines so far");
    expect(
      text(
        call(
          "create_new_file",
          { filepath: "src/foo.ts", contents: "a\nb" },
          "generating",
        ),
      ),
    ).toBe("New file · src/foo.ts · 2 lines received");
  });

  it("names the step of the check that runs", () => {
    const c = call(
      "run_terminal_command",
      { command: "npm test" },
      "generated",
    );
    expect(text(c)).toBe("Terminal · npm test · being checked");
    expect(text(c, { checkStep: "arguments" })).toBe(
      "Terminal · npm test · checking the arguments",
    );
    expect(text(c, { checkStep: "edit-file" })).toBe(
      "Terminal · npm test · reading the file",
    );
    expect(text(c, { checkStep: "rules" })).toBe(
      "Terminal · npm test · checking your rules",
    );
    expect(text(c, { checkStep: "reviewer" })).toBe(
      "Terminal · npm test · asking the reviewer model",
    );
    expect(text(c, { checkStep: "audit" })).toBe(
      "Terminal · npm test · recording the refusal",
    );
  });

  it("says a written call waits for the person once no request is under way", () => {
    expect(
      text(call("run_terminal_command", { command: "npm test" }, "generated"), {
        streaming: false,
      }),
    ).toBe("Terminal · npm test · waiting for you");
  });

  it("times a running call from 3 s on, and says how long a wait for a command may be", () => {
    const run = (ms: number) =>
      text(
        call("run_terminal_command", { command: "npm test" }, "calling", {
          startedAt: T0 - ms,
        }),
      );
    expect(run(2_000)).toBe("Terminal · npm test · running");
    expect(run(12_000)).toBe("Terminal · npm test · running 12 s");
    expect(
      text(
        call("read_command_output", { waitSeconds: 60 }, "calling", {
          startedAt: T0 - 12_000,
        }),
      ),
    ).toBe("Terminal · command output · waiting up to 60 s, 12 s");
  });

  it("shows how a call ended for a moment, then drops it", () => {
    const ended = (
      status: ToolCallState["status"],
      extra: Partial<ToolCallState> = {},
      ago = 1_000,
    ) =>
      text(
        call("read_file", { filepath: "a.ts" }, status, {
          endedAt: T0 - ago,
          ...extra,
        }),
      );
    expect(ended("done")).toBe("Read · a.ts · done");
    expect(ended("errored")).toBe("Read · a.ts · failed");
    expect(ended("canceled")).toBe("Read · a.ts · cancelled");
    expect(
      ended("errored", {
        decision: { outcome: "blocked", source: "rule" },
      }),
    ).toBe("Read · a.ts · not run");
    expect(ended("done", {}, ACTION_LINGER_MS)).toBeUndefined();
    // A call from before times were kept
    expect(
      text(call("read_file", { filepath: "a.ts" }, "done")),
    ).toBeUndefined();
  });

  it("hides a credential in the object", () => {
    const line = text(
      call("run_terminal_command", { command: `API_TOKEN=${SECRET} npm test` }),
    )!;
    expect(line).toContain("API_TOKEN=");
    expect(line).toContain("npm test");
    expect(line).not.toContain(SECRET);
    const query = text(call("grep_search", { query: `Bearer ${SECRET}` }))!;
    expect(query).not.toContain(SECRET);
  });

  it("writes out hidden characters in the object", () => {
    const line = text(
      call("run_terminal_command", { command: "rm \u202Egnp.exe" }),
    )!;
    expect(line).not.toContain("\u202E");
    expect(line).toContain("⟦U+202E⟧");
  });

  it("hides a secret whose quote closes on a later line", () => {
    const line = text(
      call("run_terminal_command", { command: 'API_KEY="zq7one\nzq7two" x' }),
    )!;
    expect(line).not.toContain("zq7");
  });
});

describe("selectCurrentActions", () => {
  const state = (
    calls: ToolCallState[],
    isStreaming = true,
    checkStep?: string,
  ) =>
    ({
      session: {
        isStreaming,
        streamActivity: checkStep
          ? { checkStep: { step: checkStep } }
          : undefined,
        history: [
          { message: { role: "user", content: "old" } },
          {
            message: { role: "assistant", content: "" },
            toolCallStates: [
              call("read_file", { filepath: "old.ts" }, "calling"),
            ],
          },
          { message: { role: "user", content: "hi" } },
          {
            message: { role: "assistant", content: "" },
            toolCallStates: calls,
          },
        ],
      },
    }) as any;

  it("is inactive with no entries when no turn runs", () => {
    expect(selectCurrentActions(state([], false), T0)).toEqual({
      active: false,
      entries: [],
    });
  });

  it("is active with no entry while a reply is only text", () => {
    expect(selectCurrentActions(state([]), T0)).toEqual({
      active: true,
      entries: [],
    });
  });

  it("stays active while a call waits for the person after the stream ended", () => {
    const got = selectCurrentActions(
      state(
        [call("run_terminal_command", { command: "npm test" }, "generated")],
        false,
      ),
      T0,
    );
    expect(got.active).toBe(true);
    expect(got.entries.map((e) => e.text)).toEqual([
      "Terminal · npm test · waiting for you",
    ]);
  });

  it("lists the current turn's parallel calls, those in progress before those that just ended", () => {
    const got = selectCurrentActions(
      state(
        [
          call("read_file", { filepath: "a.ts" }, "done", {
            endedAt: T0 - 500,
          }),
          call("grep_search", { query: "x" }, "calling"),
          call("ls", { dirPath: "src" }, "generated"),
          call("create_new_file", { filepath: "old.ts" }, "done", {
            endedAt: T0 - 60_000,
          }),
        ],
        true,
        "rules",
      ),
      T0,
    );
    expect(got.entries.map((e) => e.text)).toEqual([
      "Search · x · running",
      "List · src · checking your rules",
      "Read · a.ts · done",
    ]);
    expect(got.entries.map((e) => e.state)).toEqual([
      "running",
      "checking",
      "done",
    ]);
  });
});

describe("a command that ended, as its card draws it", () => {
  const ended = (statusMessage: string, status: "done" | "errored" = "done") =>
    call("run_terminal_command", { command: "npm test" }, status, {
      endedAt: T0 - 500,
      output: [
        {
          name: "Terminal",
          description: "",
          content: "",
          status: statusMessage,
        },
      ],
    });

  it("says the exit code of a program that said no, not done or failed", () => {
    for (const status of ["done", "errored"] as const) {
      const c = ended("Command failed with exit code 2", status);
      expect(text(c)).toBe("Terminal · npm test · exit code 2");
      expect(actionEntry(c, ctx())?.state).toBe("exited");
    }
  });

  it("says failed for a command cut short", () => {
    expect(text(ended("Command timed out"))).toBe(
      "Terminal · npm test · failed",
    );
    expect(text(ended("Command completed"))).toBe("Terminal · npm test · done");
  });
});
