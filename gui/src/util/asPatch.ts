import { structuredPatch } from "diff";

/** One file of a patch, in repository-relative "/" paths. */
export interface PatchFile {
  path: string;
  /** Set for a renamed file: the name it had before. */
  oldPath?: string;
  /** The whole file before the change; null for a new file. */
  before: string | null;
  /** The whole file after the change; null for a deleted file. */
  after: string | null;
}

/** git's quoting of a name that a header line cannot hold as it is. */
function quoteName(name: string): string {
  if (!/["\\\x00-\x1f\x7f]/.test(name)) {
    return name;
  }
  const escaped = name.replace(/["\\\x00-\x1f\x7f]/g, (char) => {
    if (char === '"') return '\\"';
    if (char === "\\") return "\\\\";
    if (char === "\t") return "\\t";
    if (char === "\n") return "\\n";
    return `\\${char.charCodeAt(0).toString(8).padStart(3, "0")}`;
  });
  return `"${escaped}"`;
}

/** A "---" or "+++" line. git writes a tab after a name that has a space. */
function fileLine(marker: "---" | "+++", name: string | null): string {
  if (name === null) return `${marker} /dev/null`;
  const quoted = quoteName(name);
  return `${marker} ${quoted}${name.includes(" ") ? "\t" : ""}`;
}

function range(start: number, lines: number): string {
  // An empty side is counted from the line before it (0,0 for an empty file)
  return `${lines === 0 ? start - 1 : start},${lines}`;
}

function fileDiff(file: PatchFile): string[] {
  const oldPath = file.oldPath ?? file.path;
  const renamed =
    file.before !== null && file.after !== null && oldPath !== file.path;
  const added = file.before === null && file.after !== null;
  const deleted = file.after === null && file.before !== null;
  const before = file.before ?? "";
  const after = file.after ?? "";

  if (!added && !deleted && !renamed && before === after) {
    return [];
  }

  const oldName = `a/${oldPath}`;
  const newName = `b/${file.path}`;
  const lines = [`diff --git ${quoteName(oldName)} ${quoteName(newName)}`];
  if (added) lines.push("new file mode 100644");
  if (deleted) lines.push("deleted file mode 100644");
  if (renamed) {
    lines.push(
      `rename from ${quoteName(oldPath)}`,
      `rename to ${quoteName(file.path)}`,
    );
  }

  // Lines keep their "\r": a CRLF file's patch has CRLF content
  const { hunks } = structuredPatch(
    oldName,
    newName,
    before,
    after,
    undefined,
    undefined,
    { context: 3 },
  );
  // An empty file that is added or deleted, or a rename alone, has no hunk
  if (hunks.length === 0) {
    return lines;
  }
  lines.push(
    fileLine("---", added ? null : oldName),
    fileLine("+++", deleted ? null : newName),
  );
  for (const hunk of hunks) {
    lines.push(
      `@@ -${range(hunk.oldStart, hunk.oldLines)} +${range(hunk.newStart, hunk.newLines)} @@`,
      ...hunk.lines,
    );
  }
  return lines;
}

/**
 * A patch `git apply` accepts for these files, or "" when nothing changed.
 * Lines are ended with "\n"; a "\r" that is part of a file's line stays.
 */
export function asPatch(files: PatchFile[]): string {
  const lines = files.flatMap(fileDiff);
  return lines.length === 0 ? "" : `${lines.join("\n")}\n`;
}
