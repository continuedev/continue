import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { resetWebConfigForTests } from "core/util/webConfig.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { removalsOfCliCall } from "./cliRemovals.js";
import { resetPolicyLevels, setPolicyBuiltin } from "./policyLevels.js";

const fetchCall = {
  name: "Fetch",
  arguments: { url: "https://a.example/page" },
};

describe("what the settings remove for a call", () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "cli-removals-"));
    const file = path.join(dir, "config.yaml");
    fs.writeFileSync(file, "web:\n  policy: idgaf\n");
    resetWebConfigForTests(file);
  });

  afterEach(() => {
    resetWebConfigForTests();
    resetPolicyLevels();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("says a fetch reads no rules at web.policy: idgaf", () => {
    expect(removalsOfCliCall(fetchCall, "normal")?.note).toBe(
      "Removed by your settings: your Never, Ask and floor rules.",
    );
    expect(
      removalsOfCliCall(
        { name: "Read", arguments: { filepath: "a.txt" }, readonly: true },
        "normal",
      ),
    ).toBeUndefined();
  });

  it("names the MCP approval check on an MCP call only", () => {
    setPolicyBuiltin({ "approve-mcp-tools": false });
    const note = "safety check: Ask before using an MCP tool";
    expect(
      removalsOfCliCall({ name: "lookup", arguments: {}, mcp: true }, "normal")
        ?.note,
    ).toContain(note);
    expect(
      removalsOfCliCall(
        { name: "Bash", arguments: { command: "npm publish" } },
        "normal",
      ),
    ).toBeUndefined();
  });
});
