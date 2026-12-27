import { afterEach, describe, expect, it, vi } from "vitest";

import { safeStderr } from "../init.js";

import { resetUserNotices, userNotice } from "./userNotice.js";

vi.mock("../init.js", () => ({ safeStderr: vi.fn() }));

describe("userNotice without the terminal UI", () => {
  afterEach(() => resetUserNotices());

  // In `-p` runs init.ts replaces process.stderr.write with a no-op, so a
  // notice written that way never reaches anyone.
  it("writes through safeStderr", () => {
    userNotice("something to see");
    expect(safeStderr).toHaveBeenCalledWith("something to see\n");
  });
});
