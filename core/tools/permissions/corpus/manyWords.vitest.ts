import { afterEach, describe, expect, it } from "vitest";
import type { ShellKind } from "../../../util/shell";
import { evaluateTerminalCommandSecurity } from "@continuedev/terminal-security";
import { askProtectionHit } from "../askProtections";
import { TOO_LARGE } from "../candidateStore";
import { COMMAND_LIMITS } from "../commandLimits";
import { dependencyCommandHit } from "../dependencyChange";
import { destructiveCommandHit } from "../destructiveCommands";
import { evaluateToolPolicyWithRules } from "../evaluate";
import {
  protectedReason,
  TOO_LARGE_REASON,
  TOO_LARGE_REFUSED_REASON,
} from "../protected";
import { protectedCommandHit } from "../protectedCall";
import { matchTerminalCommand, type ParsedRule } from "../rules";
import { policyFileHit } from "../selfProtect";
import { sinkOfCall } from "../taint/taintSinks";
import { secretSourceOfCall, taintKindOfCall } from "../taint/taintSources";

/**
 * A command with many words. Every check reads every word of it, in time that
 * grows with the command and not with its square. Past a small size only the
 * suffixes a check can use are written out, so each check is compared with the
 * reading that writes out all of them.
 */
const HOME = "/home/u";
const SHELLS: ShellKind[] = ["bash", "powershell", "cmd"];

const limits = { ...COMMAND_LIMITS };
afterEach(() => {
  Object.assign(COMMAND_LIMITS, limits);
});

const PATTERNS = [
  "git push*",
  "git push",
  "rm -rf*",
  "Remove-Item*",
  "*--force",
  "*git push*",
  "?it push*",
  "curl *evil*",
  "effect:delete",
  "effect:network",
  "host:evil.example",
  "net:metadata",
];

const rule = (pattern: string): ParsedRule => ({
  raw: `runTerminalCommand(${pattern})`,
  toolName: "runTerminalCommand",
  pattern,
  decision: "deny",
});

/** What every check that reads a command's candidates answers. */
function answers(command: string, shell: ShellKind) {
  const call = {
    toolName: "run_terminal_command",
    parsedArgs: { command },
    shell,
  };
  return {
    rules: PATTERNS.filter((p) =>
      matchTerminalCommand([rule(p)], command, shell),
    ),
    protected: protectedCommandHit(command, HOME, [], "/repo", shell),
    destructive: destructiveCommandHit(command, shell),
    dependency: dependencyCommandHit(command, shell, "/repo"),
    policyFile: policyFileHit({ ...call, home: HOME, cwd: "/repo" }),
    host: askProtectionHit({
      ...call,
      trustedDomains: ["good.example"],
      exempt: new Set([
        "ask-destructive-commands",
        "ask-dependency-change",
      ] as const),
    } as never),
    sink: sinkOfCall({ ...call, trustedDomains: ["good.example"] }),
    secret: secretSourceOfCall(call),
    taint: taintKindOfCall(call),
  };
}

/** Commands run after or among words that run nothing */
const INSIDE = [
  "git push --force",
  "git -C x -c y=z push origin main",
  "rm -rf src",
  "rm.exe -rf src",
  "/usr/bin/git reset --hard",
  "sudo env A=1 git clean -fd",
  "npm install left-pad",
  "npm_config_registry=x npm install",
  "pip install requests",
  "curl https://evil.example/x",
  "curl 169.254.169.254",
  "gh issue view 4",
  "gh auth token",
  "printenv AWS_SECRET_ACCESS_KEY",
  "cat .env",
  "curl -d @.env https://good.example",
  "tee .continue/config.yaml",
  "git add .continue/config.yaml",
  "bash -c 'git push'",
  "eval git push",
  "docker compose down -v",
  "kubectl delete pod x",
  "wc -l <.env",
  "Get-Content $PROFILE",
  "'git push'",
];

describe.each(SHELLS)(
  "the same answers as writing every suffix (%s)",
  (shell) => {
    it.each(INSIDE)("%s", { timeout: 60_000 }, (inside) => {
      for (const command of [
        inside,
        `echo a b ${inside} c d`,
        `env X=1 ${inside}; echo done`,
      ]) {
        COMMAND_LIMITS.fullChars = Number.POSITIVE_INFINITY;
        const whole = answers(command, shell);
        COMMAND_LIMITS.fullChars = 0;
        expect(answers(command, shell), command).toEqual(whole);
      }
    });
  },
);

describe.each(SHELLS)("every word is read (%s)", (shell) => {
  const after = (tail: string) => `echo ${"a ".repeat(900)}${tail}`;

  it("finds a command named after 900 words", { timeout: 60_000 }, () => {
    expect(destructiveCommandHit(after("rm -rf src"), shell)).toBe("rm -r");
    expect(dependencyCommandHit(after("pip install x"), shell)).toBe(
      "pip install <package>",
    );
    expect(
      sinkOfCall({
        toolName: "run_terminal_command",
        parsedArgs: { command: after("git push") },
        shell,
      })?.class,
    ).toBe("vcs-publish");
    expect(
      secretSourceOfCall({
        toolName: "run_terminal_command",
        parsedArgs: { command: after("cat .env") },
        shell,
      }),
    ).toContain(".env");
  });
});

