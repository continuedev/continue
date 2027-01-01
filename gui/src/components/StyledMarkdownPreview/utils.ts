import { RangeInFileWithContents, SymbolWithRange } from "core";

const terminalLanguages = [
  "bash",
  "sh",
  "shell",
  "shell-session",
  "shellsession",
  "zsh",
  "fish",
  "console",
  "terminal",
  "powershell",
  "pwsh",
  "ps1",
  "ps",
  "cmd",
  "bat",
  "batch",
];

const HLJS_LANGUAGE_CLASSNAME_PREFIX = "language-";

function classNameTokens(className: unknown): string[] {
  if (!className) {
    return [];
  }
  if (Array.isArray(className)) {
    return className.flatMap((part) => classNameTokens(part));
  }
  if (typeof className !== "string") {
    return [];
  }
  return className.split(/\s+/).filter(Boolean);
}

/**
 * The fence language from a highlight.js class list. The token after
 * `language-` is kept whole, so `language-shell-session` stays
 * `shell-session` rather than being cut at the first hyphen.
 */
export function getLanguageFromClassName(className: unknown): string | null {
  const token = classNameTokens(className).find((word) =>
    word.startsWith(HLJS_LANGUAGE_CLASSNAME_PREFIX),
  );
  if (!token) {
    return null;
  }
  const language = token.slice(HLJS_LANGUAGE_CLASSNAME_PREFIX.length);
  return language || null;
}

const commonTerminalCommands = [
  "npm",
  "pnpm",
  "yarn",
  "bun",
  "deno",
  "npx",
  "cd",
  "ls",
  "pwd",
  "pip",
  "python",
  "node",
  "git",
  "curl",
  "wget",
  "rbenv",
  "gem",
  "ruby",
  "bundle",
  "Get-",
  "Set-",
  "Write-",
  "Start-",
  "Stop-",
];

export function isTerminalCodeBlock(
  language: string | undefined | null,
  text: string,
) {
  const lang = language?.trim().toLowerCase() ?? "";
  if (lang && terminalLanguages.includes(lang)) return true;
  if (lang) return false;
  const trimmed = text.trim();
  return (
    trimmed.split("\n").length === 1 ||
    commonTerminalCommands.some((c) => trimmed.startsWith(c))
  );
}

function childToText(child: any): string {
  if (typeof child === "string") {
    return child;
  } else if (child?.props) {
    return childToText(child.props?.children);
  } else if (Array.isArray(child)) {
    return childrenToText(child);
  } else {
    return "";
  }
}

export function childrenToText(children: any) {
  return children.map((child: any) => childToText(child)).join("");
}

export function matchCodeToSymbolOrFile(
  content: string,
  symbols: SymbolWithRange[],
  rifs: RangeInFileWithContents[],
): SymbolWithRange | RangeInFileWithContents | undefined {
  // Insert file links for matching previous context items
  // With some reasonable limitations on what might be a filename
  if (rifs.length && content.includes(".") && content.length > 2) {
    const match = rifs.find(
      (rif) => rif.filepath.split("/").pop() === content, // Exact match for last segment of URI
    );

    if (match) {
      return match;
    }
  }

  // Insert symbols for exact matches
  const exactSymbol = symbols.find((s) => s.name === content);
  if (exactSymbol) {
    return exactSymbol;
  }

  // Partial matches - this is the case where the llm returns e.g. `subtract(number)` instead of `subtract`
  const partialSymbol = symbols.find((s) => content.startsWith(s.name));
  if (partialSymbol) {
    return partialSymbol;
  }
}

export function isSymbolNotRif(
  item: SymbolWithRange | RangeInFileWithContents,
): item is SymbolWithRange {
  return (item as SymbolWithRange).type !== undefined;
}
