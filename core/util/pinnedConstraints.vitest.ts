import { describe, expect, it } from "vitest";
import type { ChatHistoryItem, RuleWithSource } from "..";
import {
  extractPinnedConstraints,
  formatPinnedConstraints,
  isBtwText,
  PINNED_CONSTRAINTS_OPEN,
  pinnedConstraintBlock,
  rulesForPin,
} from "./pinnedConstraints";

const user = (text: string): ChatHistoryItem => ({
  message: { role: "user", content: text },
  contextItems: [],
});

const rule = (
  name: string,
  text: string,
  extra: Partial<RuleWithSource> = {},
): RuleWithSource =>
  ({ name, rule: text, source: "rules-block", ...extra }) as RuleWithSource;

describe("extractPinnedConstraints", () => {
  it("copies standing constraints, scope exclusions and process rules from user turns", () => {
    const lines = extractPinnedConstraints({
      history: [
        user("Fix the parser."),
        user(
          "Do not commit.\nOnly edit src/parser.ts.\nOut of scope: the lexer.",
        ),
        user("Never run the formatter from D:\\code."),
      ],
    });
    expect(lines).toEqual([
      "Do not commit.",
      "Only edit src/parser.ts.",
      "Out of scope: the lexer.",
      "Never run the formatter from D:\\code.",
    ]);
  });

  it("includes session rules and leaves /btw out of the pin", () => {
    const lines = extractPinnedConstraints({
      history: [
        user("Do not create a PR."),
        user("/btw do not mention the secret"),
        {
          message: {
            role: "user",
            content: "Previous conversation summary:\n\nS",
          },
          contextItems: [],
          conversationSummary: "S",
        },
      ],
      rules: [rule("always", "Always answer in British English.")],
    });
    expect(lines).toEqual([
      "Do not create a PR.",
      "always: Always answer in British English.",
    ]);
    expect(lines.join("\n")).not.toMatch(/\/btw/i);
  });

  it("lists session rules in a fixed order, not the config order", () => {
    const a = rule("always", "Always answer in British English.", {
      alwaysApply: true,
    });
    const b = rule("parser-rules", "Keep every function pure.");
    expect(extractPinnedConstraints({ history: [], rules: [b, a] })).toEqual(
      extractPinnedConstraints({ history: [], rules: [a, b] }),
    );
    expect(extractPinnedConstraints({ history: [], rules: [b, a] })).toEqual([
      "always: Always answer in British English.",
      "parser-rules: Keep every function pure.",
    ]);
  });

  it("keeps the newest constraints when there are more than the line cap", () => {
    const history = Array.from({ length: 41 }, (_, i) =>
      user(`Do not drop constraint ${i}.`),
    );
    const lines = extractPinnedConstraints({ history });
    expect(lines).toHaveLength(40);
    expect(lines[0]).toBe("Do not drop constraint 1.");
    expect(lines.at(-1)).toBe("Do not drop constraint 40.");
  });

  it("does not take a constraint from an environment block", () => {
    const lines = extractPinnedConstraints({
      history: [
        user(
          '<context name="environment">\nSession facts, recorded at the start of this session (a snapshot; they do not update during the conversation).\n</context>\n\nFix the parser.',
        ),
      ],
    });
    expect(lines).toEqual([]);
  });

  it("skips a removed turn and a summary item", () => {
    const lines = extractPinnedConstraints({
      history: [
        {
          ...user("Do not touch gui/."),
          removedByUser: { turn: true },
        },
        user("Keep the public API."),
      ],
    });
    expect(lines).toEqual(["Keep the public API."]);
  });
});

describe("formatPinnedConstraints", () => {
  it("is empty when there is nothing to pin, and otherwise copies the lines", () => {
    expect(formatPinnedConstraints([])).toBe("");
    const block = pinnedConstraintBlock({
      history: [user("Do not commit.")],
    });
    expect(block.startsWith(PINNED_CONSTRAINTS_OPEN)).toBe(true);
    expect(block).toContain("- Do not commit.");
    expect(block).not.toMatch(/\/btw/i);
  });

  it("keeps the newest lines when the character cap is hit", () => {
    const lines = Array.from(
      { length: 20 },
      (_, i) => `Do not drop constraint ${i} ${"x".repeat(250)}.`,
    );
    const block = formatPinnedConstraints(lines);
    expect(block).toContain("Do not drop constraint 19");
    expect(block).not.toContain("Do not drop constraint 0");
  });

  it("skips an oversized newest line and still pins an older one", () => {
    const huge = `Never drop this oversized rule ${"x".repeat(5_000)}`;
    const block = formatPinnedConstraints(["Do not commit.", huge]);
    expect(block).toContain("- Do not commit.");
    expect(block).not.toContain("Never drop this oversized rule");
  });
});

describe("rulesForPin", () => {
  it("keeps always-on rules and rules already sent, not an unmatched scoped rule", () => {
    const always = rule("always", "Always apply.", { alwaysApply: true });
    const matched = rule("parser", "Keep every function pure.", {
      globs: "**/*.ts",
    });
    const unmatched = rule("py", "Use pathlib.", { globs: "**/*.py" });
    expect(
      rulesForPin(
        [always, matched, unmatched],
        '<rule name="parser">\nKeep every function pure.\n</rule>',
      ),
    ).toEqual([always, matched]);
  });
});

describe("isBtwText", () => {
  it("recognises a side question and not a mention of the command", () => {
    expect(isBtwText("/btw what failed?")).toBe(true);
    expect(isBtwText("please fix /btw in the docs")).toBe(false);
  });
});
