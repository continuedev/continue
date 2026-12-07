import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { getLatestVersion, getVersion } from "../version.js";

import { UpdateService } from "./UpdateService.js";

const { getSetting } = vi.hoisted(() => ({ getSetting: vi.fn() }));

vi.mock("core/util/GlobalContext.js", () => ({
  GlobalContext: class {
    get = getSetting;
  },
}));
vi.mock("../version.js", () => ({
  getVersion: vi.fn(() => "1.0.0"),
  getLatestVersion: vi.fn(async () => null),
  compareVersions: vi.fn(() => "same"),
}));
vi.mock("./ServiceContainer.js", () => ({
  serviceContainer: { set: vi.fn() },
}));

describe("automatic version checks", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("NODE_ENV", "production");
    getSetting.mockReturnValue(undefined);
    vi.mocked(getVersion).mockReturnValue("1.0.0");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("does not check when automatic updates are disabled", async () => {
    getSetting.mockReturnValue(false);
    const service = new UpdateService();
    await service.initialize(false);
    expect(service.getState().autoUpdate).toBe(false);
    expect(getLatestVersion).not.toHaveBeenCalled();
  });

  it("does not check in headless mode", async () => {
    await new UpdateService().initialize(true);
    expect(getLatestVersion).not.toHaveBeenCalled();
  });

  it("does not check in development builds", async () => {
    vi.mocked(getVersion).mockReturnValue("0.0.0-dev");
    await new UpdateService().initialize(false);
    expect(getLatestVersion).not.toHaveBeenCalled();
  });

  it("checks by default in interactive mode", async () => {
    await new UpdateService().initialize(false);
    expect(getLatestVersion).toHaveBeenCalledOnce();
  });
});
