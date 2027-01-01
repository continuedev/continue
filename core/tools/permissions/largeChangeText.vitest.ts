import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { listEffectiveRules } from "./effectiveRules";
import { readRuleSources } from "./readRuleSources";
import { testToolCall } from "./testToolCall";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "large-change-"));
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

function sourcesOf(name: string, yaml: string) {
  const configFile = path.join(dir, name);
  fs.writeFileSync(configFile, yaml);
  return readRuleSources({
    configFile,
    permissionsFile: path.join(dir, "permissions.yaml"),
    withFolder: false,
  });
}

const configured = () =>
  sourcesOf(
    "set.yaml",
    "toolPermissions:\n  auto:\n    environment:\n      largeChangeLines: 50\n",
  );

const description = (sources: ReturnType<typeof sourcesOf>) =>
  listEffectiveRules(sources).areas.edits.builtins.find(
    (b) => b.id === "ask-large-change",
  )!.description;

describe("the large-change threshold that is shown", () => {
  it("is the number in the person's config.yaml", () => {
    const text = description(configured());
    expect(text).toContain("more than 50 lines");
    expect(text).toContain("the default is 300");
  });

  it("is named as the default when none is set", () => {
    expect(description(sourcesOf("unset.yaml", "name: x\n"))).toContain(
      "more than 300 lines (the default",
    );
  });

  it("is the number the rule tester asks above", () => {
    const result = testToolCall({
      tool: "writeFile",
      args: { filepath: "big.txt", changes: Array(60).fill("line").join("\n") },
      sources: configured(),
      cwd: dir,
    });
    expect(JSON.stringify(result)).toContain("60 changed lines");
  });
});
