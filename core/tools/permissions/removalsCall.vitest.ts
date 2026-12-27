import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, expect, it } from "vitest";

import { listEffectiveRules } from "./effectiveRules";
import { DEFAULT_POLICY_LEVELS } from "./policy";
import { readRuleSources } from "./readRuleSources";
import { isWebCallName, removalLines, removedProtections } from "./removals";
import { isWebToolName } from "./webPolicy";

const OFF = {
  "ask-large-change": false,
  "protect-network-paths": false,
  "protect-policy-files": false,
  "ask-outside-paths": false,
  "approve-mcp-tools": false,
  "protect-secrets": false,
} as const;

const ids = (...args: Parameters<typeof removedProtections>) =>
  removedProtections(...args)
    .checksOff.map((c) => c.id)
    .sort();

describe("the switched-off checks of one call", () => {
  it("leaves out a check that does not act in the call's area", () => {
    expect(ids(DEFAULT_POLICY_LEVELS, OFF, ["context"])).toEqual([
      "ask-outside-paths",
      "protect-network-paths",
      "protect-secrets",
    ]);
    expect(ids(DEFAULT_POLICY_LEVELS, OFF, ["tools"])).toEqual([
      "protect-network-paths",
      "protect-policy-files",
      "protect-secrets",
    ]);
    // An edit can name a network path too
    expect(ids(DEFAULT_POLICY_LEVELS, OFF, ["edits"])).toContain(
      "protect-network-paths",
    );
  });

  it("counts a web call as Tool use", () => {
    expect(ids(DEFAULT_POLICY_LEVELS, OFF, ["web"])).toEqual(
      ids(DEFAULT_POLICY_LEVELS, OFF, ["tools"]),
    );
  });

  it("adds what acts on an MCP call, and only there", () => {
    expect(ids(DEFAULT_POLICY_LEVELS, OFF, ["context"], true)).toEqual([
      "approve-mcp-tools",
      "ask-outside-paths",
      "protect-network-paths",
      "protect-policy-files",
      "protect-secrets",
    ]);
  });

  it("lists a web check on a web tool's call, and only there", () => {
    const webOff = {
      "protect-web-queries": false,
      "refuse-unsafe-urls": false,
    };
    // A terminal command
    expect(ids(DEFAULT_POLICY_LEVELS, webOff, ["tools"])).toEqual([]);
    expect(ids(DEFAULT_POLICY_LEVELS, webOff, ["tools"], true)).toEqual([]);
    // A fetch, in either area it can be read under
    for (const area of ["tools", "web"] as const) {
      expect(ids(DEFAULT_POLICY_LEVELS, webOff, [area], false, true)).toEqual([
        "protect-web-queries",
        "refuse-unsafe-urls",
      ]);
    }
    // The page's list names both
    expect(ids(DEFAULT_POLICY_LEVELS, webOff)).toEqual([
      "protect-web-queries",
      "refuse-unsafe-urls",
    ]);
  });

  it("names the web tools the evaluator names", () => {
    for (const name of [
      "fetch_url_content",
      "search_web",
      "read_web_content",
      "Fetch",
      "SearchWeb",
      "ReadWebContent",
      "run_terminal_command",
      "Bash",
    ]) {
      expect(isWebCallName(name)).toBe(isWebToolName(name));
    }
    expect(isWebCallName("fetch_url_content")).toBe(true);
    expect(isWebCallName("run_terminal_command")).toBe(false);
  });

  it("lists every switched-off check when no call is named", () => {
    expect(ids(DEFAULT_POLICY_LEVELS, OFF)).toHaveLength(6);
    expect(ids(DEFAULT_POLICY_LEVELS, OFF, [])).toEqual([]);
  });

  it("does not say no check is off when some are off elsewhere", () => {
    const lines = removalLines(
      removedProtections(DEFAULT_POLICY_LEVELS, { "ask-large-change": false }, [
        "context",
      ]),
    );
    expect(lines).not.toContain("Safety checks: none is switched off.");
    expect(lines).toContain(
      "Safety checks: none that acts on this kind of call is switched off.",
    );
  });
});

describe("a Web level from the deprecated web.policy", () => {
  const levels = { ...DEFAULT_POLICY_LEVELS, tools: "cautious" as const };

  it("is listed, and marks the web rules it leaves unread", () => {
    const report = listEffectiveRules({
      levels,
      web: { policyAlias: "idgaf" },
      user: { deny: ["fetchUrl(*)"] },
    });
    expect(
      report.removals.levels.find((l) => l.id === "your-rules")?.areas,
    ).toEqual(["Web (IDGAF)"]);
    expect(report.rules[0]).toMatchObject({ state: "ignored" });
  });

  it("gives way to levels.web, and to web.enabled: false", () => {
    for (const input of [
      {
        levels: { ...levels, web: "cautious" as const },
        web: { policyAlias: "idgaf" },
      },
      { levels, web: { enabled: false, policyAlias: "idgaf" } },
    ]) {
      expect(
        listEffectiveRules(input).removals.levels.map((l) => l.id),
      ).not.toContain("your-rules");
    }
  });

  it("is read from config.yaml with the rules", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "removals-web-"));
    try {
      const configFile = path.join(dir, "config.yaml");
      fs.writeFileSync(configFile, "web:\n  policy: idgaf\n");
      const sources = readRuleSources({
        configFile,
        permissionsFile: path.join(dir, "permissions.yaml"),
        withFolder: false,
      });
      expect(removalLines(listEffectiveRules(sources).removals)).toContain(
        "Web (IDGAF): your Never, Ask and floor rules are not read.",
      );
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
