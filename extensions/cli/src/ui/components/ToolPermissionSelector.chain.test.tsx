import { render } from "ink-testing-library";
import React from "react";
import { describe, expect, it, vi } from "vitest";

import { checkToolPermission } from "../../permissions/permissionChecker.js";
import { generatePolicyRule } from "../../permissions/policyWriter.js";

import { ToolPermissionSelector } from "./ToolPermissionSelector.js";

/** What the saved rule says about the very call it was saved from. */
function answerWithRule(command: string) {
  const tool = generatePolicyRule("Bash", { command });
  return checkToolPermission(
    { name: "Bash", arguments: { command } },
    { policies: [{ tool, permission: "allow" }] },
  ).permission;
}

function prompt(command: string, onResponse = vi.fn()) {
  return {
    onResponse,
    ...render(
      <ToolPermissionSelector
        toolName="Bash"
        toolArgs={{ command }}
        requestId="r1"
        onResponse={onResponse}
      />,
    ),
  };
}

const flat = (frame: string) =>
  frame.replace(/[│╭╮╰╯─]/g, " ").replace(/\s+/g, " ");

const press = async (stdin: { write: (s: string) => void }, key: string) => {
  await new Promise((r) => setTimeout(r, 20));
  stdin.write(key);
  await new Promise((r) => setTimeout(r, 20));
};

const DEAD = [
  ["a chain", "npm ci && npm test", "chains several commands"],
  ["a pipe", "git log | head -5", "chains several commands"],
  ["a list", "cd src; ls", "chains several commands"],
  ["two lines", "cd src\nls", "chains several commands"],
  ["a redirect", "npm test > out.txt", "redirect, substitution"],
  ["a substitution", "echo $(git rev-parse HEAD)", "redirect, substitution"],
] as const;

describe("Always allow is not offered for a rule that could never apply", () => {
  it.each(DEAD)("%s", async (_name, command, why) => {
    // The rule is dead: it asks again about the command it was saved from
    expect(answerWithRule(command)).toBe("ask");

    const { lastFrame, stdin, onResponse, unmount } = prompt(command);
    const frame = flat(lastFrame() ?? "");
    expect(frame).not.toContain("+ always allow");
    expect(frame).toContain("Always allow is not offered:");
    expect(frame).toContain(why);
    await press(stdin, "a");
    expect(onResponse).not.toHaveBeenCalled();
    unmount();
  });

  it.each(["npm test", "  git status  ", 'echo "a && b"'])(
    "is offered for %j, and the saved rule allows it",
    async (command) => {
      expect(answerWithRule(command)).toBe("allow");
      const { lastFrame, stdin, onResponse, unmount } = prompt(command);
      expect(flat(lastFrame() ?? "")).toContain("+ always allow Bash(");
      expect(lastFrame()).not.toContain("is not offered");
      await press(stdin, "a");
      expect(onResponse).toHaveBeenCalledWith("r1", true, true, false);
      unmount();
    },
  );
});
