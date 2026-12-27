import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { resetWebConfigForTests } from "../util/webConfig";
import { finalToBrowserConfig } from "./load";

describe("what the webview is told of the `web:` settings", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "web-level-"));

  afterEach(() => {
    resetWebConfigForTests();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("carries the deprecated web.policy, which can set Web's level", async () => {
    const file = path.join(dir, "config.yaml");
    fs.writeFileSync(file, "web:\n  policy: idgaf\n");
    resetWebConfigForTests(file);
    const sent = await finalToBrowserConfig(
      {
        tools: [],
        mcpServerStatuses: [],
        modelsByRole: {},
        selectedModelByRole: {},
      } as never,
      {} as never,
    );
    expect(sent.webLevel).toEqual({ policyAlias: "idgaf" });
  });
});
