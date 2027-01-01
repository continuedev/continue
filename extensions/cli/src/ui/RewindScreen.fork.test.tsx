import fs from "fs";
import os from "os";
import path from "path";

import type { ChatHistoryItem } from "core/index.js";
import { render } from "ink-testing-library";
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { promptHash } from "../checkpoints/model.js";
import { CheckpointStore } from "../checkpoints/store.js";
import { services } from "../services/index.js";
import {
  createSession,
  getCurrentSession,
  loadSessionById,
  saveSession,
  updateSessionHistory,
} from "../session.js";

import { RewindScreen } from "./RewindScreen.js";

const tick = () => new Promise((r) => setTimeout(r, 30));

const item = (
  role: "user" | "assistant",
  content: string,
): ChatHistoryItem => ({
  message: { role, content },
  contextItems: [],
});

// "Fork from before this prompt" in the /rewind picker (C100), on a real checkpoint store in
// a temp folder and real session files in the worker's own global folder.
describe("RewindScreen: Fork from before this prompt", () => {
  let tmp: string;
  let file: string;
  let store: CheckpointStore;
  let parentId: string;
  let adopt: ReturnType<typeof vi.spyOn>;
  const history: ChatHistoryItem[] = [
    item("user", "first prompt"),
    item("assistant", "one"),
    item("user", "second prompt"),
    item("assistant", "two"),
  ];

  /** What TUIChat does with a new history: it is saved to the current session. */
  const onHistory = vi.fn((next: ChatHistoryItem[]) => {
    updateSessionHistory(next);
    saveSession();
  });
  const onDone = vi.fn();

  const open = (chatHistory = history) =>
    render(
      <RewindScreen
        chatHistory={chatHistory}
        store={store}
        onHistory={onHistory}
        onDone={onDone}
        onExit={vi.fn()}
      />,
    );

  /** The agent wrote a.txt in the turn of `prompt`. */
  const checkpoint = (prompt: string, userIndex: number) => {
    store.snapshotBefore(file, {
      label: prompt,
      promptHash: promptHash(prompt),
      userIndex,
    });
    fs.writeFileSync(file, "after\n");
    store.recordWrite(file, "after\n");
  };

  beforeEach(() => {
    onHistory.mockClear();
    onDone.mockClear();
    tmp = fs.realpathSync.native(
      fs.mkdtempSync(path.join(os.tmpdir(), "cn-rewind-fork-")),
    );
    file = path.join(tmp, "a.txt");
    fs.writeFileSync(file, "before\n");
    store = new CheckpointStore(path.join(tmp, "checkpoints"), "s1");
    parentId = createSession(structuredClone(history)).sessionId;
    saveSession();
    adopt = vi.spyOn(services.chatHistory, "adoptSession");
  });

  afterEach(() => {
    adopt.mockRestore();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it("key 4 forks from before the prompt: new current session, original and files untouched", async () => {
    checkpoint("second prompt", 1);
    const ui = open();
    ui.stdin.write("\r");
    await tick();
    const frame = ui.lastFrame()!;
    expect(frame).toContain("3. Restore files and rewind the conversation");
    expect(frame).toContain("4. Fork from before this prompt");
    // Not the editor's name: its "Fork from here" keeps the turn, this cuts it
    expect(frame).not.toContain("Fork from here");
    expect(frame).toContain("1-4 to choose");

    ui.stdin.write("4");
    await tick();

    const kept = history.slice(0, 2);
    expect(onHistory).toHaveBeenCalledTimes(1);
    expect(onHistory).toHaveBeenCalledWith(kept);
    const forkId = getCurrentSession().sessionId;
    expect(forkId).not.toBe(parentId);
    expect(adopt).toHaveBeenCalledWith(forkId);
    // The fork was adopted before the shorter history was handed over
    expect(adopt.mock.invocationCallOrder[0]).toBeLessThan(
      onHistory.mock.invocationCallOrder[0],
    );

    // The original on disk has every message; the fork has the cut
    expect(loadSessionById(parentId)!.history.map((h) => h.message)).toEqual(
      history.map((h) => h.message),
    );
    const fork = loadSessionById(forkId)!;
    expect(fork.history.map((h) => h.message)).toEqual(
      kept.map((h) => h.message),
    );
    expect(fork.forkedFrom).toEqual({ sessionId: parentId, index: 1 });

    // No file restore ran, and there is no rewind to redo
    expect(fs.readFileSync(file, "utf-8")).toBe("after\n");
    expect(store.redoRecord()).toBeFalsy();

    const said = onDone.mock.calls[0][0] as string;
    expect(said).toContain('Forked from before "second prompt"');
    expect(said).toContain(forkId);
    expect(said).toContain(parentId);
    expect(said).toContain("/resume");
  });

  it("without file changes it is the second choice, reached with the arrow and Enter", async () => {
    const ui = open();
    ui.stdin.write("\r");
    await tick();
    const frame = ui.lastFrame()!;
    expect(frame).toContain("1. Rewind the conversation");
    expect(frame).toContain("2. Fork from before this prompt");
    expect(frame).toContain("1-2 to choose");
    // 3 and 4 name nothing here
    ui.stdin.write("4");
    await tick();
    expect(onDone).not.toHaveBeenCalled();

    ui.stdin.write("j");
    await tick();
    ui.stdin.write("\r");
    await tick();
    expect(onHistory).toHaveBeenCalledWith(history.slice(0, 2));
    expect(getCurrentSession().sessionId).not.toBe(parentId);
  });

  it("is not offered for the first prompt: there is nothing before it to fork", async () => {
    const ui = open();
    ui.stdin.write("k");
    await tick();
    ui.stdin.write("\r");
    await tick();
    const frame = ui.lastFrame()!;
    expect(frame).toContain("Rewind to before: first prompt");
    expect(frame).toContain("1. Rewind the conversation");
    expect(frame).not.toContain("Fork from");
    ui.stdin.write("2");
    await tick();
    expect(onDone).not.toHaveBeenCalled();
    expect(getCurrentSession().sessionId).toBe(parentId);
  });

  it("is not offered for a prompt that is no longer in the conversation", async () => {
    checkpoint("a prompt compacted away", 0);
    const ui = open();
    // The orphan entry comes after the prompts of the conversation
    ui.stdin.write("\r");
    await tick();
    const frame = ui.lastFrame()!;
    expect(frame).toContain("Rewind to before: a prompt compacted away");
    expect(frame).toContain("1. Restore files");
    expect(frame).not.toContain("Fork from");
    expect(frame).toContain("or 1 to choose");
  });

  it("a failure after the session changed says where the person is and what to do", async () => {
    adopt.mockImplementation(() => {
      throw new Error("no service");
    });
    const ui = open();
    ui.stdin.write("\r");
    await tick();
    ui.stdin.write("2");
    await tick();
    const said = onDone.mock.calls[0][0] as string;
    expect(said).toContain("Fork failed part-way: no service.");
    expect(said).toContain(getCurrentSession().sessionId);
    expect(said).toContain(parentId);
    expect(said).toContain("/resume");
    expect(onHistory).not.toHaveBeenCalled();
    expect(loadSessionById(parentId)!.history).toHaveLength(4);
  });
});
