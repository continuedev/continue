import * as fs from "node:fs";

import { v4 as uuidv4 } from "uuid";
import { describe, expect, it } from "vitest";

import type { ChatHistoryItem, Session, Tool } from "../index.js";

import { HistoryManager } from "./history.js";
import { getSessionFilePath, getSessionLogFilePath } from "./paths.js";

const TOOL: Tool = {
  type: "function",
  function: {
    name: "read_file",
    description: "Read a file. ".repeat(300),
    parameters: {
      type: "object",
      properties: { filepath: { type: "string" } },
    },
  },
  displayTitle: "Read file",
  wouldLikeTo: "read {{{ filepath }}}",
  isCurrently: "reading {{{ filepath }}}",
  hasAlready: "read {{{ filepath }}}",
  readonly: true,
  group: "Built-In",
  systemMessageDescription: { prefix: "To read a file, use\n".repeat(80) },
};

const CALL = {
  id: "c1",
  type: "function" as const,
  function: { name: "read_file", arguments: '{"filepath":"a.ts"}' },
};

function fatRound(): ChatHistoryItem[] {
  return [
    {
      message: { role: "assistant", content: "", toolCalls: [CALL] },
      contextItems: [],
      toolCallStates: [
        {
          toolCallId: "c1",
          // a separate copy, as the store held it
          toolCall: { ...CALL, function: { ...CALL.function } },
          status: "done",
          parsedArgs: { filepath: "a.ts" },
          tool: TOOL,
          output: [{ name: "a.ts", description: "file", content: "body" }],
        },
      ],
      promptLogs: [
        {
          modelTitle: "m",
          modelProvider: "p",
          prompt: "[prompt not kept: older request]",
          completion: "the model's answer",
        },
      ],
    },
    {
      message: { role: "tool", content: "body", toolCallId: "c1" },
      contextItems: [],
    },
  ];
}

function session(history: ChatHistoryItem[]): Session {
  return {
    sessionId: uuidv4(),
    title: "t",
    workspaceDirectory: "/ws",
    history,
  };
}

const user = (text: string): ChatHistoryItem => ({
  message: { role: "user", content: text },
  contextItems: [],
});

function logManager(): HistoryManager {
  const m = new HistoryManager();
  m.setSessionLog(true);
  return m;
}

describe("a saved session keeps only what is read back (slimHistory)", () => {
  it("writes finished tool calls without the model-facing tool text, in the log and in .json", async () => {
    const s = session([user("q"), ...fatRound()]);
    const fatBytes = JSON.stringify(s).length;

    const log = logManager();
    log.save(s);
    await log.flush(s.sessionId);
    const logBytes = fs.statSync(getSessionLogFilePath(s.sessionId)).size;
    expect(logBytes).toBeLessThan(fatBytes / 3);

    const json = new HistoryManager();
    const j = session([user("q"), ...fatRound()]);
    json.save(j);
    expect(fs.statSync(getSessionFilePath(j.sessionId)).size).toBeLessThan(
      fatBytes / 3,
    );
  });

  it("reads back the display fields, the output and the arguments of the call", async () => {
    const s = session([user("q"), ...fatRound()]);
    const m = logManager();
    m.save(s);
    await m.flush(s.sessionId);
    const back = new HistoryManager().load(s.sessionId);
    const state = back.history[1].toolCallStates![0];
    expect(state.tool).toMatchObject({
      displayTitle: "Read file",
      wouldLikeTo: "read {{{ filepath }}}",
      readonly: true,
      group: "Built-In",
    });
    expect(state.tool!.function).toEqual({ name: "read_file" });
    expect(state.output).toEqual([
      { name: "a.ts", description: "file", content: "body" },
    ]);
    expect(state.parsedArgs).toEqual({ filepath: "a.ts" });
    expect(state.toolCall).toEqual(CALL);
    expect(back.history[1].promptLogs![0]).toMatchObject({
      modelTitle: "m",
      // kept: the feedback buttons send the newest request's completion
      completion: "the model's answer",
    });
    // the conversation itself is untouched
    expect(back.history[0].message.content).toBe("q");
    expect(back.history[2].message.content).toBe("body");
  });

  it("does not change the session the caller passed in", () => {
    const s = session([user("q"), ...fatRound()]);
    const before = JSON.stringify(s);
    logManager().save(s);
    expect(JSON.stringify(s)).toBe(before);
  });
});

