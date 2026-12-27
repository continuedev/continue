import { secretCases } from "core/util/secretScan/fixtures.js";
import { beforeEach, describe, expect, it, vi } from "vitest";

const calls: string[] = [];

vi.mock("@continuedev/fetch", async (importActual) => {
  const actual = await importActual<typeof import("@continuedev/fetch")>();
  return {
    ...actual,
    fetchwithRequestOptions: vi.fn(async (url: any) => {
      calls.push(String(url));
      return new Response("page body", {
        headers: { "content-type": "text/plain" },
      });
    }),
  };
});

vi.mock("../services/index.js", async (importActual) => {
  const actual = await importActual<typeof import("../services/index.js")>();
  return {
    ...actual,
    getServiceSync: vi.fn(() => ({ value: { config: null } })),
  };
});

const allowed = vi.fn<() => boolean | undefined>(() => undefined);
vi.mock("./workspaceBoundary.js", () => ({
  secretQueriesAllowed: () => allowed(),
}));

import { fetchTool } from "./fetch.js";

const key = secretCases().find((c) => c.ruleId === "github-pat")!.value;
const url = `http://93.184.216.34/page?token=${key}`;

describe("CLI Fetch and secrets in the URL", () => {
  beforeEach(() => {
    calls.length = 0;
    allowed.mockReturnValue(undefined);
  });

  it("does not send a URL with a secret in its query string", async () => {
    const out = await fetchTool.run({ url });
    expect(calls).toEqual([]);
    expect(out).toContain("given to Fetch");
    expect(out).toContain("github-token");
    expect(out).toContain("Remove the credential");
    expect(out).not.toContain(key);
  });

  it("sends a URL without one", async () => {
    const out = await fetchTool.run({
      url: "http://93.184.216.34/page?q=docs",
    });
    expect(out).toContain("page body");
    expect(calls).toHaveLength(1);
  });

  it("sends it when the switch is off for this run", async () => {
    allowed.mockReturnValue(true);
    const out = await fetchTool.run({ url });
    expect(out).toContain("page body");
    expect(calls).toHaveLength(1);
  });
});
