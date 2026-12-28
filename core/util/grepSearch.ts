// Modified in the "Continue非公式日本語版" fork (© Schwarzemona) - see FORK_CHANGES.md
/*
  Formats the output of a grep search to reduce unnecessary lines, etc
  Assumes a command with these params
    ripgrep -i -l --glob '!<security default>' ... -e <query> .

  検索経路の除外は core の defaultSearchIgnoreGlobs（セキュリティ既定）のみ。
  .gitignore 尊重と隠しファイルスキップは ripgrep の既定に委ねており、
  索引専用の ADDITIONAL_INDEXING_IGNORE_* は検索では使わない。

  Also can truncate the output to a specified number of characters
*/
export function formatGrepSearchResults(
  results: string,
  maxChars?: number,
): {
  formatted: string;
  numResults: number;
  truncated: boolean;
} {
  const keepLines: string[] = [];
  const seen = new Set<string>();

  for (const line of results.split(/\r?\n/)) {
    if (!line.startsWith("./") && !line.startsWith(".\\")) {
      continue;
    }

    if (seen.has(line)) {
      continue;
    }

    seen.add(line);
    keepLines.push(line);
  }

  const numResults = keepLines.length;
  const formatted = keepLines.join("\n");

  if (maxChars && formatted.length > maxChars) {
    return {
      formatted: formatted.substring(0, maxChars),
      numResults,
      truncated: true,
    };
  } else {
    return {
      formatted,
      numResults,
      truncated: false,
    };
  }
}
