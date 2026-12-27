import { describe, expect, it } from "vitest";

import { McpCallGuard } from "./mcpCallGuard.js";

const connection = (marked: boolean) =>
  ({
    status: "connected",
    config: { name: "mail" },
    tools: [{ name: "send", inputSchema: { type: "object" } }],
    pendingTools: new Map(marked ? [["send", "changed"]] : []),
    pinChanges: new Map(),
  }) as never;

describe("a tool that gains an approval mark after the check", () => {
  it("is not said to have another definition", () => {
    const guard = new McpCallGuard();
    guard.note("mail", "send", connection(false));
    const approved = guard.take("mail", "send", connection(false));
    expect(() =>
      guard.check("mail", "send", connection(true), approved),
    ).toThrow(/now waits for approval/);
  });
});
