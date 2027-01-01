import { expect, test, vi } from "vitest";
import { viewRepoMapImpl } from "./viewRepoMap";

vi.mock("../../util/generateRepoMap", () => ({
  default: vi.fn(),
}));

import generateRepoMap from "../../util/generateRepoMap";

test("a blank repo map says the listing ran and found nothing", async () => {
  vi.mocked(generateRepoMap).mockResolvedValue("  \n");
  const items = await viewRepoMapImpl({}, { llm: {}, ide: {} } as any);
  expect(items).toHaveLength(1);
  expect(items[0].content).toContain("view_repo_map finished.");
  expect(items[0].content).toContain("The map is empty.");
  expect(items[0].content).toContain("This is not an error: the listing ran.");
  expect(items[0].content).not.toMatch(/try |refine/i);
});

test("a repo map with files is returned as written", async () => {
  vi.mocked(generateRepoMap).mockResolvedValue("src/a.ts\n");
  const items = await viewRepoMapImpl({}, { llm: {}, ide: {} } as any);
  expect(items[0].content).toBe("src/a.ts\n");
});
