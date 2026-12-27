import { render } from "ink-testing-library";
import React from "react";
import { describe, expect, it, vi } from "vitest";

import type { AskWhy } from "../../permissions/askWhy.js";
import { explainAsk } from "../../permissions/explainAsk.js";
import { checkToolPermission } from "../../permissions/permissionChecker.js";
import { parseToolPattern } from "../../permissions/permissionsYamlLoader.js";
import { generatePolicyRule } from "../../permissions/policyWriter.js";

import { ToolPermissionSelector } from "./ToolPermissionSelector.js";

/** What the rule saved from `saved` says about `command`, read back as cn reads it. */
function afterSaving(saved: string, command = saved) {
  const rule = generatePolicyRule("Bash", { command: saved });
  return checkToolPermission(
    { name: "Bash", arguments: { command } },
    { policies: [parseToolPattern(rule, "allow")] },
  ).permission;
}

function prompt(
  toolName: string,
  toolArgs: Record<string, unknown>,
  why?: AskWhy,
) {
  const onResponse = vi.fn();
  return {
    onResponse,
    ...render(
      <ToolPermissionSelector
        toolName={toolName}
        toolArgs={toolArgs}
        requestId="r1"
        why={why}
        onResponse={onResponse}
      />,
    ),
  };
}

const flat = (frame: string | undefined) =>
  (frame ?? "").replace(/[│╭╮╰╯─]/g, " ").replace(/\s+/g, " ");

/** No spaces at all, for a rule that wraps in the middle of a word. */
const packed = (frame: string | undefined) => flat(frame).replace(/ /g, "");

const press = async (stdin: { write: (s: string) => void }, key: string) => {
  await new Promise((r) => setTimeout(r, 20));
  stdin.write(key);
  await new Promise((r) => setTimeout(r, 20));
};

async function expectNotOffered(view: ReturnType<typeof prompt>, why: string) {
  const frame = flat(view.lastFrame());
  expect(frame).not.toContain("+ always allow");
  expect(frame).toContain("Always allow is not offered:");
  expect(frame).toContain(why);
  await press(view.stdin, "a");
  expect(view.onResponse).not.toHaveBeenCalled();
  // Allowing this one call still works
  await press(view.stdin, "y");
  expect(view.onResponse).toHaveBeenCalledWith("r1", true, false, false);
  view.unmount();
}

describe("Always allow saves only what was approved", () => {
  it.each([
    ["rm *.log", "rm -rf important x.log"],
    ["ls ?", "ls /"],
    ['grep "a*b" notes.txt', 'grep "a secret b" notes.txt'],
  ])("is not offered for %j", async (command, somethingElse) => {
    // Why: saved as written, the rule would also allow this
    expect(afterSaving(command, somethingElse)).toBe("allow");
    await expectNotOffered(prompt("Bash", { command }), "wildcard");
  });

  it("is not offered when permissions.yaml could not hold the rule", async () => {
    const command = 'git commit -m "fix (the thing)"';
    expect(() =>
      parseToolPattern(generatePolicyRule("Bash", { command }), "allow"),
    ).toThrow("Invalid tool pattern");
    await expectNotOffered(prompt("Bash", { command }), "has a ) in it");
  });

  it("is not offered for an empty command, whose rule would be all of Bash", async () => {
    expect(generatePolicyRule("Bash", { command: "  " })).toBe("Bash");
    await expectNotOffered(prompt("Bash", { command: "  " }), "no command");
  });

  it("still applies after a reload to a command with spaces around it", () => {
    expect(afterSaving("  git status  ")).toBe("allow");
    expect(afterSaving("  git status  ", "git status --short")).toBe("ask");
  });

  it("shows the whole rule it will save, however long", () => {
    const command = `npm run test -- --reporter verbose ${"path/to/some/spec ".repeat(5)}last-word`;
    const view = prompt("Bash", { command });
    const rule = generatePolicyRule("Bash", { command }).replace(/ /g, "");
    expect(packed(view.lastFrame())).toContain(`alwaysallow${rule}(a)`);
    view.unmount();
  });
});

/** The prompt as the approval path builds it for a call cn's own list asked. */
function asked(
  toolName: string,
  args: Record<string, unknown>,
  builtin?: Record<string, boolean>,
) {
  const why = explainAsk({
    toolName,
    args,
    matchedPolicy: { tool: toolName, permission: "ask" },
    ...(builtin ? { builtin } : {}),
  });
  return prompt(toolName, args, why);
}

describe("Always allow is not offered on a protected path", () => {
  it.each([
    ["a secrets file", "Write", { filepath: ".env" }],
    ["a key, by Edit", "Edit", { file_path: "~/.ssh/id_rsa" }],
    ["a git hook", "MultiEdit", { file_path: ".git/hooks/pre-commit" }],
    ["cn's policy file", "Write", { filepath: "~/.continue/permissions.yaml" }],
    ["a redirect into one", "Bash", { command: "cp x.txt .env" }],
  ])("%s", async (_name, toolName, args) => {
    await expectNotOffered(asked(toolName, args), "protected");
  });

  it("still keeps the policy files when only protect-config is off", async () => {
    await expectNotOffered(
      asked(
        "Write",
        { filepath: "~/.continue/permissions.yaml" },
        { "protect-config": false, "protect-secrets": false },
      ),
      "protected",
    );
  });

  it.each([
    ["an ordinary file", "Write", { filepath: "src/a.ts" }, undefined],
    [
      "a secrets file with protect-secrets off",
      "Write",
      { filepath: ".env" },
      { "protect-secrets": false },
    ],
    [
      "a policy file with both of its checks off",
      "Write",
      { filepath: "~/.continue/permissions.yaml" },
      { "protect-policy-files": false, "protect-config": false },
    ],
  ])("is offered for %s", (_name, toolName, args, builtin) => {
    const view = asked(toolName, args, builtin);
    expect(flat(view.lastFrame())).toContain(`+ always allow ${toolName}`);
    view.unmount();
  });
});
