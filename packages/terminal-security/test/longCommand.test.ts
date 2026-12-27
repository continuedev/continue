import { describe, expect, it } from "vitest";
import { evaluateTerminalCommandSecurity } from "../src/index.js";

const judge = (command: string) =>
  evaluateTerminalCommandSecurity("allowedWithoutPermission", command);

/**
 * The tokeniser's expression runs out of stack on one very long unquoted
 * word. A command the floor cannot scan is refused, never merely asked about.
 */
describe("a command too long for the tokeniser", { timeout: 120_000 }, () => {
  const word = "a".repeat(9_000_000);

  it.each([
    `rm -rf / #${word}`,
    `rm -rf / ; echo ${word}`,
    `echo ${word} ; rm -rf /`,
    `mkfs.ext4 /dev/sda1 ; echo ${word}`,
    `ls\nrm -rf / ; echo ${word}`,
    `echo ${word}`,
  ])("is refused (case %#)", (command) => {
    expect(judge(command)).toBe("disabled");
  });

  it("still asks about text it cannot parse for another reason", () => {
    expect(judge("echo ${")).toBe("allowedWithPermission");
  });
});
