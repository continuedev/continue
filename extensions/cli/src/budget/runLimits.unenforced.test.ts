import fs from "fs";
import os from "os";
import path from "path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { RunBudget } from "./runBudget.js";
import { setActiveRunBudget, startRunLimits } from "./runLimits.js";

const local = { provider: "ollama", model: "llama3" };

describe("a dollar budget that cannot be enforced", () => {
  let home: string;
  beforeEach(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), "cn-limits-"));
  });
  afterEach(() => {
    setActiveRunBudget(undefined);
    fs.rmSync(home, { recursive: true, force: true });
  });

  it("says so when --budget-allow-unpriced lets an unpriced model run", () => {
    const warnings: string[] = [];
    startRunLimits({ maxBudgetUsd: "1", budgetAllowUnpriced: true }, local, {
      homeDir: home,
      warn: (m) => warnings.push(m),
    });
    expect(warnings.join("\n")).toMatch(
      /--max-budget-usd cannot be enforced for ollama\/llama3: its price is unspecified/,
    );
    expect(warnings.join("\n")).toContain("pricing:");
  });

  it("says so once when the spend becomes unknown during the run", () => {
    const warnings: string[] = [];
    const budget = new RunBudget({
      limits: { maxBudgetUsd: 1 },
      model: { provider: "anthropic", model: "claude-sonnet-4-6" },
      spentUsd: () => "unknown",
      warn: (m) => warnings.push(m),
    });
    budget.beforeCall(10);
    budget.afterCall(10);
    budget.beforeCall(10);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("cannot be enforced");
  });
});
