/**
 * The run fields of a session (SessionRunFields: status, statusAt, parent,
 * agent, workspace; multi-session MS0b). Nothing writes them yet; what must
 * hold is that they are stored in the session file and sessions.json, read
 * back, kept by every save that leaves them out (a client never sends them),
 * by a rename, pin and archive, and by another window's save; and that a
 * fork or a copy does not take over the parent, status or workspace.
 */
import * as fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { v4 as uuidv4 } from "uuid";
import { afterEach, describe, expect, it, vi } from "vitest";

import type {
  ChatHistoryItem,
  Session,
  SessionBackground,
  SessionRunFields,
} from "../index.js";

import { forkSession } from "./forkSession.js";
import { HistoryManager } from "./history.js";
import {
  getSessionFilePath,
  getSessionLogFilePath,
  getSessionsListPath,
} from "./paths.js";
import { leaseDir } from "./sessionLeases.js";
import { slimHistory } from "./slimHistory.js";

function user(text: string): ChatHistoryItem {
  return { message: { role: "user", content: text }, contextItems: [] };
}

function assistant(text: string): ChatHistoryItem {
  return { message: { role: "assistant", content: text }, contextItems: [] };
}

function session(history: ChatHistoryItem[], extra: Partial<Session> = {}) {
  const s: Session = {
    sessionId: uuidv4(),
    title: "A title",
    workspaceDirectory: "/ws",
    history,
    ...extra,
  };
  return s;
}

const RUN: Required<SessionRunFields> = {
  status: "needs-you",
  statusAt: 1234,
  parent: { sessionId: "p-1", toolCallId: "call_1" },
  agent: "explore",
  workspace: { kind: "worktree", path: "/wt/a", branch: "continued/a" },
};

function listed(id: string) {
  const list = JSON.parse(fs.readFileSync(getSessionsListPath(), "utf8"));
  return list.find((s: { sessionId: string }) => s.sessionId === id);
}

function runOf(s: object): SessionRunFields {
  const r = s as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const k of ["status", "statusAt", "parent", "agent", "workspace"]) {
    if (r[k] !== undefined) out[k] = r[k];
  }
  return out as SessionRunFields;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe.each([
  ["json", false],
  ["log", true],
] as const)("run fields with %s storage", (_name, useLog) => {
  function manager(): HistoryManager {
    const m = new HistoryManager();
    m.setSessionLog(useLog);
    return m;
  }

  it("round-trips through the session file and sessions.json", async () => {
    const m = manager();
    const s = session([user("q"), assistant("a")], RUN);
    m.save(s);
    await m.flush();
    expect(runOf(new HistoryManager().load(s.sessionId))).toEqual(RUN);
    expect(runOf(listed(s.sessionId))).toEqual(RUN);
  });

  it("are kept by a whole save that leaves them out", async () => {
    const m = manager();
    const s = session([user("q"), assistant("a")]);
    m.save(s);
    m.setRunFields(s.sessionId, RUN);
    // The client's next save holds no run field
    m.save({ ...s, history: [...s.history, user("more")] });
    await m.flush();
    const back = new HistoryManager().load(s.sessionId);
    expect(back.history).toHaveLength(3);
    expect(runOf(back)).toEqual(RUN);
    expect(runOf(listed(s.sessionId))).toEqual(RUN);
  });

  it("are kept by a save from a process that loaded the session", async () => {
    const first = manager();
    const s = session([user("q"), assistant("a")], RUN);
    first.save(s);
    await first.flush();
    // Another process (the CLI, a window after a reload) loads and saves it
    const other = manager();
    const loaded = other.load(s.sessionId);
    const { status, statusAt, parent, agent, workspace, ...clientView } =
      loaded;
    other.save({ ...clientView, history: [...loaded.history, user("more")] });
    await other.flush();
    expect(runOf(new HistoryManager().load(s.sessionId))).toEqual(RUN);
  });

  it("setRunFields with undefined removes one and keeps the rest", async () => {
    const m = manager();
    const s = session([user("q"), assistant("a")], RUN);
    m.save(s);
    const entry = m.setRunFields(s.sessionId, {
      status: "done",
      workspace: undefined,
    });
    await m.flush();
    const { workspace, ...rest } = RUN;
    const expected = { ...rest, status: "done" };
    expect(runOf(entry)).toEqual(expected);
    expect(runOf(new HistoryManager().load(s.sessionId))).toEqual(expected);
    expect(runOf(listed(s.sessionId))).toEqual(expected);
  });

  it("survive a rename, a pin and an archive", async () => {
    const m = manager();
    const s = session([user("q"), assistant("a")], RUN);
    m.save(s);
    await m.flush();
    const other = manager();
    other.rename(s.sessionId, "Renamed");
    other.setPinned(s.sessionId, true);
    other.setArchived(s.sessionId, true);
    await other.flush();
    const back = new HistoryManager().load(s.sessionId);
    expect(back.title).toBe("Renamed");
    expect(runOf(back)).toEqual(RUN);
    expect(runOf(listed(s.sessionId))).toEqual(RUN);
    expect(listed(s.sessionId).archived).toBeTypeOf("number");
    expect(listed(s.sessionId).pinned).toBeTypeOf("number");
  });

  it("excludeChildren leaves out sessions with a parent", async () => {
    const m = manager();
    const child = session([user("c"), assistant("a")], RUN);
    const top = session([user("t"), assistant("a")]);
    m.save(child);
    m.save(top);
    await m.flush();
    const ids = (opts: { excludeChildren?: boolean }) =>
      m.list(opts).map((x) => x.sessionId);
    expect(ids({})).toEqual(
      expect.arrayContaining([child.sessionId, top.sessionId]),
    );
    expect(ids({ excludeChildren: true })).toContain(top.sessionId);
    expect(ids({ excludeChildren: true })).not.toContain(child.sessionId);
  });
});

