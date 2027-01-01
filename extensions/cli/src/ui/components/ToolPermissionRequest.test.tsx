import { render } from "ink-testing-library";
import React from "react";

import { ToolPermissionRequest } from "./ToolPermissionRequest.js";

function frameOf(node: React.ReactElement): string {
  const { lastFrame, unmount } = render(node);
  const out = lastFrame() ?? "";
  unmount();
  return out;
}

describe("ToolPermissionRequest", () => {
  it("shows nothing extra when there are no arguments", () => {
    const out = frameOf(
      <ToolPermissionRequest
        toolName="Exit"
        toolArgs={{}}
        requestId="r1"
        onResponse={() => {}}
      />,
    );
    expect(out).toContain("Exit");
    expect(out).not.toContain("Args:");
  });

  it("shows labeled argument values, strings unquoted", () => {
    const out = frameOf(
      <ToolPermissionRequest
        toolName="Read"
        toolArgs={{ path: "/test.txt", count: 42 }}
        requestId="r1"
        onResponse={() => {}}
      />,
    );
    expect(out).toContain("path:");
    expect(out).toContain("/test.txt");
    expect(out).not.toContain('"/test.txt"');
    expect(out).toContain("count:");
    expect(out).toContain("42");
  });

  it("shows a long command in full", () => {
    const tail = "REQUEST-TAIL";
    const command = `echo ${"z".repeat(80)} ${tail}`;
    const out = frameOf(
      <ToolPermissionRequest
        toolName="Bash"
        toolArgs={{ command }}
        requestId="r1"
        onResponse={() => {}}
      />,
    );
    expect(out.replace(/\s+/g, "")).toContain(tail);
    expect(out).not.toContain("...");
  });
});
