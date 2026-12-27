// Modified in the "Continue非公式日本語版" fork (© Schwarzemona) - see FORK_CHANGES.md
import { expect, test } from "vitest";
import {
  GREP_SEARCH_TIMEOUT_MARKER,
  formatGrepSearchResults,
  hasGrepSearchTimeoutMarker,
  stripGrepSearchTimeoutMarker,
} from "./grepSearch";

// Sample grep output mimicking what comes from ripgrep with these params:
// ripgrep -i --no-ignore --hidden -l -m 100 --glob '!<security default>' ... -e <query> .
const sampleGrepOutput = `./program.cs
./test.kt
./test.php
./Calculator.java
./calculator_test/Calculator.java
./test.rb
./test.js
./test.py
./test.ts`;

test("formatGrepSearchResults keeps file paths from ripgrep -l output", () => {
  const result = formatGrepSearchResults(sampleGrepOutput);

  expect(result.numResults).toBe(9);
  expect(result.truncated).toBe(false);
  expect(result.formatted).toBe(sampleGrepOutput);
});

test("formatGrepSearchResults ignores non-path lines", () => {
  const input = `一致が見つかりませんでした。
./file1.ts
ignored content
--
./file2.ts
`;

  const result = formatGrepSearchResults(input);

  expect(result.numResults).toBe(2);
  expect(result.truncated).toBe(false);
  expect(result.formatted).toBe("./file1.ts\n./file2.ts");
});

test("formatGrepSearchResults handles empty input", () => {
  const result = formatGrepSearchResults("");

  expect(result.numResults).toBe(0);
  expect(result.truncated).toBe(false);
  expect(result.formatted).toBe("");
});

test("formatGrepSearchResults handles no-match messages", () => {
  const input =
    "一致が見つかりませんでした。secretsなどの機密ファイル・ディレクトリは検索対象に含まれません。";

  const result = formatGrepSearchResults(input);

  expect(result.numResults).toBe(0);
  expect(result.truncated).toBe(false);
  expect(result.formatted).toBe("");
});

test("formatGrepSearchResults keeps Windows path prefixes", () => {
  const input = "./file.ts\n.\\dir\\file.ts";

  const result = formatGrepSearchResults(input);

  expect(result.numResults).toBe(2);
  expect(result.formatted).toBe(input);
});

test("formatGrepSearchResults deduplicates file paths", () => {
  const input = `./file.ts
./file.ts
./file2.ts
./file.ts`;

  const result = formatGrepSearchResults(input);

  expect(result.numResults).toBe(2);
  expect(result.formatted).toBe("./file.ts\n./file2.ts");
});

test("formatGrepSearchResults truncates output when exceeding maxChars", () => {
  const maxChars = 20;
  const result = formatGrepSearchResults(sampleGrepOutput, maxChars);

  expect(result.numResults).toBe(9);
  expect(result.truncated).toBe(true);
  expect(result.formatted).toBe(sampleGrepOutput.substring(0, maxChars));
});

test("hasGrepSearchTimeoutMarker detects a timeout marker line", () => {
  const input = `./a.ts\n${GREP_SEARCH_TIMEOUT_MARKER}`;

  expect(hasGrepSearchTimeoutMarker(input)).toBe(true);
});

test("hasGrepSearchTimeoutMarker ignores the marker inside a file path", () => {
  const input = `./${GREP_SEARCH_TIMEOUT_MARKER}`;

  expect(hasGrepSearchTimeoutMarker(input)).toBe(false);
});

test("stripGrepSearchTimeoutMarker keeps ripgrep paths and removes marker", () => {
  const input = `./a.ts\n${GREP_SEARCH_TIMEOUT_MARKER}\n./b.ts`;

  expect(stripGrepSearchTimeoutMarker(input)).toBe("./a.ts\n./b.ts");
});
