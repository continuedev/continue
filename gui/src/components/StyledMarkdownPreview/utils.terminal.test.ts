import { describe, expect, it } from "vitest";
import { getLanguageFromClassName, isTerminalCodeBlock } from "./utils";

describe("isTerminalCodeBlock", () => {
  it("treats bash and sh as commands to run", () => {
    expect(isTerminalCodeBlock("bash", "npm test")).toBe(true);
    expect(isTerminalCodeBlock("sh", "ls")).toBe(true);
  });

  it("treats PowerShell and other shell fences as commands to run", () => {
    expect(isTerminalCodeBlock("powershell", "Get-ChildItem")).toBe(true);
    expect(isTerminalCodeBlock("pwsh", "npm test")).toBe(true);
    expect(isTerminalCodeBlock("shell", "git status")).toBe(true);
    expect(isTerminalCodeBlock("cmd", "dir")).toBe(true);
    expect(isTerminalCodeBlock("PowerShell", "npm test")).toBe(true);
    expect(isTerminalCodeBlock("shell-session", "npm test")).toBe(true);
    expect(isTerminalCodeBlock("shellsession", "npm test")).toBe(true);
  });

  it("still treats a rewritten highlight.js language as a command", () => {
    // Highlighting may rewrite the fence: shell -> bash, pwsh -> powershell
    expect(isTerminalCodeBlock("bash", "git status")).toBe(true);
    expect(isTerminalCodeBlock("powershell", "npm test")).toBe(true);
  });

  it("leaves a typed source fence as a file to apply", () => {
    expect(isTerminalCodeBlock("ts", "export const x = 1;")).toBe(false);
    expect(isTerminalCodeBlock("python", "print(1)")).toBe(false);
  });

  it("treats an unlabeled one-line block as a command", () => {
    expect(isTerminalCodeBlock(null, "npm test")).toBe(true);
    expect(isTerminalCodeBlock("", "Get-Process")).toBe(true);
  });
});

describe("getLanguageFromClassName", () => {
  it("keeps a hyphenated language token whole", () => {
    expect(getLanguageFromClassName("hljs language-shell-session")).toBe(
      "shell-session",
    );
    expect(getLanguageFromClassName("language-objective-c")).toBe(
      "objective-c",
    );
  });

  it("reads the language from a string or a class list", () => {
    expect(getLanguageFromClassName("hljs language-powershell")).toBe(
      "powershell",
    );
    expect(getLanguageFromClassName(["hljs", "language-pwsh"])).toBe("pwsh");
    expect(getLanguageFromClassName("hljs language-bash")).toBe("bash");
  });

  it("returns null when there is no language class", () => {
    expect(getLanguageFromClassName("hljs")).toBeNull();
    expect(getLanguageFromClassName(undefined)).toBeNull();
  });
});
