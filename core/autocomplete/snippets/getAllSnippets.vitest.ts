import { describe, expect, it } from "vitest";

import { ContextRetrievalService } from "../context/ContextRetrievalService";
import { HelperVars } from "../util/HelperVars";
import { getAllSnippets, getAllSnippetsWithoutRace } from "./getAllSnippets";

function hangingContext(): ContextRetrievalService {
  const hang = () => new Promise<never>(() => {});
  return {
    getRootPathSnippets: hang,
    getSnippetsFromImportDefinitions: hang,
    getStaticContextSnippets: hang,
  } as unknown as ContextRetrievalService;
}

const helper = {
  options: {
    onlyMyCode: true,
    useRecentlyEdited: false,
    useRecentlyOpened: false,
    experimental_enableStaticContextualization: false,
  },
  input: {
    filepath: "file:///tmp/a.ts",
    recentlyEditedRanges: [],
    recentlyVisitedRanges: [],
  },
  filepath: "file:///tmp/a.ts",
  fullPrefix: "",
  fullSuffix: "",
  lang: {},
} as unknown as HelperVars;

const ide = {
  getClipboardContent: async () => ({ text: "", copiedAt: new Date() }),
  getWorkspaceDirs: async () => [],
  readFile: async () => "",
} as any;

describe("getAllSnippets", () => {
  it("returns within the race timeout when context retrieval hangs", async () => {
    const started = Date.now();
    const payload = await getAllSnippets({
      helper,
      ide,
      getDefinitionsFromLsp: async () => [],
      contextRetrievalService: hangingContext(),
    });
    expect(Date.now() - started).toBeLessThan(500);
    expect(payload.rootPathSnippets).toEqual([]);
    expect(payload.importDefinitionSnippets).toEqual([]);
  });

  it("without a race, hanging context retrieval does not finish", async () => {
    let finished = false;
    void getAllSnippetsWithoutRace({
      helper,
      ide,
      getDefinitionsFromLsp: async () => [],
      contextRetrievalService: hangingContext(),
    }).then(() => {
      finished = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(finished).toBe(false);
  });
});
