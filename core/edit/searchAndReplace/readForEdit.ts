import type { IDE } from "../..";
import { ContinueError, ContinueErrorReason } from "../../util/errors";

/**
 * VS Code's `readFile` returns all of an open document, but for a closed file
 * it keeps the first 100,000 bytes, and returns nothing at all past 1 MB
 * (`VsCodeIde.readFile`). An edit tool that takes that text for the file and
 * hands the edited result back as the whole new file would drop everything
 * past the cut: the diff deletes the rest of the file, and the edit never
 * finishes cleanly.
 */
export const IDE_READ_LIMIT_BYTES = 100_000;

/** A cut inside a multi-byte character decodes to one U+FFFD, 3 bytes. */
const DECODE_SLACK_BYTES = 3;

const utf8Length = (text: string): number =>
  new TextEncoder().encode(text).length;

/**
 * Whether `content` is the start of a file that is `diskSize` bytes, not all
 * of it. True for a read cut at the limit, and for an empty read of a file
 * that has bytes. A shorter read of an open document is an unsaved edit, not
 * a cut, and is not flagged.
 */
export function isPartialRead(content: string, diskSize: number): boolean {
  const bytes = utf8Length(content);
  if (diskSize <= bytes) return false;
  if (bytes === 0) return true;
  return (
    bytes >= IDE_READ_LIMIT_BYTES &&
    bytes <= IDE_READ_LIMIT_BYTES + DECODE_SLACK_BYTES
  );
}

async function sizeOf(ide: IDE, uri: string): Promise<number | undefined> {
  try {
    return (await ide.getFileStats?.([uri]))?.[uri]?.size;
  } catch {
    return undefined;
  }
}

/**
 * The whole file, for an edit that rewrites the file from this text.
 *
 * A read that was cut is retried once after opening the file in the editor
 * (without taking focus), because an open document is read whole. If it is
 * still cut, the edit is refused: writing it would delete the rest of the file.
 */
export async function readFileForEdit(ide: IDE, uri: string): Promise<string> {
  const first = await ide.readFile(uri);
  const size = await sizeOf(ide, uri);
  if (size === undefined || !isPartialRead(first, size)) return first;

  await ide.openFile(uri, { preserveFocus: true });
  const second = await ide.readFile(uri);
  if (!isPartialRead(second, size)) return second;

  throw new ContinueError(
    ContinueErrorReason.FileTooLarge,
    `Not edited: only the first ${utf8Length(second).toLocaleString("en-US")} of this file's ${size.toLocaleString("en-US")} bytes could be read, and applying the edit would delete the rest. Nothing was written. Make this change with a terminal command or a script instead.`,
  );
}