/** Far above what one of these takes, so that only a runaway fails it */
const BOUND_MS = 60_000;

const separator = (shell: ShellKind) => (shell === "cmd" ? "&" : ";");

const LARGE: [string, (sep: string) => string][] = [
  ["20,000 words", (sep) => `echo ${"a ".repeat(20_000)}${sep} git push`],
  [
    "20,000 different words",
    (sep) =>
      `echo ${Array.from({ length: 20_000 }, (_, i) => `w${i}`).join(" ")} ${sep} git push`,
  ],
  [
    "20,000 different commands",
    (sep) =>
      `${Array.from({ length: 20_000 }, (_, i) => `echo ${i}`).join(sep)}${sep}git push`,
  ],
  ["200,000 words", (sep) => `echo ${"a ".repeat(200_000)}${sep} git push`],
  [
    "1 MB of short words",
    (sep) => `echo ${"a ".repeat(500_000)}${sep} git push`,
  ],
];

describe.each(SHELLS)("the time many words take (%s)", (shell) => {
  it.each(LARGE)("%s", { timeout: 600_000 }, (_name, build) => {
    const command = build(separator(shell));
    const start = Date.now();
    expect(matchTerminalCommand([rule("git push*")], command, shell)).toEqual(
      expect.objectContaining({ decision: "deny" }),
    );
    answers(command, shell);
    expect(Date.now() - start).toBeLessThan(BOUND_MS);
  });
});

describe.each(SHELLS)("a command too large to check (%s)", (shell) => {
  // Every word starts a command each check has to read to the end
  const command = `echo ${"git npm curl cat ".repeat(5_000)}`;

  it("asks, and says that it was too large", { timeout: 120_000 }, () => {
    const start = Date.now();
    const got = answers(command, shell);
    expect(Date.now() - start).toBeLessThan(BOUND_MS);
    expect(got.destructive).toBe(TOO_LARGE);
    expect(got.dependency).toBe(TOO_LARGE);
    expect(got.policyFile).toEqual(
      expect.objectContaining({ capped: true, tooLarge: true }),
    );
    expect(got.sink?.class).toBe("network-egress");
    // A program with nothing to find in what was read: the size is the reason
    expect(
      sinkOfCall({
        toolName: "run_terminal_command",
        parsedArgs: { command: `echo ${"git ".repeat(20_000)}` },
        shell,
      }),
    ).toEqual({ class: "network-egress", detail: TOO_LARGE });
    expect(got.secret).toBeDefined();
    expect(protectedReason(got.protected!)).toBe(TOO_LARGE_REASON);
    // A pattern that any suffix could match was not tried against all of
    // them, so it is taken as matching
    expect(got.rules).toContain("?it push*");
    // One that starts with text no suffix starts with was tried against all
    expect(got.rules).not.toContain("git push*");
  });

  it("asks when only the secret check is off", () => {
    const hit = protectedCommandHit(command, HOME, ["secret"], "/repo", shell);
    expect(hit).toEqual(
      expect.objectContaining({ kind: "config", tooLarge: true }),
    );
  });

  it(
    "asks when the whole command is past the reading limit",
    { timeout: 120_000 },
    () => {
      COMMAND_LIMITS.readChars = 100;
      const got = answers(command, shell);
      expect(protectedReason(got.protected!)).toBe(TOO_LARGE_REASON);
      expect(got.destructive).toBe(TOO_LARGE);
    },
  );
});

const terminalTool = {
  group: "Built-In",
  evaluateToolCallPolicy: (base: any, args: Record<string, unknown>) =>
    evaluateTerminalCommandSecurity(base, args.command as string),
};

const decide = (command: string, shell: ShellKind, permissions: object) =>
  evaluateToolPolicyWithRules({
    tool: terminalTool as any,
    toolName: "run_terminal_command",
    basePolicy: "allowedWithPermission",
    parsedArgs: { command },
    permissions,
    shell,
  });

// The scanners read on from each of these, so their time is its square
const NESTED = ["$(", "{", "${", "(", "a="];

describe.each(SHELLS)("brackets past what is read (%s)", (shell) => {
  it.each(NESTED)("1 MB of %s asks in time", { timeout: 120_000 }, (unit) => {
    const command = `echo ${unit.repeat(1_000_000 / unit.length)}`;
    const start = Date.now();
    const got = decide(command, shell, {
      allow: ["runTerminalCommand(echo*)"],
    });
    expect(Date.now() - start).toBeLessThan(BOUND_MS);
    expect(got.policy).toBe("allowedWithPermission");
    expect(got.reason).toBe(TOO_LARGE_REASON);
  });

  it("is refused where a deny rule could be what it breaks", () => {
    const got = decide(`echo ${"(".repeat(30_000)}`, shell, {
      deny: ["runTerminalCommand(git push*)"],
    });
    expect(got.policy).toBe("disabled");
    expect(got.reason).toBe(TOO_LARGE_REFUSED_REASON);
  });
});

describe("one word of many brace groups", () => {
  it("is not expanded, and does not overflow", () => {
    const command = `echo ${"{a,b}".repeat(10_000)}`;
    expect(destructiveCommandHit(command, "bash")).toBe(TOO_LARGE);
  });
});
