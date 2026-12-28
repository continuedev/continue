/** The longest preview of folded thinking, in characters. */
export const THINKING_PREVIEW_CHARS = 60;

/**
 * The first words of the thinking, on one line, for the folded summary:
 * markdown marks and line breaks dropped, cut at a word with "…". Empty
 * when there is no text.
 */
export function thinkingPreview(
  text: string,
  max: number = THINKING_PREVIEW_CHARS,
): string {
  const plain = text
    .replace(/```[\s\S]*?(```|$)/g, " ")
    .replace(/[*_`#>~]+/g, "")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
  if (plain.length <= max) return plain;
  const cut = plain.slice(0, max);
  const space = cut.lastIndexOf(" ");
  return `${(space > max / 2 ? cut.slice(0, space) : cut).trimEnd()}…`;
}
