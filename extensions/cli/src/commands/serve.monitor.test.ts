// File name: serve.monitor.test.ts
// © 2026 Schwarzemona All rights reserved.
import { describe, expect, it } from "vitest";

import {
  formatServeMonitorAssistant,
  formatServeMonitorPermission,
  formatServeMonitorSystem,
  formatServeMonitorToolError,
  formatServeMonitorToolResult,
  formatServeMonitorToolStart,
  formatServeMonitorUser,
} from "./serve.monitor.js";

describe("serve monitor formatting", () => {
  it("formats user and assistant messages", () => {
    expect(formatServeMonitorUser("hello")).toBe("[serve:user] hello");
    expect(formatServeMonitorAssistant("Hello!")).toBe(
      "[serve:assistant] Hello!",
    );
  });

  it("formats tool start with compacted arguments", () => {
    expect(
      formatServeMonitorToolStart("Read", {
        filepath: "src/index.ts",
        note: "line1\nline2",
      }),
    ).toContain("[serve:tool:start] Read");
    expect(
      formatServeMonitorToolStart("Read", { filepath: "src/index.ts" }),
    ).toContain('{"filepath":"src/index.ts"}');
  });

  it("truncates long tool arguments", () => {
    const line = formatServeMonitorToolStart("Terminal", {
      command: "a".repeat(500),
    });
    expect(line).toContain("...");
    expect(line.length).toBeLessThan(200);
  });

  it("formats tool result length instead of full output", () => {
    expect(formatServeMonitorToolResult("Read", "done", "abc")).toBe(
      "[serve:tool:result] Read done (3 chars)",
    );
  });

  it("formats tool errors, system messages, and permission requests", () => {
    expect(
      formatServeMonitorToolError("Terminal", "failed\nwith newline"),
    ).toBe("[serve:tool:error] Terminal failed with newline");
    expect(formatServeMonitorSystem("compact started")).toBe(
      "[serve:system] compact started",
    );
    expect(formatServeMonitorPermission("Edit", "req-1")).toContain(
      "[serve:permission] tool=Edit requestId=req-1",
    );
  });
});
