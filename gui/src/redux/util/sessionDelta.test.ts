import type { ChatHistoryItem, Session } from "core";
import { beforeEach, describe, expect, it } from "vitest";
import type { IIdeMessenger } from "../../context/IdeMessenger";
import {
  forgetSessionDelta,
  MAX_SAVED_BASES,
  resetSessionDeltaState,
  saveSessionToCore,
  sessionsWithDeltaBase,
} from "./sessionDelta";

function item(role: "user" | "assistant", content: string): ChatHistoryItem {
  return { message: { role, content }, contextItems: [] };
}

/**
 * Records what was posted; answers like a core with the session log on,
 * which keeps a revision per session.
 */
function fakeCore(opts: { log?: boolean; refuseDeltas?: boolean } = {}) {
  const posted: { type: string; data: any }[] = [];
  const revs = new Map<string, number>();
  const next = (sessionId: string) => {
    const rev = (revs.get(sessionId) ?? 0) + 1;
    revs.set(sessionId, rev);
    return `${sessionId}:r${rev}`;
  };
  const messenger = {
    request: async (type: string, data: any) => {
      posted.push({ type, data });
      if (type === "history/save") {
        return {
          status: "success",
          content:
            opts.log === false ? undefined : { rev: next(data.sessionId) },
        };
      }
      if (type === "history/saveDelta") {
        const current = `${data.sessionId}:r${revs.get(data.sessionId) ?? 0}`;
        if (opts.refuseDeltas || data.baseRev !== current) {
          return { status: "success", content: { rev: null, needFull: true } };
        }
        return { status: "success", content: { rev: next(data.sessionId) } };
      }
      throw new Error(type);
    },
  } as unknown as IIdeMessenger;
  return { messenger, posted };
}

function session(history: ChatHistoryItem[], extra: Partial<Session> = {}) {
  return {
    sessionId: "s1",
    title: "T",
    workspaceDirectory: "/ws",
    history,
    ...extra,
  } as Session;
}

beforeEach(() => resetSessionDeltaState());