describe("run fields in the session log, with other windows", () => {
  function logManager(): HistoryManager {
    const m = new HistoryManager();
    m.setSessionLog(true);
    return m;
  }

  it("a status another window set is not reverted by this window's save", async () => {
    const m = logManager();
    const s = session([user("q"), assistant("a")], { status: "working" });
    m.save(s);
    await m.flush(s.sessionId);
    // Another window sets the status: one field line
    fs.appendFileSync(
      getSessionLogFilePath(s.sessionId),
      `${JSON.stringify({ t: "meta", k: "status", v: "done" })}\n`,
    );
    // This window still holds "working" (it never changed it) and saves
    m.save({ ...s, status: "working", title: "Still here" });
    await m.flush(s.sessionId);
    const back = new HistoryManager().load(s.sessionId);
    expect(back.status).toBe("done");
    expect(back.title).toBe("Still here");
  });

  it("a delta save leaves the run fields as they are", async () => {
    const m = logManager();
    const s = session([user("q")], RUN);
    const { rev } = m.save(s);
    m.saveDelta({
      sessionId: s.sessionId,
      baseRev: rev!,
      length: 2,
      items: [{ index: 1, item: assistant("a") }],
      meta: { title: s.title, workspaceDirectory: s.workspaceDirectory },
    });
    await m.flush(s.sessionId);
    const back = new HistoryManager().load(s.sessionId);
    expect(back.history).toHaveLength(2);
    expect(runOf(back)).toEqual(RUN);
  });

  it("the copy made when windows diverge keeps the agent and nothing else of them", async () => {
    const m = logManager();
    const diverged: string[] = [];
    m.onSessionDiverged((e) => diverged.push(e.copyId));
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const s = session([user("q")], RUN);
    const { rev } = m.save(s);
    await m.flush(s.sessionId);
    fs.appendFileSync(
      getSessionLogFilePath(s.sessionId),
      `${JSON.stringify({ t: "item", i: 1, v: assistant("other window") })}\n`,
    );
    m.saveDelta({
      sessionId: s.sessionId,
      baseRev: rev!,
      length: 2,
      items: [{ index: 1, item: assistant("mine") }],
      meta: {},
    });
    await m.flush(s.sessionId);
    expect(diverged).toHaveLength(1);
    expect(runOf(new HistoryManager().load(s.sessionId))).toEqual(RUN);
    expect(runOf(new HistoryManager().load(diverged[0]))).toEqual({
      agent: RUN.agent,
    });
  });

  it("the copy made from a whole save behind the file keeps only the agent", async () => {
    const m = logManager();
    const diverged: string[] = [];
    m.onSessionDiverged((e) => diverged.push(e.copyId));
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const s = session([user("q")]);
    m.save(s);
    await m.flush(s.sessionId);
    // Another window adds a turn; this process's next write (fields only)
    // takes the file as it is, and checks the client's next whole save
    fs.appendFileSync(
      getSessionLogFilePath(s.sessionId),
      `${JSON.stringify({ t: "item", i: 1, v: assistant("other window") })}\n`,
    );
    m.setRunFields(s.sessionId, RUN);
    await m.flush(s.sessionId);
    // This window's client still has only its own turn, plus one more
    m.save({ ...s, history: [user("q"), assistant("mine")] });
    await m.flush();
    expect(diverged).toHaveLength(1);
    expect(runOf(new HistoryManager().load(s.sessionId))).toEqual(RUN);
    expect(runOf(new HistoryManager().load(diverged[0]))).toEqual({
      agent: RUN.agent,
    });
  });
});

