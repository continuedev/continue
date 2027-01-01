export {
  hiddenMark,
  revealHidden,
  type Revealed,
} from "core/util/hiddenCharacters";

/** The sentence under a card that had any, or undefined. */
export function hiddenNote(count: number): string | undefined {
  if (count === 0) return undefined;
  return count === 1
    ? "1 hidden character is in this call. It is written out as ⟦U+…⟧ above so you can see where it is."
    : `${count} hidden characters are in this call. They are written out as ⟦U+…⟧ above so you can see where they are.`;
}
