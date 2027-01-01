import { describe, expect, test } from "vitest";
import { ContinueError, ContinueErrorReason } from "../../util/errors";
import { fileGlobSearchImpl } from "./globSearch";
import { grepResultsAreEmptySuccess, grepSearchImpl } from "./grepSearch";

const NO_MATCHES =
  "No matches found. Build, secrets, etc. dirs and files are not included.";

describe("grepResultsAreEmptySuccess", () => {
  test("blank stdout is a finished search with no matches", () => {
    expect(grepResultsAreEmptySuccess("")).toBe(true);
    expect(grepResultsAreEmptySuccess("  \n")).toBe(true);
  });

  test("the VS Code no-matches sentence is a finished search", () => {
    expect(grepResultsAreEmptySuccess(NO_MATCHES)).toBe(true);
    expect(grepResultsAreEmptySuccess(`${NO_MATCHES}\n${NO_MATCHES}`)).toBe(
      true,
    );
  });

  test("JetBrains error text is not an empty success", () => {
    expect(
      grepResultsAreEmptySuccess("Error: Unable to execute ripgrep command."),
    ).toBe(false);
  });
});

describe("grepSearchImpl", () => {
  test("hits from one folder are not mixed with another folder's no-matches sentence", async () => {
    const ide = {
      getSearchResults: async () => `./src/a.ts\n  1: hit\n${NO_MATCHES}`,
    } as any;
    const items = await grepSearchImpl({ query: "hit" }, { ide } as any);
    expect(items[0].content).toContain("./src/a.ts");
    expect(items[0].content).not.toContain("No matches found.");
  });

  test("the VS Code no-matches sentence stays an empty success", async () => {
    const ide = { getSearchResults: async () => NO_MATCHES } as any;
    const items = await grepSearchImpl({ query: "missing" }, { ide } as any);
    expect(items).toHaveLength(1);
    expect(items[0].content).toContain("No matches.");
    expect(items[0].content).toContain("This is not an error: the search ran.");
    expect(items[0].content).not.toMatch(/try |refine/i);
  });

  test("JetBrains error text reaches the model as a search error", async () => {
    const ide = {
      getSearchResults: async () => "Error: Unable to execute ripgrep command.",
    } as any;
    await expect(
      grepSearchImpl({ query: "hit" }, { ide } as any),
    ).rejects.toSatisfy((error: unknown) => {
      expect(error).toBeInstanceOf(ContinueError);
      expect((error as ContinueError).reason).toBe(
        ContinueErrorReason.SearchExecutionFailed,
      );
      expect((error as ContinueError).message).toContain(
        "Unable to execute ripgrep command",
      );
      return true;
    });
  });

  test("a ripgrep exit 2 is a search error and does not coach a rewrite", async () => {
    const ide = {
      getSearchResults: async () => {
        throw new Error(
          "Process exited with code 2: rg: regex parse error: unclosed group",
        );
      },
    } as any;
    const items = await grepSearchImpl({ query: "a(" }, { ide } as any);
    expect(items).toHaveLength(1);
    expect(items[0].name).toBe("Search error");
    expect(items[0].content).toContain("The search failed");
    expect(items[0].content).toContain("unclosed group");
    expect(items[0].content).not.toMatch(
      /try |refine|simpler literal|Escape literal/i,
    );
  });

  test("a thrown getSearchResults failure is a search error", async () => {
    const ide = {
      getSearchResults: async () => {
        throw new Error("Process exited with code 127");
      },
    } as any;
    await expect(
      grepSearchImpl({ query: "hit" }, { ide } as any),
    ).rejects.toMatchObject({
      reason: ContinueErrorReason.SearchExecutionFailed,
      message: "Process exited with code 127",
    });
  });
});

describe("fileGlobSearchImpl", () => {
  test("a glob failure returned as error text is not an empty success", async () => {
    const ide = {
      getFileResults: async () => "Error: Unable to execute ripgrep command.",
    } as any;
    await expect(
      fileGlobSearchImpl({ pattern: "*.ts" }, { ide } as any),
    ).rejects.toMatchObject({
      reason: ContinueErrorReason.SearchExecutionFailed,
    });
  });

  test("the VS Code no-matches sentence is not treated as a filename", async () => {
    const ide = {
      getFileResults: async () => [
        "No matches found. Build, secrets, etc. dirs and files are not included.",
      ],
    } as any;
    const items = await fileGlobSearchImpl({ pattern: "**/*.dvcf" }, {
      ide,
    } as any);
    expect(items).toHaveLength(1);
    expect(items[0].content).toContain("No files matched.");
    expect(items[0].content).not.toContain("No matches found.");
  });
});