/**
 * `history/setRunFields`: the status a window derives for a session it runs
 * (multi-session MS1), written through `setLiveStatus`.
 */
describe.each([
  ["json", false],
  ["log", true],
] as const)("a live status with %s storage", (_name, useLog) => {
  function manager(): HistoryManager {
    const m = new HistoryManager();
    m.setSessionLog(useLog);
    return m;
  }
  const listIds = () =>
    (
      JSON.parse(fs.readFileSync(getSessionsListPath(), "utf8")) as {
        sessionId: string;
      }[]
    ).map((e) => e.sessionId);

  it("writes the status and its time, and nothing else: not the history, the title, the list order or the date", async () => {
    const m = manager();
    const a = session([user("a"), assistant("1")]);
    const b = session([user("b"), assistant("2")]);
    m.save(a);
    m.save(b);
    await m.flush();
    const orderBefore = listIds();
    const entryBefore = listed(a.sessionId);

    const entry = m.setLiveStatus(a.sessionId, {
      status: "queued",
      statusAt: 99,
    });
    await m.flush();

    expect(entry).toMatchObject({ status: "queued", statusAt: 99 });
    expect(listIds()).toEqual(orderBefore);
    const entryAfter = listed(a.sessionId);
    expect(entryAfter.dateCreated).toBe(entryBefore.dateCreated);
    expect(entryAfter.title).toBe(entryBefore.title);
    expect(entryAfter.messageCount).toBe(entryBefore.messageCount);
    expect(runOf(entryAfter)).toEqual({ status: "queued", statusAt: 99 });
    const back = new HistoryManager().load(a.sessionId);
    expect(back.history).toEqual(a.history);
    expect(back.title).toBe(a.title);
    expect(runOf(back)).toEqual({ status: "queued", statusAt: 99 });
    expect(runOf(listed(b.sessionId))).toEqual({});
  });

  it("leaves a slimmed history as the save left it, with what is read back of a finished call", async () => {
    const m = manager();
    const toolCall = {
      id: "call_1",
      type: "function" as const,
      function: { name: "read_file", arguments: "{}" },
    };
    const called = {
      message: { role: "assistant", content: "", toolCalls: [toolCall] },
      contextItems: [],
      toolCallStates: [
        {
          toolCallId: "call_1",
          toolCall: { ...toolCall, function: { ...toolCall.function } },
          status: "done",
          parsedArgs: {},
          output: [{ name: "Result", description: "", content: "x" }],
          tool: {
            type: "function",
            displayTitle: "Read",
            readonly: true,
            group: "Built-In",
            function: {
              name: "read_file",
              description: "The text the model reads",
              parameters: { type: "object", properties: {} },
            },
            systemMessageDescription: { prefix: "To read a file" },
          },
        },
      ],
    } as unknown as ChatHistoryItem;
    const s = session([user("q"), called]);
    m.save(s);
    await m.flush();
    const saved = new HistoryManager().load(s.sessionId).history;
    expect(saved).toEqual(slimHistory(s.history));

    m.setLiveStatus(s.sessionId, { status: "working", statusAt: 1 });
    await m.flush();
    m.setLiveStatus(s.sessionId, { status: "done", statusAt: 2 });
    await m.flush();

    const back = new HistoryManager().load(s.sessionId);
    expect(back.history).toEqual(saved);
    // What the window reads of a call to derive a status and find its owner
    expect(back.history[1].toolCallStates?.[0]).toMatchObject({
      toolCallId: "call_1",
      status: "done",
      toolCall: { id: "call_1", function: { name: "read_file" } },
      tool: { displayTitle: "Read", function: { name: "read_file" } },
    });
    expect(runOf(back)).toEqual({ status: "done", statusAt: 2 });
  });

  it("does not bring back a session that is not listed: never saved, or in the trash", async () => {
    const m = manager();
    const never = session([user("q")]);
    expect(m.setLiveStatus(never.sessionId, { status: "working" })).toBe(
      undefined,
    );
    expect(listIds()).not.toContain(never.sessionId);
    expect(fs.existsSync(getSessionFilePath(never.sessionId))).toBe(false);
    expect(fs.existsSync(getSessionLogFilePath(never.sessionId))).toBe(false);

    const trashed = session([user("q"), assistant("a")]);
    m.save(trashed);
    await m.flush();
    expect((await m.trash(trashed.sessionId)).status).toBe("trashed");
    expect(
      m.setLiveStatus(trashed.sessionId, { status: "stopped", statusAt: 1 }),
    ).toBe(undefined);
    await m.flush();
    expect(listIds()).not.toContain(trashed.sessionId);
    expect(fs.existsSync(getSessionFilePath(trashed.sessionId))).toBe(false);
    expect(fs.existsSync(getSessionLogFilePath(trashed.sessionId))).toBe(false);
    expect(m.listTrash().map((t) => t.sessionId)).toContain(trashed.sessionId);
  });

  it("corrects a status left behind by a window that is gone, and not one of a window that has the session open", async () => {
    const m = manager();
    const s = session([user("q"), assistant("a")]);
    m.save(s);
    m.setLiveStatus(s.sessionId, { status: "working", statusAt: 1 });
    await m.flush();

    // Another live process on this machine has it open
    const dir = leaseDir();
    const other = path.join(dir, "other.json");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      other,
      JSON.stringify({
        pid: process.ppid,
        host: os.hostname(),
        sessions: { [s.sessionId]: Date.now() },
        open: [s.sessionId],
      }),
    );
    const stopped = { status: "stopped", statusAt: 2 };
    m.correctLeftOverStatus(s.sessionId, stopped);
    await m.flush();
    expect(runOf(listed(s.sessionId))).toEqual({
      status: "working",
      statusAt: 1,
    });

    fs.rmSync(other);
    m.correctLeftOverStatus(s.sessionId, stopped);
    await m.flush();
    expect(runOf(listed(s.sessionId))).toEqual(stopped);
    expect(runOf(new HistoryManager().load(s.sessionId))).toEqual(stopped);

    // One that already says how the session ended is left alone
    m.correctLeftOverStatus(s.sessionId, { status: "done", statusAt: 3 });
    await m.flush();
    expect(runOf(listed(s.sessionId))).toEqual(stopped);
    expect(m.correctLeftOverStatus("not-listed", stopped)).toBe(undefined);
  });

  it("looks sessions up by id, and says which another window has open", async () => {
    const m = manager();
    const here = session([user("q"), assistant("a")]);
    const there = session([user("q"), assistant("a")]);
    m.save(here);
    m.save(there);
    m.setLiveStatus(here.sessionId, { status: "working", statusAt: 1 });
    m.openSession(here.sessionId);
    await m.flush();
    const other = path.join(leaseDir(), "other.json");
    fs.mkdirSync(leaseDir(), { recursive: true });
    fs.writeFileSync(
      other,
      JSON.stringify({
        pid: process.ppid,
        host: os.hostname(),
        sessions: { [there.sessionId]: Date.now() },
        open: [there.sessionId],
      }),
    );
    const found = m.lookup({
      ids: [here.sessionId, there.sessionId, "gone", "../x"],
    });
    fs.rmSync(other);
    await m.closeSession(here.sessionId);
    expect(
      Object.fromEntries(
        found.map((f) => [f.entry.sessionId, f.openElsewhere]),
      ),
    ).toEqual({ [here.sessionId]: false, [there.sessionId]: true });
    expect(
      found.find((f) => f.entry.sessionId === here.sessionId)?.entry.status,
    ).toBe("working");
    expect(m.lookup({ ids: [] })).toEqual([]);
  });

  it("a session another window only read is not open there, once that window holds one of its own", async () => {
    const m = manager();
    const s = session([user("q"), assistant("a")]);
    m.save(s);
    m.setLiveStatus(s.sessionId, { status: "working", statusAt: 1 });
    await m.flush();
    const other = path.join(leaseDir(), "other.json");
    fs.mkdirSync(leaseDir(), { recursive: true });
    const lease = (open: string[] | undefined) =>
      fs.writeFileSync(
        other,
        JSON.stringify({
          pid: process.ppid,
          host: os.hostname(),
          sessions: { [s.sessionId]: Date.now() },
          open,
        }),
      );
    const openElsewhere = () =>
      m.lookup({ ids: [s.sessionId] })[0].openElsewhere;
    // The terminal agent and older builds hold nothing: a recent use counts
    lease(undefined);
    expect(openElsewhere()).toBe(true);
    lease([]);
    expect(openElsewhere()).toBe(true);
    lease(["another"]);
    expect(openElsewhere()).toBe(false);
    // Nor does it keep the status of a turn that is gone
    const stopped = { status: "stopped", statusAt: 2 } as const;
    m.correctLeftOverStatus(s.sessionId, stopped);
    await m.flush();
    fs.rmSync(other);
    expect(runOf(listed(s.sessionId))).toEqual(stopped);
  });

  it("takes only the status and its time, and refuses a status core does not know, naming the ones it does", async () => {
    const m = manager();
    const s = session([user("q"), assistant("a")]);
    m.save(s);
    await m.flush();
    m.setLiveStatus(s.sessionId, {
      status: "working",
      statusAt: 5,
      parent: { sessionId: "x" },
      agent: "explore",
    } as never);
    await m.flush();
    expect(runOf(new HistoryManager().load(s.sessionId))).toEqual({
      status: "working",
      statusAt: 5,
    });
    expect(() => m.setLiveStatus(s.sessionId, { status: "new" })).toThrow(
      /not a session status\. Use one of: working, needs-you, queued/,
    );
  });
});

