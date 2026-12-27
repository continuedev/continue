import { builtinForPreset } from "core/tools/permissions/safetyDegrees.js";
import { beforeEach, describe, expect, it, vi } from "vitest";

const builtin = vi.fn<() => Record<string, boolean>>();
vi.mock("../permissions/policyLevels.js", () => ({
  approvalExtras: () => ({ builtin: builtin() }),
}));
const mode = vi.fn(() => "normal");
vi.mock("../services/index.js", () => ({
  services: { toolPermissions: { getCurrentMode: () => mode() } },
}));

import { secretQueriesAllowed } from "./workspaceBoundary.js";

describe("secretQueriesAllowed", () => {
  beforeEach(() => {
    builtin.mockReturnValue({});
    mode.mockReturnValue("normal");
  });

  it("is true when this run has the check off", () => {
    builtin.mockReturnValue(builtinForPreset("idgaf") as never);
    expect(secretQueriesAllowed()).toBe(true);
  });

  it("leaves it to permissions.yaml otherwise", () => {
    expect(secretQueriesAllowed()).toBeUndefined();
    builtin.mockReturnValue({ "protect-web-queries": true });
    expect(secretQueriesAllowed()).toBeUndefined();
  });

  it("leaves it to permissions.yaml when the mode cannot be read", () => {
    mode.mockImplementation(() => {
      throw new Error("no permission service");
    });
    expect(secretQueriesAllowed()).toBeUndefined();
  });
});
