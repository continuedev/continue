import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from "@jest/globals";

import type { IDE, ILLM } from "..";

jest.unstable_mockModule("../indexing/CodeSnippetsIndex", () => ({
  CodeSnippetsCodebaseIndex: { getPathsAndSignatures: jest.fn() },
}));
jest.unstable_mockModule("../indexing/walkDir", () => ({
  walkDirs: jest.fn(),
}));
jest.unstable_mockModule("../llm/countTokens", () => ({
  pruneLinesFromTop: jest.fn(() => {
    throw new Error("These fixtures must fit without pruning");
  }),
}));
jest.unstable_mockModule("./paths", () => ({ getRepoMapFilePath: jest.fn() }));
jest.unstable_mockModule("./uri", () => ({
  findUriInDirs: (uri: string) => ({
    relativePathOrBasename: uri.slice("file:///workspace/".length),
  }),
}));

const { CodeSnippetsCodebaseIndex } = await import(
  "../indexing/CodeSnippetsIndex"
);
const { walkDirs } = await import("../indexing/walkDir");
const { default: generateRepoMap } = await import("./generateRepoMap");
const { getRepoMapFilePath } = await import("./paths");

describe("generateRepoMap signature filtering", () => {
  let directory: string;

  beforeEach(() => {
    jest.clearAllMocks();
    directory = fs.mkdtempSync(path.join(os.tmpdir(), "continue-repo-map-"));
    jest
      .mocked(getRepoMapFilePath)
      .mockReturnValue(path.join(directory, "repo-map.txt"));
  });

  afterEach(() => {
    fs.rmSync(directory, { recursive: true, force: true });
  });

  async function generate(
    signatures: string[],
    fileContent: string,
    includeSignatures = true,
  ) {
    const uri = "file:///workspace/example.rs";
    jest.mocked(walkDirs).mockResolvedValue([uri]);
    jest
      .mocked(CodeSnippetsCodebaseIndex.getPathsAndSignatures)
      .mockResolvedValue({
        groupedByUri: { [uri]: signatures },
        hasMoreSnippets: false,
        hasMoreUris: false,
      });
    const ide = {
      getWorkspaceDirs: jest
        .fn<IDE["getWorkspaceDirs"]>()
        .mockResolvedValue(["file:///workspace/"]),
      readFile: jest.fn<IDE["readFile"]>().mockResolvedValue(fileContent),
    } as Pick<IDE, "getWorkspaceDirs" | "readFile">;
    const llm = {
      contextLength: 100_000,
      model: "gpt-4",
      countTokens: (content: string) => content.length,
    } as Pick<ILLM, "contextLength" | "model" | "countTokens">;
    return generateRepoMap(llm as ILLM, ide as IDE, {
      includeSignatures,
      outputRelativeUriPaths: true,
    });
  }

  it("renders retained signatures without the whole-file entry or dangling separators", async () => {
    const fileContent = "fn first() { work(); }\nfn second() { other(); }";
    const result = await generate(
      ["fn first()", fileContent, "fn second()"],
      fileContent,
    );
    expect(result).toContain(
      "example.rs:\n\tfn first()\n\t...\n\tfn second()\n\n",
    );
    expect(result).not.toContain("work()");
    expect(result.match(/example\.rs/g)).toHaveLength(1);
  });

  it("keeps only the filename when every signature equals the trimmed file", async () => {
    const fileContent = "struct Example { value: i32 }";
    const result = await generate([`\n ${fileContent} \n`], fileContent);
    expect(result).toContain("\n\nexample.rs");
    expect(result).not.toContain("struct Example");
    expect(result).not.toContain("example.rs:");
    expect(result).not.toContain("undefined");
    expect(result.match(/example\.rs/g)).toHaveLength(1);
  });

  it("retains an unchanged compact signature map", async () => {
    const result = await generate(
      ["fn first()", "fn second()"],
      "fn first() { work(); }\nfn second() { other(); }",
    );
    expect(result).toContain(
      "example.rs:\n\tfn first()\n\t...\n\tfn second()\n\n",
    );
  });

  it("preserves filename-only mode without querying signatures or file contents", async () => {
    const result = await generate(["fn first()"], "fn first() {}", false);
    expect(result).toContain("example.rs");
    expect(result).not.toContain("fn first()");
    expect(
      CodeSnippetsCodebaseIndex.getPathsAndSignatures,
    ).not.toHaveBeenCalled();
  });
});
