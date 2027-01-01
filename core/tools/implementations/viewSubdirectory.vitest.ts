import { describe, expect, it, vi } from "vitest";
import { ContinueError, ContinueErrorReason } from "../../util/errors";
import { viewSubdirectoryImpl } from "./viewSubdirectory";

vi.mock("../../util/generateRepoMap", () => ({
  default: vi.fn(),
}));

import generateRepoMap from "../../util/generateRepoMap";

describe("viewSubdirectoryImpl", () => {
  it("should throw DirectoryNotFound when resolveInputPath returns null", async () => {
    const mockExtras = {
      ide: {
        fileExists: vi.fn().mockResolvedValue(false),
        getWorkspaceDirs: vi.fn().mockResolvedValue(["file:///workspace"]),
      },
      llm: {},
    };

    // resolveInputPath will return null when path doesn't exist
    await expect(
      viewSubdirectoryImpl(
        { directory_path: "/non/existent/path" },
        mockExtras as any,
      ),
    ).rejects.toThrow(ContinueError);
  });

  it("should throw DirectoryNotFound when path exists in resolveInputPath but not on filesystem", async () => {
    const mockExtras = {
      ide: {
        fileExists: vi.fn().mockResolvedValue(false), // Path doesn't exist
        getWorkspaceDirs: vi.fn().mockResolvedValue(["file:///workspace"]),
      },
      llm: {},
    };

    // This test verifies the fix - even if resolveInputPath returns a valid object,
    // we still check if the path exists and throw if it doesn't
    try {
      await viewSubdirectoryImpl(
        { directory_path: "/some/absolute/path" },
        mockExtras as any,
      );
      expect.fail("Should have thrown DirectoryNotFound error");
    } catch (error) {
      expect(error).toBeInstanceOf(ContinueError);
      expect((error as ContinueError).reason).toBe(
        ContinueErrorReason.DirectoryNotFound,
      );
      expect((error as ContinueError).message).toContain(
        "does not exist or is not accessible",
      );
    }
  });

  it("a blank subdirectory map says the listing ran and found nothing", async () => {
    vi.mocked(generateRepoMap).mockResolvedValue("");
    const items = await viewSubdirectoryImpl(
      { directory_path: "/workspace/empty" },
      {
        ide: {
          fileExists: vi.fn().mockResolvedValue(true),
          getWorkspaceDirs: vi.fn().mockResolvedValue(["file:///workspace"]),
        },
        llm: {},
      } as any,
    );
    expect(items).toHaveLength(1);
    expect(items[0].content).toContain("view_subdirectory finished.");
    expect(items[0].content).toContain("The map is empty.");
    expect(items[0].content).toContain(
      "This is not an error: the listing ran.",
    );
    expect(items[0].content).not.toMatch(/try |refine/i);
  });
});
