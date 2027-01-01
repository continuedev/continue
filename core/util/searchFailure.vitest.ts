import { describe, expect, it } from "vitest";
import { isPatternError, searchFailureText } from "./searchFailure";

describe("isPatternError", () => {
  it("recognises ripgrep's own words for a bad pattern", () => {
    for (const m of [
      "Process exited with code 2: rg: regex parse error:",
      "error parsing regex near '(?<=a)'",
      "unclosed group",
      "look-around, including look-ahead and look-behind, is not supported",
      "backreferences are not supported",
      "unclosed character class",
      "repetition operator missing expression",
    ]) {
      expect(isPatternError(m)).toBe(true);
    }
  });
  it("does not blame the pattern for anything else", () => {
    for (const m of [
      "Process exited with code 2",
      "Process exited with code 2: rg: .continuousignore: No such file or directory (os error 2)",
      "Process exited with code 2: rg: ./x: Permission denied",
      "",
    ]) {
      expect(isPatternError(m)).toBe(false);
    }
  });
});

describe("searchFailureText", () => {
  it("gives the regex advice only for a pattern error", () => {
    const bad = searchFailureText(
      "a(",
      "a(",
      "Process exited with code 2: rg: regex parse error: unclosed group",
    );
    expect(bad).toContain("not a valid regex");
    expect(bad).toContain("Query: a(");
    expect(bad).toContain("unclosed group");
    expect(bad).not.toMatch(/try |refine|simpler literal|Escape literal/i);
  });
  it("says the pattern is probably fine for another error, with ripgrep's reason", () => {
    const other = searchFailureText(
      "exclusion|exclude_filter",
      "exclusion|exclude_filter",
      "Process exited with code 2: rg: .gitignore: No such file or directory",
    );
    expect(other).toContain("The search could not run");
    expect(other).toContain("probably fine");
    expect(other).toContain(".gitignore: No such file");
    expect(other).not.toContain("not a valid regex");
  });
  it("shows both queries when the tool changed it", () => {
    const t = searchFailureText("a.b(", "a\\.b\\(", "regex parse error");
    expect(t).toContain("Original query: a.b(");
    expect(t).toContain("Processed query: a\\.b\\(");
  });
});