describe("a session saved before this change", () => {
  /** A .jsonl as an older build wrote it: the full tool text on each call. */
  function writeFatLog(s: Session): void {
    const lines = [
      JSON.stringify({
        t: "header",
        format: "continuous-session",
        v: 1,
        sessionId: s.sessionId,
      }),
      JSON.stringify({ t: "meta", k: "title", v: s.title }),
      JSON.stringify({
        t: "meta",
        k: "workspaceDirectory",
        v: s.workspaceDirectory,
      }),
      ...s.history.map((item, i) => JSON.stringify({ t: "item", i, v: item })),
    ];
    fs.writeFileSync(
      getSessionLogFilePath(s.sessionId),
      `${lines.join("\n")}\n`,
    );
  }

  it("is slim in memory once loaded", () => {
    const s = session([user("q"), ...fatRound()]);
    writeFatLog(s);
    const back = logManager().load(s.sessionId);
    expect(back.history[1].toolCallStates![0].tool!.function).toEqual({
      name: "read_file",
    });
    expect(JSON.stringify(back).length).toBeLessThan(
      JSON.stringify(s).length / 3,
    );
  });

  it("saving what was loaded appends nothing: slimmer items are not written again", async () => {
    const s = session([user("q"), ...fatRound()]);
    writeFatLog(s);
    const file = getSessionLogFilePath(s.sessionId);
    const before = fs.readFileSync(file, "utf8");

    const m = logManager();
    const loaded = m.load(s.sessionId);
    m.save(loaded);
    await m.flush(s.sessionId);
    expect(fs.readFileSync(file, "utf8")).toBe(before);
  });

  it("a new turn appends only the new items, never the old ones again", async () => {
    const s = session([user("q"), ...fatRound()]);
    writeFatLog(s);
    const file = getSessionLogFilePath(s.sessionId);
    const before = fs.readFileSync(file, "utf8");

    const m = logManager();
    const loaded = m.load(s.sessionId);
    m.save({ ...loaded, history: [...loaded.history, user("next")] });
    await m.flush(s.sessionId);
    const after = fs.readFileSync(file, "utf8");
    expect(after.startsWith(before)).toBe(true);
    const appended = after.slice(before.length).trim().split("\n");
    expect(appended).toHaveLength(1);
    expect(JSON.parse(appended[0])).toMatchObject({ t: "item", i: 3 });
  });

  it("a window that did not read the file saves the slim session over it without making a copy", async () => {
    const s = session([user("q"), ...fatRound()]);
    writeFatLog(s);
    const file = getSessionLogFilePath(s.sessionId);
    const before = fs.readFileSync(file, "utf8");
    const loaded = logManager().load(s.sessionId);

    // Another process: it holds what the first one loaded, and never read the file
    const other = logManager();
    const copies: unknown[] = [];
    other.onSessionDiverged((event) => copies.push(event));
    const saved = other.save({
      ...loaded,
      history: [...loaded.history, user("next")],
    });
    await other.flush(s.sessionId);

    expect(copies).toEqual([]);
    expect(saved.rev).not.toBeNull();
    const after = fs.readFileSync(file, "utf8");
    expect(after.startsWith(before)).toBe(true);
    const appended = after.slice(before.length).trim().split("\n");
    expect(appended).toHaveLength(1);
    expect(JSON.parse(appended[0])).toMatchObject({ t: "item", i: 3 });
  });

  it("a window that loaded it slim follows another window's turn without making a copy", async () => {
    const s = session([user("q"), ...fatRound()]);
    writeFatLog(s);
    const mine = logManager();
    const copies: unknown[] = [];
    mine.onSessionDiverged((event) => copies.push(event));
    const loaded = mine.load(s.sessionId);

    const other = logManager();
    const theirs = other.load(s.sessionId);
    other.save({ ...theirs, history: [...theirs.history, user("theirs")] });
    await other.flush(s.sessionId);

    // Behind the file, adding no turn: nothing of the other window is lost
    mine.save({ ...loaded, title: "renamed" });
    await mine.flush(s.sessionId);
    expect(copies).toEqual([]);
    const back = new HistoryManager().load(s.sessionId);
    expect(back.history).toHaveLength(4);
    expect(back.history[3].message.content).toBe("theirs");
  });

  it("an old .json session is slim once loaded too", () => {
    const s = session([user("q"), ...fatRound()]);
    fs.writeFileSync(getSessionFilePath(s.sessionId), JSON.stringify(s));
    const back = new HistoryManager().load(s.sessionId);
    expect(back.history[1].toolCallStates![0].tool!.function).toEqual({
      name: "read_file",
    });
  });
});

