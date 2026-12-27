// File name: markdownPipeline.test.tsx
// © 2026 Schwarzemona All rights reserved.
import { renderToStaticMarkup } from "react-dom/server";
import Markdown from "react-markdown";
import rehypeKatex from "rehype-katex";
import remarkMath from "remark-math";
import { vi } from "vitest";
import { annotateCodeNodes } from "./markdownPlugins";
import { remarkTables } from "./utils/remarkTables";

test("StyledMarkdownPreview markdown pipeline renders KaTeX style objects without crashing (React 19)", () => {
  const source = [
    "inline $x^2 + y_1 = \\sqrt{2}$ math and display:",
    "",
    "$$",
    "\\int_0^1 x\\,dx",
    "$$",
    "",
    "| Fruit | Color |",
    "|-------|-------|",
    "| Apple | Red   |",
    "",
    "```python",
    "print('hi')",
    "```",
    "",
    "raw <b>html</b> should be dropped (skipHtml)",
  ].join("\n");

  const html = renderToStaticMarkup(
    <Markdown
      remarkPlugins={[
        remarkTables,
        [remarkMath, { singleDollarTextMath: true }],
        annotateCodeNodes,
      ]}
      rehypePlugins={[rehypeKatex]}
      skipHtml
    >
      {source}
    </Markdown>,
  );

  // React 19 throws "The `style` prop expects a mapping..." if style reaches
  // the renderer as a raw string. Reaching this point proves conversion works.
  expect(html).toContain('class="katex"');
  expect(html).toMatch(/style="[^"]+"/);
  expect(html).toContain("<table");
  expect(html).toContain("<code");
  expect(html).not.toContain("<b>html</b>");
});

test("StyledMarkdownPreview markdown pipeline handles empty source without crashing", () => {
  const renderEmpty = () =>
    renderToStaticMarkup(
      <Markdown
        remarkPlugins={[
          remarkTables,
          [remarkMath, { singleDollarTextMath: true }],
          annotateCodeNodes,
        ]}
        rehypePlugins={[rehypeKatex]}
        skipHtml
      >
        {""}
      </Markdown>,
    );
  expect(renderEmpty).not.toThrow();
  expect(renderEmpty()).toBe("");
});

/*
  分離行のコロンが末尾(`---:` `:---:`)の場合、旧regexはコロンの後のスペースを
  消費できずテーブル全体がテキスト扱いになっていた。揃えが style へ反映される
  ことまで併せて確認する。
*/
test("StyledMarkdownPreview renders aligned markdown tables as tables", () => {
  const source = [
    "| 右寄せ | 中央寄せ | 左寄せ |",
    "| ---: | :---: | :--- |",
    "| 1 | 2026 | npm test |",
    "| 1,024 | 中 | npm run lint |",
  ].join("\n");

  const html = renderToStaticMarkup(
    <Markdown
      remarkPlugins={[
        remarkTables,
        [remarkMath, { singleDollarTextMath: true }],
        annotateCodeNodes,
      ]}
      rehypePlugins={[rehypeKatex]}
      skipHtml
    >
      {source}
    </Markdown>,
  );

  expect(html).toContain('<table class="markdown-table">');
  expect(html).toContain('<th style="text-align:right">右寄せ</th>');
  expect(html).toContain('<th style="text-align:center">中央寄せ</th>');
  expect(html).toContain('<th style="text-align:left">左寄せ</th>');
  expect(html).toContain('<td style="text-align:right">1,024</td>');
  // テーブルが未解析のままテキストとして出力されていないこと
  expect(html).not.toContain("| ---: |");
});

/*
  段ごとの console.log はストリーミング描画でトークン単位に大量発生するため、
  正常系ではログを出さない。解析失敗時の console.error だけを許容する。
*/
test("remarkTables logs nothing while rendering tables", () => {
  const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});

  const source = [
    "前置の段落",
    "",
    "| A | B |",
    "| --- | --- |",
    "| 1 | 2 |",
    "",
    "| 右寄せ | 中央寄せ |",
    "| ---: | :---: |",
    "| 1 | 2 |",
  ].join("\n");

  const html = renderToStaticMarkup(
    <Markdown
      remarkPlugins={[
        remarkTables,
        [remarkMath, { singleDollarTextMath: true }],
        annotateCodeNodes,
      ]}
      rehypePlugins={[rehypeKatex]}
      skipHtml
    >
      {source}
    </Markdown>,
  );

  expect(html.match(/<table/g)?.length).toBe(2);
  expect(logSpy).not.toHaveBeenCalled();
  logSpy.mockRestore();
});
