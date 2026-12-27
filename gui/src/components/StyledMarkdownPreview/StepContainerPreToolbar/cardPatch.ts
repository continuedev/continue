import { createContext } from "react";

/** What an edit card holds about its file, enough to write a patch of it. */
export interface CardPatch {
  fileUri?: string;
  relativePath?: string;
  /** null for a file the card creates */
  before: string | null;
  after: string;
}

/**
 * Set by a card that draws its file as a code block (EditFile, CreateFile):
 * the block's toolbar then offers "Copy as patch".
 */
export const CardPatchContext = createContext<CardPatch | undefined>(undefined);