describe("what a card reads back from a finished call", () => {
  it("keeps the records beside the tool: repairs, recoveries, the decision, the sent arguments, the times", async () => {
    const [assistantItem, toolItem] = fatRound();
    const records = {
      argRepairs: [{ path: "filepath", from: "number", to: "string" }],
      recoveries: [{ kind: "json", before: "{a", after: '{"a":1}' }],
      sentArguments: '{"filepath": 1}',
      evidence: "arguments: string(14)",
      policyNote: "a rule asks first",
      policyRule: "read_file(*)",
      policySource: "rule",
      decision: { policy: "allowedWithPermission", source: "rule" },
      startedAt: 1000,
      endedAt: 2000,
    };
    const done: ChatHistoryItem = {
      ...assistantItem,
      toolCallStates: [
        { ...assistantItem.toolCallStates![0], ...(records as object) },
      ],
      interrupted: { reason: "stopped" } as never,
      appliedRules: [{ name: "r" } as never],
    };
    const s = session([user("q"), done, toolItem]);
    const m = logManager();
    m.save(s);
    await m.flush(s.sessionId);
    const back = new HistoryManager().load(s.sessionId);
    expect(back.history[1].toolCallStates![0]).toMatchObject(records);
    expect(back.history[1].interrupted).toEqual({ reason: "stopped" });
    expect(back.history[1].appliedRules).toEqual([{ name: "r" }]);
  });

  it("a session file with items of another shape still loads", () => {
    const s = session([user("q"), ...fatRound()]);
    const odd = [
      null,
      { contextItems: [], toolCallStates: [null, { status: "done" }] },
      {
        message: { role: "assistant", content: "", toolCalls: "x" },
        contextItems: [],
        toolCallStates: [{ status: "done", tool: { displayTitle: "T" } }],
      },
    ];
    fs.writeFileSync(
      getSessionFilePath(s.sessionId),
      JSON.stringify({ ...s, history: [...s.history, ...odd] }),
    );
    const back = new HistoryManager().load(s.sessionId);
    expect(back.history).toHaveLength(6);
    expect(back.history[1].toolCallStates![0].tool!.function).toEqual({
      name: "read_file",
    });
  });
});

describe("a call still running is kept whole", () => {
  it("saves a calling tool with its full definition, for the call that follows", async () => {
    const [assistantItem] = fatRound();
    const running: ChatHistoryItem = {
      ...assistantItem,
      toolCallStates: [
        { ...assistantItem.toolCallStates![0], status: "calling" },
      ],
    };
    const s = session([user("q"), running]);
    const m = logManager();
    m.save(s);
    await m.flush(s.sessionId);
    const back = new HistoryManager().load(s.sessionId);
    expect(back.history[1].toolCallStates![0].tool!.function.description).toBe(
      TOOL.function.description,
    );
  });
});
