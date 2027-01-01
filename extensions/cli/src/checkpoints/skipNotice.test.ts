import { describe, expect, it } from "vitest";

import { DEFAULT_CHECKPOINT_CAPS, type FileSnapshot } from "./model.js";
import {
  checkpointFailedNotice,
  checkpointSkipNotice,
  checkpointWriteNotRecordedNotice,
} from "./skipNotice.js";

const caps = DEFAULT_CHECKPOINT_CAPS;
const notice = (snapshot: FileSnapshot) => checkpointSkipNotice(snapshot, caps);

describe("the line for a file that got no checkpoint", () => {
  it("says nothing for a file that was copied or did not exist yet", () => {
    expect(checkpointSkipNotice(undefined, caps)).toBeUndefined();
    expect(notice({ uri: "/w/a.ts", existed: false })).toBeUndefined();
    expect(
      notice({ uri: "/w/a.ts", existed: true, blob: "ab", bytes: 2 }),
    ).toBeUndefined();
  });

  it.each([
    ["secret", "/w/.env", "can hold credentials", "copy it aside"],
    ["too_large", "/w/big.bin", "only files under 2097152 bytes", "commit it"],
    ["session_cap", "/w/a.ts", "limit of 67108864 bytes", "commit it"],
    ["not_a_file", "/w/dir", "not a regular file", "keep your own copy"],
    ["unreadable", "/w/a.ts", "could not be read", "fix the permission"],
  ] as const)(
    "%s: names the file, the reason and what to do",
    (skipped, uri, reason, action) => {
      const text = notice({ uri, existed: true, skipped, bytes: 3000000 })!;
      expect(text).toContain(`No checkpoint was kept for ${uri}`);
      expect(text).toContain(reason);
      expect(text).toContain(action);
      expect(text).toContain("/rewind cannot put this file back");
      expect(text).not.toMatch(/try again|retry/i);
    },
  );

  it("a short name that matches no file says so, and how to avoid it", () => {
    // Does not exist on any machine, so the short name cannot be expanded
    const uri = "C:\\Users\\nobody-here\\NOSUCH~1\\a.txt";
    const text = notice({ uri, existed: true, skipped: "secret" })!;
    expect(text).toContain("8.3 short name");
    expect(text).toContain("has a longer name");
    expect(text).not.toContain("matches no existing file");
    expect(text).not.toContain("its name or folder marks it");
  });

  it("a store that cannot be written names the folder to check", () => {
    const failed = checkpointFailedNotice(
      "/w/a.ts",
      "/home/u/.continuous/checkpoints",
      new Error("ENOSPC: no space left"),
    );
    expect(failed).toContain("No checkpoint was kept for /w/a.ts");
    expect(failed).toContain("ENOSPC: no space left");
    expect(failed).toContain("/home/u/.continuous/checkpoints");
    const unrecorded = checkpointWriteNotRecordedNotice(
      "/w/a.ts",
      "/home/u/.continuous/checkpoints",
      "EACCES",
    );
    expect(unrecorded).toContain("/w/a.ts");
    expect(unrecorded).toContain("changed outside the agent");
    expect(unrecorded).toContain("/home/u/.continuous/checkpoints");
  });
});
