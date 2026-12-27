import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { getUrlContextItems } from "../../context/providers/URLContextProvider";
import { setHostResolver } from "../../util/networkAddress";
import { fetchUrlContentImpl, spotlightItems } from "./fetchUrlContent";
import { resetWebConfigForTests } from "../../util/webConfig";

// What is under test here is the text itself, so the untrusted markers
// (on by default; fetchUrlContent.spotlight.vitest.ts) are off
const configDir = fs.mkdtempSync(path.join(os.tmpdir(), "web-unmarked-"));
beforeAll(() => {
  const file = path.join(configDir, "config.yaml");
  fs.writeFileSync(file, "web:\n  spotlight: false\n");
  resetWebConfigForTests(file);
});
afterAll(() => {
  resetWebConfigForTests();
  fs.rmSync(configDir, { recursive: true, force: true });
});

vi.mock("../../util/fetchFavicon", () => ({
  fetchFavicon: vi.fn(async () => undefined),
}));

afterEach(() => setHostResolver(undefined));

const html = `<html><head><title>Guide</title></head><body><article>
<h1>Guide</h1>
<p>${"This guide explains how the service works in some detail. ".repeat(12)}</p>
<p>See <a href="/api">the API</a> and <a href="https://other.test/x">other</a>.</p>
</article></body></html>`;

const respond = () =>
  new Response(html, { status: 200, headers: { "content-type": "text/html" } });

describe("fetch_url_content link list (WB9)", () => {
  it("lists the page's links after its text", async () => {
    setHostResolver(async () => ["93.184.215.14"]);
    const items = await fetchUrlContentImpl(
      { url: "https://docs.example.com/guide" },
      { fetch: vi.fn(async () => respond()) } as any,
    );
    expect(items.map((i) => i.name)).toEqual(["Guide", "Links on this page"]);
    expect(items[1].content).toContain("<https://docs.example.com/api>");
    expect(items[1].content).toContain("<https://other.test/x>");
    expect(items[1].content).toContain("the page's own words");
    expect(items[1].status).toBe("ok");
  });

  it("is not added to what a person's own @url reads", async () => {
    setHostResolver(async () => ["93.184.215.14"]);
    const items = await getUrlContextItems(
      "https://docs.example.com/guide",
      vi.fn(async () => respond()) as any,
    );
    expect(items.map((i) => i.name)).toEqual(["Guide"]);
  });

  it("goes between the untrusted markers with the page", () => {
    const wrapped = spotlightItems(
      [
        { name: "Guide", description: "https://a.test/", content: "text" },
        {
          name: "Links on this page",
          description: "https://a.test/",
          content: "1 link on the page: ...\n- <https://b.test/>",
        },
      ],
      "https://a.test/",
    );
    expect(wrapped[1].content).toMatch(/<<untrusted-[0-9a-f]{32} source=/);
    expect(wrapped[1].content).toContain("<https://b.test/>");
  });
});
