import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ToolExtras } from "../..";
import { secretCases } from "../../util/secretScan/fixtures";
import { fetchUrlContentImpl } from "./fetchUrlContent";

let dir: string;
vi.mock("../../util/paths", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../util/paths")>();
  return { ...real, getContinueGlobalPath: () => dir };
});

const [key, other] = [
  secretCases().find((c) => c.ruleId === "github-pat")!.value,
  secretCases().find((c) => c.ruleId === "aws-access-key-id")!.value,
];
// A second key of the first one's kind
const sameKind = secretCases(2).find((c) => c.ruleId === "github-pat")!.value;
const start = "http://93.184.216.34/page";

function redirectingTo(location: string) {
  return vi.fn(async (url: unknown) =>
    String(url).startsWith("http://")
      ? new Response("", { status: 301, headers: { location } })
      : new Response("page body", {
          headers: { "content-type": "text/plain" },
        }),
  );
}

async function fetched(url: string, location: string) {
  const fetch = redirectingTo(location);
  const [item] = await fetchUrlContentImpl({ url }, {
    fetch,
    ide: {},
    allowSecretQueries: true,
    tool: { function: { name: "fetch_url_content" } },
  } as unknown as ToolExtras);
  return { fetch, item };
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "web-secret-redirect-"));
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("a redirect with protect-web-queries off", () => {
  it("is followed when it keeps the secret the start URL was sent with", async () => {
    const { fetch, item } = await fetched(
      `${start}?token=${key}`,
      `https://93.184.216.34/page/?token=${key}`,
    );
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(item.status).toBe("ok");
    expect(item.content).toContain("page body");
  });

  it("is still refused when the server adds a secret the start URL did not have", async () => {
    for (const url of [start, `${start}?token=${key}`]) {
      const { fetch, item } = await fetched(
        url,
        `https://93.184.216.34/page?id=${other}`,
      );
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(item.content).toContain("Refused to follow a redirect");
    }
  });

  it("is refused when the server swaps in another secret of the same kind", async () => {
    expect(sameKind).not.toBe(key);
    for (const location of [
      `https://93.184.216.34/other?token=${sameKind}`,
      `https://93.184.216.34/page?token=${key}&also=${sameKind}`,
      `https://${sameKind}.example.com/page?token=${key}`,
    ]) {
      const { fetch, item } = await fetched(`${start}?token=${key}`, location);
      expect(fetch, location).toHaveBeenCalledTimes(1);
      expect(item.content, location).toContain("Refused to follow a redirect");
      expect(item.content, location).not.toContain(sameKind);
    }
  });

  it("is refused when the server adds an upper-case-only key in the host name", async () => {
    // Joined here so no key-shaped literal sits in the source
    const keyId = ["AKIA", "Q3EGUL7Z", "5XK2MNOP"].join("");
    for (const host of [keyId, keyId.toLowerCase()]) {
      const location = `https://${host}.example.com/page?token=${key}`;
      const { fetch, item } = await fetched(`${start}?token=${key}`, location);
      expect(fetch, host).toHaveBeenCalledTimes(1);
      expect(item.content, host).toContain("Refused to follow a redirect");
      expect(item.content, host).toContain("aws-access-key");
    }
  });

  it("is followed when the kept secret is percent-encoded or moves to the path", async () => {
    const encoded = encodeURIComponent(key).replace("_", "%5F");
    for (const location of [
      `https://93.184.216.34/page?token=${encoded}`,
      `https://93.184.216.34/${key}/page`,
    ]) {
      const { fetch, item } = await fetched(`${start}?token=${key}`, location);
      expect(fetch, location).toHaveBeenCalledTimes(2);
      expect(item.status, location).toBe("ok");
    }
  });
});
