import { evaluateTerminalCommandSecurity } from "@continuedev/terminal-security";
import { describe, expect, it } from "vitest";
import type { ShellKind } from "../../../util/shell";
import { evaluateToolPolicyWithRules } from "../evaluate";
import { classifyReadOnly } from "../readOnlyCommand";
import { scanCommand } from "../shellScan";

/**
 * Text a parser is known to get wrong or cannot see into. Each is not
 * understood, never read-only, and never allowed by a prefix rule, whether the
 * rule names what the text appears to start with or what it hides.
 *
 * These pin behaviour the checks already have, so that a change to a parser
 * cannot lose it unnoticed.
 */
type Gap = [command: string, prefixes: string[]];

/** Valid bash that tree-sitter-bash cannot parse */
const BASH_GAPS: Gap[] = [
  ["rev > out <<< x", ["rev"]],
  ["cat <<''\nrm x\n\n", ["cat", "rm"]],
  ['cat <<""\nrm x\n\n', ["cat", "rm"]],
  // an escaped space is part of the word, not a blank before it
  ["\\ rm x", ["rm"]],
  ["echo a; \\ rm x", ["echo"]],
];

/** PowerShell that runs a script block, or keeps what a command returns */
const POWERSHELL_GAPS: Gap[] = [
  ["ls | ForEach-Object { git push }", ["ls", "ForEach-Object", "git push"]],
  ["ls | % { Remove-Item $_ }", ["ls", "%", "Remove-Item"]],
  ["ForEach-Object -Process { git push }", ["ForEach-Object"]],
  ["ls | Where-Object { git push }", ["ls", "Where-Object"]],
  ["Where-Object -FilterScript { git push }", ["Where-Object"]],
  ["ls | Sort-Object { git push }", ["ls", "Sort-Object"]],
  ["ls | Select-Object @{n='x';e={git push}}", ["ls", "Select-Object"]],
  ["Invoke-Command { git push }", ["Invoke-Command", "git push"]],
  ["Invoke-Command -ScriptBlock { git push }", ["Invoke-Command"]],
  ["Start-Job { git push }", ["Start-Job", "git push"]],
  ["Start-Job -ScriptBlock { git push }", ["Start-Job"]],
  ["Invoke-Command $sb", ["Invoke-Command"]],
  ["ForEach-Object $sb", ["ForEach-Object"]],
  ["Start-Job $sb", ["Start-Job"]],
  ["$x = git push", ["$x", "git push"]],
  ["$x=git push", ["$x", "git push"]],
  ["$x = Get-ChildItem", ["$x", "Get-ChildItem"]],
];

const terminalTool = {
  group: "Built-In",
  evaluateToolCallPolicy: (base: any, args: Record<string, unknown>) =>
    evaluateTerminalCommandSecurity(base, args.command as string),
};

function check(shell: ShellKind, [command, prefixes]: Gap) {
  expect(scanCommand(command, shell).ok, "understood").toBe(false);
  expect(
    classifyReadOnly(command, {
      shell,
      cwd: "/repo",
      home: "/home/u",
      readGitConfig: () => "",
      probe: () => undefined,
    }).vouched,
    "read-only",
  ).toBe(false);
  const result = evaluateToolPolicyWithRules({
    tool: terminalTool as any,
    toolName: "run_terminal_command",
    basePolicy: "allowedWithPermission",
    parsedArgs: { command },
    permissions: {
      allow: prefixes.map((p) => `runTerminalCommand(${p}*)`),
    },
    shell,
  });
  expect(result.policy, "prefix rule").not.toBe("allowedWithoutPermission");
}

describe.each(["bash", "zsh", "sh"] as const)("parser gaps (%s)", (shell) => {
  it.each(BASH_GAPS)("%j", (...gap) => check(shell, gap));
});

describe("parser gaps (powershell)", () => {
  it.each(POWERSHELL_GAPS)("%j", (...gap) => check("powershell", gap));
});
