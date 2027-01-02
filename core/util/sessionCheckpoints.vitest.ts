/**
 * First slice of session checkpoints: replay keeps item offsets, a save
 * keeps a summary without decoding the whole log, `loadRange` returns a
 * slice, and a conversation summary is a checkpoint marker.
 */
import * as fs from "node:fs";

import { v4 as uuidv4 } from "uuid";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { ChatHistoryItem, Session } from "../index.js";

import { HistoryManager } from "./history.js";
import { getSessionBlobFolderPath, getSessionLogFilePath } from "./paths.js";
import { BLOB_THRESHOLD_CHARS } from "./sessionBlobs.js";
import { replaySessionLog } from "./sessionLog.js";
import {
  checkpointsOfHistory,
  decodeReplayRange,
  partialHistoryForOpen,
  summaryOfEncodedItem,
} from "./sessionRange.js";

function user(text: string): ChatHistoryItem {
  return { message: { role: "user", content: text }, contextItems: [] };
}

function assistant(text: string): ChatHistoryItem {
  return { message: { role: "assistant", content: text }, contextItems: [] };
}

function big(seed: string, chars = BLOB_THRESHOLD_CHARS + 1000): string {
  let s = "";
  for (let i = 0; s.length < chars; i++) s += `${seed} line ${i}\n`;
  return s;
}

function session(history: ChatHistoryItem[]): Session {
  return {
    sessionId: uuidv4(),
    title: "Checkpoints",
    workspaceDirectory: "/ws",
    history,
  };
}

