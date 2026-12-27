/**
 * A fence's tag, as VS Code's language id and the extension JetBrains reads
 * the language from. Only tags that differ from both are listed: any other tag
 * is used as it is.
 */
const TAGS: Record<string, [languageId: string, extension: string]> = {
  "": ["plaintext", "txt"],
  text: ["plaintext", "txt"],
  txt: ["plaintext", "txt"],
  plaintext: ["plaintext", "txt"],
  js: ["javascript", "js"],
  javascript: ["javascript", "js"],
  jsx: ["javascriptreact", "jsx"],
  ts: ["typescript", "ts"],
  typescript: ["typescript", "ts"],
  tsx: ["typescriptreact", "tsx"],
  py: ["python", "py"],
  python: ["python", "py"],
  rb: ["ruby", "rb"],
  ruby: ["ruby", "rb"],
  rs: ["rust", "rs"],
  rust: ["rust", "rs"],
  kt: ["kotlin", "kt"],
  kotlin: ["kotlin", "kt"],
  cs: ["csharp", "cs"],
  csharp: ["csharp", "cs"],
  "c++": ["cpp", "cpp"],
  "objective-c": ["objective-c", "m"],
  golang: ["go", "go"],
  sh: ["shellscript", "sh"],
  bash: ["shellscript", "sh"],
  zsh: ["shellscript", "sh"],
  shell: ["shellscript", "sh"],
  ps1: ["powershell", "ps1"],
  powershell: ["powershell", "ps1"],
  bat: ["bat", "bat"],
  cmd: ["bat", "bat"],
  md: ["markdown", "md"],
  markdown: ["markdown", "md"],
  yml: ["yaml", "yaml"],
  yaml: ["yaml", "yaml"],
  jsonc: ["jsonc", "jsonc"],
  latex: ["latex", "tex"],
  tex: ["latex", "tex"],
  dockerfile: ["dockerfile", "dockerfile"],
  perl: ["perl", "pl"],
};

/** What the IDE needs to open a code block as a document that is not a file. */
export function untitledDocument(
  content: string,
  language: string | null,
  filepath?: string,
): { content: string; languageId: string; name: string } {
  const tag = (language ?? "").toLowerCase();
  // An own entry only: "constructor" is a member of every object
  const known = Object.prototype.hasOwnProperty.call(TAGS, tag)
    ? TAGS[tag]
    : undefined;
  const [languageId, extension] = known ?? [
    tag,
    /^[a-z0-9]+$/.test(tag) ? tag : "txt",
  ];
  // The block's own file name, when it has one, says more than the tag
  const fileName = filepath?.split(/[\\/]/).pop();
  return {
    content,
    languageId,
    name: fileName || `snippet.${extension}`,
  };
}