const MARK: SessionBackground = {
  workspace: "/ws",
  title: "Fix login",
  doing: "working",
  since: 100,
};

describe.each([
  ["json", false],
  ["log", true],
] as const)(
  "the mark of a chat off screen, with %s storage",
  (_name, useLog) => {
    function manager(): HistoryManager {
      const m = new HistoryManager();
      m.setSessionLog(useLog);
      return m;
    }
    const saved = async () => {
      const m = manager();
      const s = session([user("q"), assistant("a")]);
      m.save(s);
      await m.flush();
      return { m, s, id: s.sessionId };
    };

    it("is in the list as soon as it is set, survives saves, and is found by its workspace", async () => {
      const { m, s, id } = await saved();
      m.setLiveStatus(id, { status: "working", statusAt: 90 });
      m.setLiveStatus(id, { background: { ...MARK, more: "dropped" } });
      expect(listed(id).background).toEqual(MARK);
      m.save({ ...s, title: "Renamed", history: [...s.history, user("more")] });
      m.setLiveStatus(id, { status: "needs-you", statusAt: 110 });
      await m.flush();
      expect(listed(id)).toMatchObject({
        title: "Renamed",
        status: "needs-you",
        background: MARK,
      });
      const other = new HistoryManager();
      expect(
        other.lookup({ background: "/ws" }).map((f) => f.entry.sessionId),
      ).toContain(id);
      expect(other.lookup({ background: "/elsewhere" })).toEqual([]);
      // It is not part of the conversation
      expect(other.load(id)).not.toHaveProperty("background");
      m.setLiveStatus(id, { background: null });
      expect(listed(id)).not.toHaveProperty("background");
    });

    it("is not written again when nothing in it changed, and a damaged one is not taken", async () => {
      const { m, id } = await saved();
      m.setLiveStatus(id, { background: MARK });
      const before = fs.statSync(getSessionsListPath()).ino;
      m.setLiveStatus(id, { background: { ...MARK } });
      m.setLiveStatus(id, { background: { doing: "working" } });
      m.setLiveStatus(id, { background: "x" });
      expect(fs.statSync(getSessionsListPath()).ino).toBe(before);
      expect(listed(id).background).toEqual(MARK);
    });

    it("is not removed by who only knows of earlier work", async () => {
      const { m, id } = await saved();
      m.setLiveStatus(id, { background: MARK });
      m.setLiveStatus(id, { background: null }, MARK.since - 1);
      expect(listed(id).background).toEqual(MARK);
      m.setLiveStatus(id, { background: null }, MARK.since);
      expect(listed(id)).not.toHaveProperty("background");
    });

    it("goes with an archive, and with the trash", async () => {
      const { m, id } = await saved();
      m.setLiveStatus(id, { background: MARK });
      m.setArchived(id, true);
      expect(listed(id)).not.toHaveProperty("background");
      m.setArchived(id, false);
      m.setLiveStatus(id, { background: MARK });
      await m.trash(id);
      m.restore(id);
      expect(listed(id)).not.toHaveProperty("background");
    });

    it("said before the first save, with a status, is on disk with that save", async () => {
      const m = manager();
      const s = session([user("q")]);
      const id = s.sessionId;
      m.setLiveStatus(id, { status: "queued", statusAt: 80 });
      m.setLiveStatus(id, { background: MARK });
      expect(
        m.setLiveStatus(id, { status: "working", statusAt: 90 }),
      ).toBeUndefined();
      m.save(s);
      // Before any other message, and before the log's queue is written
      expect(listed(id)).toMatchObject({
        status: "working",
        statusAt: 90,
        background: MARK,
      });
      await m.flush();
      expect(runOf(new HistoryManager().load(id))).toEqual({
        status: "working",
        statusAt: 90,
      });
      // Said once: a later save does not bring it back
      m.setLiveStatus(id, { status: "done", statusAt: 95, background: null });
      m.save({ ...s, history: [...s.history, assistant("a")] });
      await m.flush();
      expect(runOf(listed(id))).toEqual({ status: "done", statusAt: 95 });
      expect(listed(id)).not.toHaveProperty("background");
    });

    it("removed before the first save leaves nothing", async () => {
      const m = manager();
      const s = session([user("q")]);
      m.setLiveStatus(s.sessionId, { background: MARK });
      m.setLiveStatus(s.sessionId, { background: null }, MARK.since);
      m.save(s);
      await m.flush();
      expect(listed(s.sessionId)).not.toHaveProperty("background");
    });
  },
);

