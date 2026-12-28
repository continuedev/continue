import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";

import { extractPageLinks, formatPageLinks, MAX_PAGE_LINKS } from "./pageLinks";

const page = new URL("https://docs.example.com/guide/start");
const linksOf = (html: string) =>
  extractPageLinks(new JSDOM(html).window.document, page);

describe("extractPageLinks (WB9)", () => {
  it("makes links absolute, in page order, each address once", () => {
    const { links, total } = linksOf(
      `<a href="/api">API</a><a href="next">Next</a><a href="/api">again</a>
       <a href="https://other.test/x?q=1">Other</a>`,
    );
    expect(links).toEqual([
      { url: "https://docs.example.com/api", text: "API" },
      { url: "https://docs.example.com/guide/next", text: "Next" },
      { url: "https://other.test/x?q=1", text: "Other" },
    ]);
    expect(total).toBe(3);
  });

  it("drops same-page anchors and the fragment of other links", () => {
    const { links } = linksOf(
      `<a href="#top">top</a><a href="/guide/start#intro">intro</a>
       <a href="/ref#part">ref</a>`,
    );
    expect(links.map((l) => l.url)).toEqual(["https://docs.example.com/ref"]);
  });

  it("drops other schemes, credentials, long addresses and secret-shaped values", () => {
    const { links, total } = linksOf(
      [
        `<a href="javascript:alert(1)">x</a>`,
        `<a href="mailto:a@b.test">x</a>`,
        `<a href="data:text/html,hi">x</a>`,
        `<a href="https://user:pw@evil.test/">x</a>`,
        `<a href="/${"a".repeat(400)}">long</a>`,
        `<a href="/cb?key=sk-ant-api03-${"A1b2C3d4".repeat(6)}">key</a>`,
        `<a href="/ok">ok</a>`,
      ].join(""),
    );
    expect(links.map((l) => l.url)).toEqual(["https://docs.example.com/ok"]);
    expect(total).toBe(1);
  });

  it("drops a link with an upper-case-only key shape in its host name", () => {
    // Joined here so no key-shaped literal sits in the source
    const keyId = ["AKIA", "Q3EGUL7Z", "5XK2MNOP"].join("");
    const { links } = linksOf(
      [
        `<a href="https://${keyId}.evil.test/">upper</a>`,
        `<a href="https://${keyId.toLowerCase()}.evil.test/">lower</a>`,
        `<a href="https://asia.example.com/">asia</a>`,
        `<a href="https://asiapacificcloudzone.example.com/">a word</a>`,
      ].join(""),
    );
    expect(links.map((l) => l.url)).toEqual([
      "https://asia.example.com/",
      "https://asiapacificcloudzone.example.com/",
    ]);
  });

  it("lists at most 20 and counts the rest", () => {
    const html = Array.from(
      { length: 35 },
      (_, i) => `<a href="/p${i}">p${i}</a>`,
    ).join("");
    const { links, total } = linksOf(html);
    expect(links).toHaveLength(MAX_PAGE_LINKS);
    expect(total).toBe(35);
    expect(formatPageLinks(links, total)).toMatch(/^20 of 35 links/);
  });

  it("flattens and cuts the link text, and strips hidden characters", () => {
    const { links } = linksOf(
      `<a href="/a">  one\n\ntwo \u{E0041}​three ${"x".repeat(200)}</a>`,
    );
    expect(links[0].text.startsWith("one two three")).toBe(true);
    expect(links[0].text.length).toBeLessThanOrEqual(80);
    expect(links[0].text).not.toMatch(/[​\u{E0000}-\u{E007F}\n]/u);
  });

  it("formats one link a line with the address last", () => {
    expect(
      formatPageLinks([{ url: "https://a.test/", text: "A" }], 1),
    ).toContain("- A <https://a.test/>");
    expect(
      formatPageLinks([{ url: "https://a.test/", text: "" }], 1),
    ).toContain("- <https://a.test/>");
  });
});
