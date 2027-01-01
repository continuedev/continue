import { describe, expect, it } from "vitest";
import { maskForAudit } from "./audit/mask";
import { maskJsonTextForDisplay } from "./displayJsonText";
import {
  MASKED_FIELD,
  maskCommandForDisplay,
  maskNamedForDisplay,
} from "./displayMask";

// Every value here is made up; "zq7" marks the ones that must never be shown

describe("a quote of the other kind does not hide the rest of a command", () => {
  it.each([
    `echo "--password 'x" ; rm -rf ~`,
    `echo "TOKEN='x" ; rm -rf ~`,
    `git commit -m "don't set --password 'here" && rm -rf /`,
    `grep -rn 'api_key="' src/ && rm -rf ~`,
    `rg '"password": "' ; rm -rf ~`,
    `set API_KEY="a\\" & del /q *`,
  ])("%s", (command) => {
    expect(maskCommandForDisplay(command)).toBe(command);
    expect(maskForAudit(command, 2000).masked).toBe(command);
    expect(maskNamedForDisplay({ command })).toEqual({ command });
    const text = JSON.stringify({ command });
    expect(maskJsonTextForDisplay(text)).toBe(text);
  });

  it("still hides a value whose closing quote has not arrived", () => {
    for (const command of [
      'API_KEY="zq7open',
      "API_KEY='zq7open",
      'tool --password "zq7open',
    ]) {
      expect(maskCommandForDisplay(command, { open: true })).not.toContain(
        "zq7",
      );
      const whole = JSON.stringify({ command });
      expect(maskJsonTextForDisplay(whole.slice(0, -2))).not.toContain("zq7");
    }
  });
});

describe("a bare generic name is hidden only when its value is a credential", () => {
  const opaque = "zq7Xk29fLmQ84vTzR1bN";

  it.each([
    ["a key press", { key: "Enter" }],
    ["an object key", { Bucket: "b", Key: "prod/users.csv" }],
    ["a long path", { key: "prod/2024/users-export-final.csv" }],
    ["a pattern", { key: "user:*" }],
    ["tmux", { session: "main", keys: ["ctrl", "c"] }],
    ["a session number", { key: "user:1", session: 3, auth: true }],
    ["a working directory", { pwd: "/home/ada/project" }],
    ["a Windows directory", { pwd: "D:\\code\\app" }],
    ["an auth mode", { auth: "none", cookie: "consent", sessions: "all" }],
    ["a nested name", { session: { name: "main" } }],
  ])("shows %s", (_what, args) => {
    expect(maskNamedForDisplay(args)).toEqual(args);
    const text = JSON.stringify(args);
    expect(maskJsonTextForDisplay(text)).toBe(text);
  });

  it.each([
    ["an opaque key", { key: opaque }],
    ["an opaque session", { session: opaque }],
    ["a password in pwd", { pwd: "zq7hunter2" }],
    ["a cookie pair", { cookie: "sid=zq7abcdef" }],
    ["a bearer value", { auth: "Bearer zq7abcdef" }],
    ["a user and password", { auth: "ada:zq7abcdef" }],
    ["one in a list", { keys: ["a", opaque] }],
    ["one in a record", { cookies: [{ name: "sid", value: opaque }] }],
  ])("hides %s", (_what, args) => {
    const shown = JSON.stringify(maskNamedForDisplay(args));
    expect(shown).not.toContain("zq7");
    expect(shown).toContain(MASKED_FIELD);
    expect(maskJsonTextForDisplay(JSON.stringify(args))).not.toContain("zq7");
  });

  it("never hides a boolean", () => {
    expect(maskNamedForDisplay({ password: true, token: false })).toEqual({
      password: true,
      token: false,
    });
  });
});

describe("a secret field in text that is not quite JSON", () => {
  it.each([
    '{"password":/*c*/"zq7a"}',
    '{"password":\n// c, d}\n"zq7a"}',
    '{"password" /*c*/: "zq7a"}',
    '{"password": """zq7a"""}',
    '{"password":: "zq7a"}',
    '{"credentials":{"a":/*c*/"zq7a"}}',
  ])("hides %s", (text) => {
    expect(maskJsonTextForDisplay(text)).not.toContain("zq7a");
  });

  it("keeps the members after it", () => {
    const shown = maskJsonTextForDisplay(
      '{"password":/*c*/"zq7a", "command": "ls"\n}',
    );
    expect(shown).toContain('"command": "ls"');
    expect(
      maskJsonTextForDisplay('{"password":"zq7a"\n"command":"rm -rf x"}'),
    ).toContain("rm -rf x");
  });
});