describe("a live status with json storage does not cost a rewrite of the session", () => {
  it("goes to the list only, and into the file with the next save", async () => {
    const m = new HistoryManager();
    m.setSessionLog(false);
    const s = session([user("q"), assistant("a")], {
      parent: RUN.parent,
      status: "done",
      statusAt: 1,
    });
    m.save(s);
    const file = getSessionFilePath(s.sessionId);
    const before = fs.readFileSync(file, "utf8");
    const load = vi.spyOn(m, "loadWithStatus");
    const save = vi.spyOn(m, "save");

    m.setLiveStatus(s.sessionId, { status: "working", statusAt: 2 });
    m.setLiveStatus(s.sessionId, { status: "needs-you", statusAt: 3 });
    expect(load).not.toHaveBeenCalled();
    expect(save).not.toHaveBeenCalled();
    expect(fs.readFileSync(file, "utf8")).toBe(before);
    const expected = { parent: RUN.parent, status: "needs-you", statusAt: 3 };
    expect(runOf(listed(s.sessionId))).toEqual(expected);
    // A window that opens it now reads the newer status
    expect(runOf(new HistoryManager().load(s.sessionId))).toEqual(expected);

    const { parent, status, statusAt, ...clientView } = s;
    m.save({ ...clientView, history: [...s.history, user("more")] });
    expect(runOf(JSON.parse(fs.readFileSync(file, "utf8")))).toEqual(expected);
    expect(runOf(listed(s.sessionId))).toEqual(expected);
  });
});

