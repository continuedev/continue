import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./util/logger.js", () => ({
  logger: { debug: vi.fn(), info: vi.fn() },
}));

describe("version checks", () => {
  const fetchMock = vi.fn<typeof fetch>();

  beforeEach(() => {
    vi.resetModules();
    fetchMock.mockReset();
    fetchMock.mockResolvedValue(Response.json({ version: "1.2.3" }));
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("does not make a request when the module is imported", async () => {
    await import("./version.js");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("requests the latest version without a machine identifier and caches it", async () => {
    const { getLatestVersion } = await import("./version.js");
    const signal = new AbortController().signal;

    expect(await getLatestVersion(signal)).toBe("1.2.3");
    expect(await getLatestVersion()).toBe("1.2.3");
    expect(fetchMock).toHaveBeenCalledExactlyOnceWith(
      "https://api.continue.dev/cn/info",
      { signal },
    );
  });

  it("returns null when the request fails", async () => {
    fetchMock.mockRejectedValue(new Error("offline"));
    const { getLatestVersion } = await import("./version.js");
    expect(await getLatestVersion()).toBeNull();
  });
});