function logManager(): HistoryManager {
  const m = new HistoryManager();
  m.setSessionLog(true);
  return m;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("replay index", () => {
  it("records the byte offset of each item's newest line", () => {
    const header =
      '{"t":"header","format":"continuous-session","v":1,"sessionId":"x"}\n';
    const first =
      '{"t":"item","i":0,"v":{"message":{"role":"user","content":"a"},"contextItems":[]}}\n';
    const second =
      '{"t":"item","i":1,"v":{"message":{"role":"assistant","content":"b"},"contextItems":[]}}\n';
    const replaced =
      '{"t":"item","i":0,"v":{"message":{"role":"user","content":"A"},"contextItems":[]}}\n';
    const text = header + first + second + replaced;
    const r = replaySessionLog(text);
    expect("reason" in r).toBe(false);
    if ("reason" in r) return;
    expect(r.itemOffsets).toHaveLength(2);
    expect(r.itemOffsets[0]).toBe(Buffer.byteLength(header + first + second));
    expect(r.itemOffsets[1]).toBe(Buffer.byteLength(header + first));
    expect(text.slice(r.itemOffsets[0]).startsWith('{"t":"item","i":0')).toBe(
      true,
    );
  });

  it("drops offsets and checkpoints past a trunc", () => {
    const text =
      '{"t":"header","format":"continuous-session","v":1,"sessionId":"x"}\n' +
      '{"t":"item","i":0,"v":{"message":{"role":"user","content":"a"},"contextItems":[]}}\n' +
      '{"t":"item","i":1,"v":{"message":{"role":"assistant","content":"b"},"contextItems":[],"conversationSummary":"sum","conversationSummaryHistoryLength":2}}\n' +
      '{"t":"trunc","n":1}\n';
    const r = replaySessionLog(text);
    expect("reason" in r).toBe(false);
    if ("reason" in r) return;
    expect(r.items).toHaveLength(1);
    expect(r.itemOffsets).toHaveLength(1);
    expect(r.checkpoints).toEqual([]);
  });

  it("treats a conversation summary as a checkpoint and keeps the turns", () => {
    const text =
      '{"t":"header","format":"continuous-session","v":1,"sessionId":"x"}\n' +
      '{"t":"item","i":0,"v":{"message":{"role":"user","content":"a"},"contextItems":[]}}\n' +
      '{"t":"item","i":1,"v":{"message":{"role":"assistant","content":"b"},"contextItems":[],"conversationSummary":"what happened","conversationSummaryHistoryLength":2}}\n' +
      '{"t":"item","i":2,"v":{"message":{"role":"user","content":"c"},"contextItems":[]}}\n';
    const r = replaySessionLog(text);
    expect("reason" in r).toBe(false);
    if ("reason" in r) return;
    expect(r.items).toHaveLength(3);
    expect(r.checkpoints).toEqual([{ index: 1, historyLength: 2 }]);
  });
});

describe("summaries without decoding every blob", () => {
  it("reads a summary and leaves other blobs unread", () => {
    const seen: string[] = [];
    const item = {
      message: { role: "assistant", content: "b" },
      contextItems: [],
      conversationSummary: { $blob: "a".repeat(64), n: 20 },
      conversationSummaryHistoryLength: 4,
      toolCallStates: [
        { output: [{ content: { $blob: "b".repeat(64), n: 20 } }] },
      ],
    };
    const summary = summaryOfEncodedItem(item, (hash) => {
      seen.push(hash);
      return hash === "a".repeat(64) ? "the summary text" : "SHOULD NOT READ";
    });
    expect(summary).toEqual({
      conversationSummary: "the summary text",
      conversationSummaryHistoryLength: 4,
    });
    expect(seen).toEqual(["a".repeat(64)]);
  });
});

describe("save keeps a summary without a full decode", () => {
  it("restores a summary a stale log save left out, even if other blobs are gone", async () => {
    const m = logManager();
    const output = big("tool-out");
    const s = session([
      user("hello"),
      {
        message: { role: "assistant", content: "hi" },
        contextItems: [],
        conversationSummary: "The summary.",
        conversationSummaryHistoryLength: 2,
      },
      {
        message: {
          role: "assistant",
          content: "",
          toolCalls: [
            {
              id: "c1",
              type: "function",
              function: { name: "read_file", arguments: "{}" },
            },
          ],
        },
        contextItems: [],
        toolCallStates: [
          {
            toolCallId: "c1",
            toolCall: {
              id: "c1",
              type: "function",
              function: { name: "read_file", arguments: "{}" },
            },
            status: "done",
            parsedArgs: {},
            output: [{ name: "a.ts", description: "file", content: output }],
          },
        ],
      } as ChatHistoryItem,
      {
        message: { role: "tool", content: output, toolCallId: "c1" },
        contextItems: [],
      },
    ]);
    m.save(s);
    await m.flush(s.sessionId);
    const blobs = getSessionBlobFolderPath(s.sessionId);
    expect(fs.existsSync(blobs)).toBe(true);
    fs.rmSync(blobs, { recursive: true, force: true });

    m.save({
      ...s,
      history: s.history.map((item) => {
        const {
          conversationSummary: _s,
          conversationSummaryHistoryLength: _n,
          ...rest
        } = item;
        return rest;
      }),
    });
    await m.flush(s.sessionId);

    const replay = replaySessionLog(
      fs.readFileSync(getSessionLogFilePath(s.sessionId), "utf8"),
    );
    expect("reason" in replay).toBe(false);
    if ("reason" in replay) return;
    expect((replay.items[1] as ChatHistoryItem).conversationSummary).toBe(
      "The summary.",
    );
    expect(replay.checkpoints).toEqual([{ index: 1, historyLength: 2 }]);
    m.delete(s.sessionId);
  });
});

describe("history/loadRange", () => {
  it("returns items [from, to) of a log and the session length", async () => {
    const m = logManager();
    const s = session([
      user("one"),
      assistant("two"),
      { ...user("three"), conversationSummary: "so far" },
      assistant("four"),
    ]);
    m.save(s);
    await m.flush(s.sessionId);

    const range = m.loadRange(s.sessionId, 1, 3);
    expect(range).toMatchObject({
      sessionId: s.sessionId,
      from: 1,
      to: 3,
      length: 4,
    });
    expect(range.items.map((item) => item.message.content)).toEqual([
      "two",
      "three",
    ]);
    expect(range.checkpoints).toEqual([{ index: 2 }]);
    expect(m.load(s.sessionId).history).toHaveLength(4);
    m.delete(s.sessionId);
  });

  it("slices a legacy .json session the same way", () => {
    const m = new HistoryManager();
    const s = session([user("one"), assistant("two"), user("three")]);
    m.save(s);
    const range = m.loadRange(s.sessionId, 0, 2);
    expect(range.length).toBe(3);
    expect(range.items.map((item) => item.message.content)).toEqual([
      "one",
      "two",
    ]);
    m.delete(s.sessionId);
  });

  it("a stale .json save does not strip a summary the file already holds", () => {
    const m = new HistoryManager();
    const s = session([
      user("hello"),
      {
        ...assistant("hi"),
        conversationSummary: "The summary.",
        conversationSummaryHistoryLength: 2,
      },
    ]);
    m.save(s);
    m.save({
      ...s,
      history: s.history.map((item) => {
        const {
          conversationSummary: _s,
          conversationSummaryHistoryLength: _n,
          ...rest
        } = item;
        return rest;
      }),
    });
    expect(m.load(s.sessionId).history[1].conversationSummary).toBe(
      "The summary.",
    );
    m.delete(s.sessionId);
  });

  it("decodes only the requested range of a blob-backed log", async () => {
    const m = logManager();
    const early = big("early");
    const late = big("late");
    const s = session([
      user("start"),
      assistant(early),
      user("mid"),
      assistant(late),
    ]);
    m.save(s);
    await m.flush(s.sessionId);
    const range = m.loadRange(s.sessionId, 2, 4);
    expect(range.items[0].message.content).toBe("mid");
    expect(range.items[1].message.content).toBe(late);
    m.delete(s.sessionId);
  });
});

describe("checkpointsOfHistory", () => {
  it("lists every item that holds a summary", () => {
    expect(
      checkpointsOfHistory([
        user("a"),
        { ...assistant("b"), conversationSummary: "s1" },
        user("c"),
        {
          ...assistant("d"),
          conversationSummary: "s2",
          conversationSummaryHistoryLength: 4,
        },
      ]),
    ).toEqual([{ index: 1 }, { index: 3, historyLength: 4 }]);
  });
});

describe("decodeReplayRange", () => {
  it("does not read blobs of items outside the range", () => {
    const header =
      '{"t":"header","format":"continuous-session","v":1,"sessionId":"x"}\n';
    const earlyHash = "c".repeat(64);
    const lateHash = "d".repeat(64);
    const text =
      header +
      `{"t":"item","i":0,"v":{"message":{"role":"assistant","content":{"$blob":"${earlyHash}","n":8}},"contextItems":[]}}\n` +
      `{"t":"item","i":1,"v":{"message":{"role":"user","content":"keep"},"contextItems":[]}}\n` +
      `{"t":"item","i":2,"v":{"message":{"role":"assistant","content":{"$blob":"${lateHash}","n":8}},"contextItems":[]}}\n`;
    const r = replaySessionLog(text);
    expect("reason" in r).toBe(false);
    if ("reason" in r) return;
    const seen: string[] = [];
    const items = decodeReplayRange(
      r,
      (hash) => {
        seen.push(hash);
        return hash === lateHash ? "late text" : "early text";
      },
      1,
      3,
    );
    expect(items.map((item) => item.message.content)).toEqual([
      "keep",
      "late text",
    ]);
    expect(seen).toEqual([lateHash]);
  });
});

describe("opening from a checkpoint", () => {
  it("leaves a short session whole", () => {
    const history = [
      user("one"),
      { ...assistant("two"), conversationSummary: "so far" },
      assistant("three"),
    ];
    expect(partialHistoryForOpen(history)).toEqual({ history, from: 0 });
  });

  it("opens a long old session from its newest summary and keeps the person's earlier messages", () => {
    const history: ChatHistoryItem[] = [];
    for (let i = 0; i < 90; i++) {
      history.push(i % 2 === 0 ? user(`u${i}`) : assistant(`a${i}`));
    }
    history[80] = {
      ...history[80],
      conversationSummary: "checkpoint",
    };
    const opened = partialHistoryForOpen(history);
    expect(opened.from).toBe(80);
    expect(opened.history).toHaveLength(90);
    expect(opened.history[1].historyUnloaded).toBe(true);
    expect(opened.history[0].message.content).toBe("u0");
    expect(opened.history[81].message.content).toBe("a81");
    expect(opened.history[80].conversationSummary).toBe("checkpoint");
  });

  it("loadOpen returns the tail, and a save of those stubs does not drop the prefix", async () => {
    const m = logManager();
    const history: ChatHistoryItem[] = [];
    for (let i = 0; i < 90; i++) {
      history.push(i % 2 === 0 ? user(`u${i}`) : assistant(`a${i}`));
    }
    history[80] = { ...assistant("summary turn"), conversationSummary: "kept" };
    const s = session(history);
    m.save(s);
    await m.flush(s.sessionId);

    const opened = m.loadOpen(s.sessionId);
    expect(opened.from).toBe(80);
    expect(opened.session.history[1].historyUnloaded).toBe(true);
    expect(opened.session.history[0].message.content).toBe("u0");
    expect(opened.rev).toBeTruthy();

    m.save(opened.session);
    await m.flush(s.sessionId);
    const again = m.load(s.sessionId);
    expect(again.history).toHaveLength(90);
    expect(again.history[1].message.content).toBe("a1");
    expect(again.history[80].conversationSummary).toBe("kept");
    m.delete(s.sessionId);
  });
});