describe("a live status in the session log, with another window", () => {
  it("another window's status does not turn this window's next delta into a copy", async () => {
    const mine = new HistoryManager();
    mine.setSessionLog(true);
    const diverged: string[] = [];
    mine.onSessionDiverged((e) => diverged.push(e.copyId));
    const s = session([user("q")]);
    const { rev } = mine.save(s);
    await mine.flush(s.sessionId);

    // The window that runs the session writes its status
    const other = new HistoryManager();
    other.setSessionLog(true);
    other.setLiveStatus(s.sessionId, { status: "working", statusAt: 7 });
    await other.flush(s.sessionId);

    mine.saveDelta({
      sessionId: s.sessionId,
      baseRev: rev!,
      length: 2,
      items: [{ index: 1, item: assistant("a") }],
      meta: { title: s.title, workspaceDirectory: s.workspaceDirectory },
    });
    await mine.flush(s.sessionId);
    expect(diverged).toEqual([]);
    const back = new HistoryManager().load(s.sessionId);
    expect(back.history).toHaveLength(2);
    expect(runOf(back)).toEqual({ status: "working", statusAt: 7 });
  });
});

describe("forkSession and the run fields", () => {
  it("keeps the agent, and not the parent, status or workspace", () => {
    const parent = session([user("q"), assistant("a")], RUN);
    const fork = forkSession(parent, { sessionId: "fork-1" });
    expect(runOf(fork)).toEqual({ agent: RUN.agent });
  });
});
