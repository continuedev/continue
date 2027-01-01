// What the agent wrote whole, so an edit of it needs no Read. A record holds
// only while the conversation that wrote the file still has the content: it is
// dropped when that conversation is replaced or cut, and a subagent keeps its
// own. No imports from the rest of the CLI, so the session, compaction and
// subagent code can use it.
import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";
import * as fs from "node:fs";

/** Real path to the hash of what was written: the text itself is not kept. */
type WrittenFiles = Map<string, string>;

const mainConversation: WrittenFiles = new Map();
const subagentConversation = new AsyncLocalStorage<WrittenFiles>();

function written(): WrittenFiles {
  return subagentConversation.getStore() ?? mainConversation;
}

function hashOf(content: string): string {
  return createHash("sha256").update(content).digest("hex");
}

export function markFileAsWritten(filePath: string, content: string) {
  try {
    written().set(fs.realpathSync(filePath), hashOf(content));
  } catch {
    // Gone again already: there is nothing to edit
  }
}

/** Keeps a written file's content current after the agent's own edit of it. */
export function noteFileEdited(resolvedPath: string, content: string) {
  if (written().has(resolvedPath)) {
    written().set(resolvedPath, hashOf(content));
  }
}

/**
 * "seen" when the agent wrote the file and the disk still holds that,
 * "changed" when something else has changed it since, "no" otherwise.
 */
export function writtenFileState(
  resolvedPath: string,
): "seen" | "changed" | "no" {
  const hash = written().get(resolvedPath);
  if (hash === undefined) return "no";
  return hashOf(fs.readFileSync(resolvedPath, "utf-8")) === hash
    ? "seen"
    : "changed";
}

/** The conversation no longer holds what it wrote (cleared, summarised, cut). */
export function forgetWrittenFiles() {
  written().clear();
}

/** Runs `run` as a conversation of its own, which has written nothing yet. */
export function withOwnWrittenFiles<T>(run: () => T): T {
  return subagentConversation.run(new Map(), run);
}
