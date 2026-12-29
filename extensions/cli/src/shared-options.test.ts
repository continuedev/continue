// File name: shared-options.test.ts
// © 2026 Schwarzemona All rights reserved.
import { Command } from "commander";
import { describe, expect, it } from "vitest";

import { addCommonOptions, mergeParentOptions } from "./shared-options.js";

function parseOptions(args: string[]): Record<string, unknown> {
  const command = new Command("chat");
  addCommonOptions(command);
  command.exitOverride();
  command.parse(args, { from: "user" });
  return command.opts();
}

describe("--no-auto-compact option", () => {
  it("should keep auto compaction enabled by default", () => {
    expect(parseOptions([]).autoCompact).toBe(true);
  });

  it("should disable auto compaction when the flag is passed", () => {
    expect(parseOptions(["--no-auto-compact"]).autoCompact).toBe(false);
  });

  it("should inherit the flag from the parent command into subcommands", () => {
    const parent = new Command("cn");
    addCommonOptions(parent);
    parent.exitOverride();
    parent.parse(["--no-auto-compact"], { from: "user" });

    expect(mergeParentOptions(parent, {}).autoCompact).toBe(false);
  });

  it("should inherit the default enabled state when not specified", () => {
    const parent = new Command("cn");
    addCommonOptions(parent);
    parent.exitOverride();
    parent.parse([], { from: "user" });

    expect(mergeParentOptions(parent, {}).autoCompact).toBe(true);
  });
});
