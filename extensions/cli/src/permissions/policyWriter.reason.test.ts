import { afterEach, describe, expect, it, vi } from "vitest";

const shell = vi.hoisted(() => ({ kind: "bash" }));
vi.mock("core/util/shell.js", async (original) => ({
  ...(await original<typeof import("core/util/shell.js")>()),
  resolveShell: () => ({ kind: shell.kind }),
}));

const { matchesToolPattern } = await import("./permissionChecker.js");
const { deadRuleReason } = await import("./policyWriter.js");

const reason = (command: string) => deadRuleReason("Bash", { command }) ?? "";

afterEach(() => {
  shell.kind = "bash";
});

describe("why always allow is not offered", () => {
  it.each([
    ["a background run", "bash", "npm run dev &"],
    ["ordinary quoting in PowerShell", "powershell", "git commit -m 'wip'"],
  ])("names no cause the command lacks: %s", (_name, kind, command) => {
    shell.kind = kind;
    expect(reason(command)).toBe(
      "The rule this would save would not match this command when it is read back, so it would be saved and then ask again. Press Continue to allow this one call.",
    );
  });

  it.each(["git log | head -5", "git log |& head", "cd src && ls | head"])(
    "does not say to run the sides of a pipe apart: %s",
    (command) => {
      expect(reason(command)).toContain("chains several commands");
      expect(reason(command)).not.toContain("one at a time");
      expect(reason(command)).toContain("Press Continue");
    },
  );

  it.each(["npm ci && npm test", "npm ci || echo 'a | b'"])(
    "still says to run a chain's commands one at a time: %s",
    (command) => {
      expect(reason(command)).toContain("Run them one at a time");
    },
  );

  it("names a redirect in a chain, which one at a time would not cure", () => {
    expect(reason("npm ci && npm test > log")).toContain(
      "redirect, substitution",
    );
  });
});

describe("a wildcard rule reads the command without its outer spaces", () => {
  it("matches a command sent with a leading space", () => {
    expect(
      matchesToolPattern("Bash", "Bash(rm *)", { command: " rm -rf build" }),
    ).toBe(true);
  });
});

describe("a wildcard rule ending in a space and a star", () => {
  it.each(["git push ", "git push  ", " git push origin", "git push origin "])(
    "matches %j",
    (command) => {
      expect(matchesToolPattern("Bash", "Bash(git push *)", { command })).toBe(
        true,
      );
    },
  );
});
