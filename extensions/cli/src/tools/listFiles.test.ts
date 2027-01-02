import * as fs from "fs";
import * as os from "os";
import * as path from "path";

import { NO_REWRITE } from "core/tools/emptySearch.js";
import { describe, expect, it } from "vitest";

import { listFilesTool } from "./listFiles.js";

describe("List on an empty directory", () => {
  it("says the listing ran and that a rewrite is not needed", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cn-list-"));
    try {
      const text = await listFilesTool.run({ dirpath: dir });
      expect(text).toContain(
        `List finished. Directory ${JSON.stringify(dir)} has no files or folders.`,
      );
      expect(text).toContain("This is not an error: the listing ran.");
      expect(text).toContain(NO_REWRITE);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
