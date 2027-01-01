import fs from "node:fs";

/** On Windows a junction is one too. */
export function isLink(file: string): boolean {
  try {
    return fs.lstatSync(file).isSymbolicLink();
  } catch {
    return false;
  }
}

/**
 * A key is stored with links resolved, so one that is a link now was replaced
 * after its snapshot, and writing to it would change the link's target.
 */
export function refuseLink(uri: string): void {
  if (isLink(uri)) {
    throw new Error(
      "is now a link to another file, so nothing was written through it. Remove the link, then rewind again",
    );
  }
}
