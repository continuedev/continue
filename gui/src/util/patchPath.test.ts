import type { IDE } from "core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { patchPath } from "./patchPath";

function ide(gitRoot: string, workspace: string) {
  return {
    getWorkspaceDirs: async () => [workspace],
    getGitRootPath: async () => gitRoot,
    fileExists: async () => true,
  } as unknown as IDE;
}

// JetBrains answers getGitRootPath with what git prints, a plain path, and
// names an open file "file://C:/..." on Windows
describe("patchPath with JetBrains' paths", () => {
  afterEach(() => vi.restoreAllMocks());

  it("names the file in its repository on macOS and Linux", async () => {
    const path = await patchPath(
      ide("/home/u/my repo", "file:///home/u/my%20repo/web"),
      { fileUri: "file:///home/u/my%20repo/web/src/a.ts" },
    );
    expect(path).toBe("web/src/a.ts");
  });

  it.each([
    "file:///C:/src/mono/web/src/a.ts",
    "file://C:/src/mono/web/src/a.ts",
  ])("names %s in its repository on Windows", async (fileUri) => {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Windows");
    const path = await patchPath(
      ide("C:/src/mono", "file:///C:/src/mono/web"),
      { fileUri },
    );
    expect(path).toBe("web/src/a.ts");
  });

  it("reads a repository on a network share", async () => {
    const path = await patchPath(
      ide("//server/share/mono", "file://server/share/mono/web"),
      { fileUri: "file://server/share/mono/web/src/a.ts" },
    );
    expect(path).toBe("web/src/a.ts");
  });
});
