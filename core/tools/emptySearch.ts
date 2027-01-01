/**
 * What the model reads when a search or listing ran and found nothing.
 * A blank result with no error looks like a failed call, so the agent
 * sends the same search again with a small change to the arguments.
 */

const NOT_AN_ERROR = "This is not an error: the search ran.";
const IGNORED =
  "Ignored paths (build output, caches, secrets, and ignore files) are not searched.";
export const NO_REWRITE =
  "A later search with a slightly different query is not needed to confirm this.";

export function emptyGrepResult(query: string): string {
  return [
    `grep_search finished. Query: ${JSON.stringify(query)}`,
    "No matches.",
    NOT_AN_ERROR,
    IGNORED,
    NO_REWRITE,
  ].join("\n");
}

export function emptyGlobResult(pattern: string): string {
  return [
    `file_glob_search finished. Pattern: ${JSON.stringify(pattern)}`,
    "No files matched.",
    NOT_AN_ERROR,
    IGNORED,
    "ls lists a folder, including files a glob leaves out.",
    NO_REWRITE,
  ].join("\n");
}

export function emptyLsResult(dirPath: string): string {
  return [
    `ls finished. Directory ${JSON.stringify(dirPath)} has no files or folders.`,
    "This is not an error: the listing ran.",
    NO_REWRITE,
  ].join("\n");
}

export const EMPTY_COMMAND_OUTPUT =
  "The command completed and printed nothing.";
