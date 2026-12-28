import { describe, expect, it } from "vitest";
import { thinkingPreview } from "./thinkingPreview";

describe("thinkingPreview", () => {
  it("keeps short thinking whole, on one line", () => {
    expect(thinkingPreview("Reading the\n\nparser first")).toBe(
      "Reading the parser first",
    );
  });

  it("drops markdown marks and code blocks", () => {
    expect(
      thinkingPreview("**Plan**: read `parse()`\n```ts\nconst x = 1;\n```\n"),
    ).toBe("Plan: read parse()");
    expect(thinkingPreview("See [the docs](https://example.com)")).toBe(
      "See the docs",
    );
  });

  it("cuts long thinking at a word, with an ellipsis", () => {
    const preview = thinkingPreview(
      "The user wants the parser to accept trailing commas, so first I will read",
      40,
    );
    expect(preview).toBe("The user wants the parser to accept…");
    expect(preview.length).toBeLessThanOrEqual(41);
  });

  it("is empty for empty thinking", () => {
    expect(thinkingPreview("  \n ")).toBe("");
  });
});
