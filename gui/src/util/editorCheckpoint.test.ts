import { beforeEach, describe, expect, it, vi } from "vitest";
import { MockIdeMessenger } from "../context/MockIdeMessenger";
import {
  announceEvictedCheckpoints,
  forgetCheckpointNotices,
  MAX_ANNOUNCED,
  snapshotForEditor,
} from "./editorCheckpoint";

/**
 * The chat webview has no file system. The protected-path judgement for a
 * checkpoint comes from core (`checkpoints/judgeFile`), and a file that gets no
 * checkpoint is said once, with the reason, as a toast the editor shows.
 */

const SHORT = "file:///C:/Users/me/MYLONG~1/a.ts";

function setup(files: Record<string, string>) {
  const messenger = new MockIdeMessenger();
  messenger.responseHandlers.fileExists = async ({ filepath }) =>
    filepath in files;
  messenger.responseHandlers.readFile = async ({ filepath }) => files[filepath];
  messenger.responseHandlers.getFileStats = async ({ files: us }) =>
    Object.fromEntries(
      us.map((u) => [u, { size: files[u]?.length ?? 0, lastModified: 0 }]),
    );
  const post = vi.spyOn(messenger, "post");
  return { messenger, post };
}

beforeEach(() => forgetCheckpointNotices());

describe("snapshotForEditor", () => {
  it("keeps the file core says is not secret, even if the page alone would refuse it", async () => {
    const { messenger, post } = setup({ [SHORT]: "const a = 1;" });
    const asked: string[] = [];
    messenger.responseHandlers["checkpoints/judgeFile"] = async ({ uri }) => {
      asked.push(uri);
      return { secret: false };
    };
    expect(await snapshotForEditor(messenger, SHORT, "chat-1")).toEqual({
      uri: SHORT,
      existed: true,
      content: "const a = 1;",
    });
    expect(asked).toEqual([SHORT]);
    expect(post).not.toHaveBeenCalled();
  });

  it("says once which file got no checkpoint, why, and what to do", async () => {
    const uri = "file:///w/.env";
    const { messenger, post } = setup({ [uri]: "TOKEN=1" });
    messenger.responseHandlers["checkpoints/judgeFile"] = async () => ({
      secret: true,
    });
    for (let i = 0; i < 3; i++) {
      expect((await snapshotForEditor(messenger, uri, "chat-1")).skipped).toBe(
        "secret",
      );
    }
    expect(post).toHaveBeenCalledTimes(1);
    const [type, [level, text]] = post.mock.calls[0] as any;
    expect(type).toBe("showToast");
    expect(level).toBe("warning");
    expect(text).toContain(uri);
    expect(text).toContain("credentials");
    expect(text).toContain("copy it aside");
    expect(text.toLowerCase()).not.toContain("try again");
  });

  it("says it again in another chat, and keeps only so many", async () => {
    const uri = "file:///w/.env";
    const { messenger, post } = setup({ [uri]: "TOKEN=1" });
    messenger.responseHandlers["checkpoints/judgeFile"] = async () => ({
      secret: true,
    });
    await snapshotForEditor(messenger, uri, "chat-1");
    await snapshotForEditor(messenger, uri, "chat-2");
    await snapshotForEditor(messenger, uri, "chat-2");
    expect(post).toHaveBeenCalledTimes(2);

    // The oldest notice gives way to the newest ones
    for (let i = 0; i < MAX_ANNOUNCED; i++) {
      await snapshotForEditor(messenger, uri, `later-${i}`);
    }
    post.mockClear();
    await snapshotForEditor(messenger, uri, "chat-1");
    expect(post).toHaveBeenCalledTimes(1);
  });

  it("explains a short name that matches no file", async () => {
    const { messenger, post } = setup({ [SHORT]: "x" });
    messenger.responseHandlers["checkpoints/judgeFile"] = async () => ({
      secret: true,
      shortName: true,
    });
    await snapshotForEditor(messenger, SHORT, "chat-1");
    expect((post.mock.calls[0] as any)[1][1]).toContain("8.3 short name");
  });

  it("says it for a file that is too large", async () => {
    const uri = "file:///w/big.ts";
    const { messenger, post } = setup({ [uri]: "x".repeat(200_000) });
    messenger.responseHandlers["checkpoints/judgeFile"] = async () => ({
      secret: false,
    });
    expect((await snapshotForEditor(messenger, uri, "chat-1")).skipped).toBe(
      "too_large",
    );
    expect((post.mock.calls[0] as any)[1][1]).toContain("bytes");
  });

  it("says nothing for a file that does not exist yet", async () => {
    const { messenger, post } = setup({});
    messenger.responseHandlers["checkpoints/judgeFile"] = async () => ({
      secret: false,
    });
    expect(
      await snapshotForEditor(messenger, "file:///w/new.ts", "chat-1"),
    ).toEqual({
      uri: "file:///w/new.ts",
      existed: false,
    });
    expect(post).not.toHaveBeenCalled();
  });

  it("judges on the page, conservatively, when core cannot be asked", async () => {
    const uri = "file:///C:/Users/me/NOSUCH~1/a.ts";
    const { messenger, post } = setup({ [uri]: "x" });
    messenger.responseHandlers["checkpoints/judgeFile"] = async () => {
      throw new Error("core is not there");
    };
    expect((await snapshotForEditor(messenger, uri, "chat-1")).skipped).toBe(
      "secret",
    );
    expect((post.mock.calls[0] as any)[1][1]).toContain("8.3 short name");
  });
});

describe("announceEvictedCheckpoints", () => {
  it("says once for each file whose copy was dropped for room", () => {
    const post = vi.fn();
    const turns = [
      {
        turnId: "t1",
        createdAt: 0,
        files: [
          { uri: "file:///w/a.ts", existed: true, skipped: "evicted" as const },
          { uri: "file:///w/b.ts", existed: true, content: "b" },
        ],
      },
    ];
    announceEvictedCheckpoints(turns, post, "chat-1");
    announceEvictedCheckpoints(turns, post, "chat-1");
    expect(post).toHaveBeenCalledTimes(1);
    expect(post.mock.calls[0][0]).toContain("file:///w/a.ts");
  });
});
