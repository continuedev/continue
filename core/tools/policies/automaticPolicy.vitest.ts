import { ToolPolicy } from "@continuedev/terminal-security";
import { describe, expect, it } from "vitest";
import { ContinueConfig } from "../..";
import {
  modifyAnyConfigWithSharedConfig,
  sharedConfigSchema,
} from "../../config/sharedConfig";
import { runTerminalCommandTool } from "../definitions/runTerminalCommand";
import { resolveAutomaticPolicy } from "./automaticPolicy";
import { evaluateFileAccessPolicy } from "./fileAccess";

const AUTOMATIC: ToolPolicy = "allowedWithoutPermission";
const ASK: ToolPolicy = "allowedWithPermission";

function terminalPolicy(base: ToolPolicy, command: string, skip: boolean) {
  const evaluated = runTerminalCommandTool.evaluateToolCallPolicy!(base, {
    command,
  });
  return resolveAutomaticPolicy(base, evaluated, skip);
}

function outsideWorkspacePolicy(base: ToolPolicy, skip: boolean) {
  return resolveAutomaticPolicy(
    base,
    evaluateFileAccessPolicy(base, false),
    skip,
  );
}

describe("resolveAutomaticPolicy", () => {
  const flagged = ["python x.py", "npm install", "git commit -m x"];

  it.each(flagged)("still asks for `%s` when the setting is off", (command) => {
    expect(terminalPolicy(AUTOMATIC, command, false)).toBe(ASK);
  });

  it.each(flagged)("runs `%s` without asking when on", (command) => {
    expect(terminalPolicy(AUTOMATIC, command, true)).toBe(AUTOMATIC);
  });

  it.each(["sudo ls", "rm -rf /", "echo $(sudo ls)"])(
    "keeps `%s` blocked when on",
    (command) => {
      expect(terminalPolicy(AUTOMATIC, command, true)).toBe("disabled");
    },
  );

  it("does not change tools set to Ask First or Excluded", () => {
    expect(terminalPolicy(ASK, "npm install", true)).toBe(ASK);
    expect(terminalPolicy("disabled", "ls", true)).toBe("disabled");
    expect(outsideWorkspacePolicy(ASK, true)).toBe(ASK);
    expect(outsideWorkspacePolicy("disabled", true)).toBe("disabled");
  });

  it("only allows files outside the workspace when on", () => {
    expect(outsideWorkspacePolicy(AUTOMATIC, false)).toBe(ASK);
    expect(outsideWorkspacePolicy(AUTOMATIC, true)).toBe(AUTOMATIC);
  });
});

describe("skipAutomaticToolChecks shared config", () => {
  it("is off by default and passed through to the GUI when set", () => {
    const config = {} as ContinueConfig;
    expect(
      modifyAnyConfigWithSharedConfig(config, {}).ui?.skipAutomaticToolChecks,
    ).toBeUndefined();
    const shared = sharedConfigSchema.parse({ skipAutomaticToolChecks: true });
    expect(
      modifyAnyConfigWithSharedConfig(config, shared).ui
        ?.skipAutomaticToolChecks,
    ).toBe(true);
  });
});