describe("saveSessionToCore", () => {
  it("sends the whole session first, then only changed items", async () => {
    const { messenger, posted } = fakeCore();
    const a = item("user", "q");
    const b = item("assistant", "a");
    await saveSessionToCore(messenger, session([a, b]));
    const c = item("user", "next");
    const b2 = { ...b, message: { ...b.message, content: "a, edited" } };
    const report = await saveSessionToCore(
      messenger,
      session([a, b2, c], { mode: "agent" }),
    );
    expect(report.kind).toBe("delta");
    expect(posted.map((p) => p.type)).toEqual([
      "history/save",
      "history/saveDelta",
    ]);
    const delta = posted[1].data;
    expect(delta.items.map((i: any) => i.index)).toEqual([1, 2]);
    expect(delta.length).toBe(3);
    expect(delta.meta).toEqual({
      title: "T",
      workspaceDirectory: "/ws",
      mode: "agent",
    });
  });

  it("an unchanged session sends no items", async () => {
    const { messenger, posted } = fakeCore();
    const s = session([item("user", "q")]);
    await saveSessionToCore(messenger, s);
    await saveSessionToCore(messenger, { ...s });
    expect(posted[1].data.items).toEqual([]);
  });

  it("records removed fields and a shorter history", async () => {
    const { messenger, posted } = fakeCore();
    const h = [item("user", "q"), item("assistant", "a")];
    await saveSessionToCore(messenger, session(h, { planFile: "p.md" }));
    await saveSessionToCore(messenger, session(h.slice(0, 1)));
    expect(posted[1].data).toMatchObject({
      length: 1,
      items: [],
      unset: ["planFile"],
    });
  });

  it("sends the whole session when the core asks for it", async () => {
    const { messenger, posted } = fakeCore({ refuseDeltas: true });
    const s = session([item("user", "q")]);
    await saveSessionToCore(messenger, s);
    const report = await saveSessionToCore(messenger, {
      ...s,
      history: [...s.history, item("assistant", "a")],
    });
    expect(report.kind).toBe("full");
    expect(posted.map((p) => p.type)).toEqual([
      "history/save",
      "history/saveDelta",
      "history/save",
    ]);
  });

  it("drops prompts from what it sends", async () => {
    const { messenger, posted } = fakeCore();
    const withPrompt: ChatHistoryItem = {
      ...item("assistant", "a"),
      promptLogs: [
        {
          modelTitle: "m",
          modelProvider: "p",
          prompt: "the whole conversation",
          completion: "a",
        },
      ],
    };
    await saveSessionToCore(messenger, session([withPrompt]));
    expect(JSON.stringify(posted[0].data)).not.toContain(
      "the whole conversation",
    );
  });

  describe("several sessions", () => {
    it("saving A, then B, then A sends A a delta against its own base", async () => {
      const { messenger, posted } = fakeCore();
      const qa = item("user", "qa");
      const qb = item("user", "qb");
      await saveSessionToCore(messenger, session([qa], { sessionId: "A" }));
      await saveSessionToCore(messenger, session([qb], { sessionId: "B" }));
      const ra = item("assistant", "ra");
      const report = await saveSessionToCore(
        messenger,
        session([qa, ra], { sessionId: "A" }),
      );
      expect(report.kind).toBe("delta");
      expect(posted.map((p) => [p.type, p.data.sessionId])).toEqual([
        ["history/save", "A"],
        ["history/save", "B"],
        ["history/saveDelta", "A"],
      ]);
      expect(posted[2].data.baseRev).toBe("A:r1");
      expect(posted[2].data.items).toEqual([{ index: 1, item: ra }]);
      // And B still has its own base
      const rb = item("assistant", "rb");
      const reportB = await saveSessionToCore(
        messenger,
        session([qb, rb], { sessionId: "B" }),
      );
      expect(reportB.kind).toBe("delta");
      expect(posted[3].data).toMatchObject({ sessionId: "B", baseRev: "B:r1" });
    });

    it("keeps at most MAX_SAVED_BASES bases, dropping the least recently saved", async () => {
      const { messenger } = fakeCore();
      const ids = Array.from(
        { length: MAX_SAVED_BASES + 1 },
        (_, i) => `s${i}`,
      );
      for (const id of ids) {
        await saveSessionToCore(
          messenger,
          session([item("user", id)], { sessionId: id }),
        );
      }
      expect(sessionsWithDeltaBase()).toEqual(ids.slice(1));
      // The dropped one is sent whole, as on its first save
      const report = await saveSessionToCore(
        messenger,
        session([item("user", ids[0])], { sessionId: ids[0] }),
      );
      expect(report.kind).toBe("full");
    });

    it("a forgotten session is sent whole at its next save", async () => {
      const { messenger } = fakeCore();
      const s = session([item("user", "q")], { sessionId: "A" });
      await saveSessionToCore(messenger, s);
      forgetSessionDelta("A");
      expect(sessionsWithDeltaBase()).toEqual([]);
      expect((await saveSessionToCore(messenger, s)).kind).toBe("full");
    });
  });

  describe("checkpoints during a turn", () => {
    it("marks the newest item as cut off, and sends it again unmarked after", async () => {
      const { messenger, posted } = fakeCore();
      const q = item("user", "q");
      await saveSessionToCore(messenger, session([q]));
      const partial = item("assistant", "half");
      await saveSessionToCore(messenger, session([q, partial]), {
        checkpoint: "reloaded",
      });
      expect(posted[1].data.items).toEqual([
        { index: 1, item: { ...partial, interrupted: "reloaded" } },
      ]);
      // The turn ends with the same object in the store: still sent, unmarked
      await saveSessionToCore(messenger, session([q, partial]));
      expect(posted[2].data.items).toEqual([{ index: 1, item: partial }]);
    });

    it("are skipped when the core keeps sessions as one JSON file", async () => {
      const { messenger, posted } = fakeCore({ log: false });
      const s = session([item("user", "q")]);
      await saveSessionToCore(messenger, s);
      const report = await saveSessionToCore(messenger, s, {
        checkpoint: "reloaded",
      });
      expect(report.kind).toBe("skipped");
      expect(posted).toHaveLength(1);
    });

    it("throws when core refuses the save", async () => {
      const messenger = {
        request: async () => ({
          status: "success",
          content: { rev: null, refused: true },
        }),
      } as unknown as IIdeMessenger;
      await expect(
        saveSessionToCore(messenger, session([item("user", "q")])),
      ).rejects.toThrow("could not be saved");
    });

    it("run one at a time, in order", async () => {
      const { messenger, posted } = fakeCore();
      const q = item("user", "q");
      const runs = [
        saveSessionToCore(messenger, session([q])),
        saveSessionToCore(messenger, session([q, item("assistant", "1")]), {
          checkpoint: "reloaded",
        }),
        saveSessionToCore(messenger, session([q, item("assistant", "12")])),
      ];
      const reports = await Promise.all(runs);
      expect(reports.map((r) => r.kind)).toEqual(["full", "delta", "delta"]);
      expect(posted.map((p) => p.type)).toEqual([
        "history/save",
        "history/saveDelta",
        "history/saveDelta",
      ]);
    });
  });
});
