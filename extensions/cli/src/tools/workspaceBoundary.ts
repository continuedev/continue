import * as path from "path";

import { readUserAdditionalFolders } from "core/tools/permissions/additionalFolders.js";
import {
  editsAllowOutsideWorkspace,
  wroteOutsideNote,
} from "core/tools/permissions/outsideEdits.js";
import { ContinueError, ContinueErrorReason } from "core/util/errors.js";

import { env } from "../env.js";
import { approvalExtras } from "../permissions/policyLevels.js";
import { services } from "../services/index.js";

import type { ToolCallPreview } from "./types.js";

/**
 * Where the file tools may write without a person looking: inside the
 * working directory, or under the Continue home folder (rules, skills,
 * sessions). Under --auto Nova Pro wrote two files to an absolute path one
 * hex digit off the working directory and the Write tool followed it out of
 * the tree (research-bedrock-families.md item 4). Headless runs refuse
 * such a write; interactive runs say so in the approval preview, and the
 * person decides.
 *
 * The outside-paths check is the person saying where files may go, so with it
 * off (the IDGAF preset, `--policy idgaf`, `--auto`, or `ask-outside-paths: off`
 * in permissions.yaml) neither the refusal nor the note's hold applies: the
 * write goes through, and the result says where it landed
 * (`wroteOutsideResult`). The levels and switches are read from the same place
 * the permission check reads them, so a run behaves the same headless, in the
 * TUI and under `serve`. The permission layer (core's engine) still decides
 * every call first: a tool switched off stays off at every level, the
 * policy-file lock holds while its switch is on, and the person's own floor
 * rules hold below IDGAF.
 */

/** True while the outside-paths check is off, `--auto` included. */
export function editsAreIdgaf(): boolean {
  try {
    const mode = services.toolPermissions.getCurrentMode();
    return editsAllowOutsideWorkspace({
      builtin: approvalExtras(mode).builtin,
    });
  } catch {
    return false;
  }
}

/**
 * True when the protect-secrets check is off for this run: the file tools may
 * then read and write a file that looks like a secret. The same levels and
 * switches the permission check reads.
 */
export function secretFilesAllowed(): boolean {
  try {
    const mode = services.toolPermissions.getCurrentMode();
    return approvalExtras(mode).builtin?.["protect-secrets"] === false;
  } catch {
    return false;
  }
}

/**
 * Whether the protect-web-queries check is off for this run (`--auto` and
 * `--policy` included), or undefined to leave it to permissions.yaml.
 */
export function secretQueriesAllowed(): boolean | undefined {
  try {
    const mode = services.toolPermissions.getCurrentMode();
    return approvalExtras(mode).builtin?.["protect-web-queries"] === false
      ? true
      : undefined;
  } catch {
    return undefined;
  }
}

/** True when `child` is `parent` or inside it. Case-insensitive on Windows, as the file system is. */
function isInside(parent: string, child: string): boolean {
  const rel = path.relative(parent, child);
  return (
    rel === "" ||
    (rel !== ".." &&
      !rel.startsWith(`..${path.sep}`) &&
      !rel.startsWith("../") &&
      !path.isAbsolute(rel))
  );
}

/** The target resolved against the working directory. */
export function resolveWorkspacePath(
  filepath: string,
  cwd: string = process.cwd(),
): string {
  return path.resolve(cwd, filepath);
}

/**
 * A note for a write target that is outside the working directory and not
 * under the Continue home folder, or undefined when it is inside either.
 */
export function outsideWorkspaceNote(
  resolvedPath: string,
  cwd: string = process.cwd(),
  home: string | undefined = env.continueHome,
): string | undefined {
  if (isInside(cwd, resolvedPath)) return undefined;
  if (home && isInside(home, resolvedPath)) return undefined;
  // Folders the person added to the workspace in their own config.yaml
  if (readUserAdditionalFolders().some((f) => isInside(f, resolvedPath))) {
    return undefined;
  }
  return `Outside the working directory: ${resolvedPath} is not under ${cwd}.`;
}

/** The preview line that shows the note in an approval prompt. */
export function outsideWorkspacePreview(note: string): ToolCallPreview {
  return { type: "text", content: note, color: "yellow" };
}

/**
 * The line that ends a tool result when the write landed outside the working
 * directory, whatever the level that allowed it; empty when it did not.
 */
export function wroteOutsideResult(resolvedPath: string): string {
  return outsideWorkspaceNote(resolvedPath)
    ? `\n${wroteOutsideNote(resolvedPath)}`
    : "";
}

/**
 * Refuses the write in a headless run (nobody sees the preview) when the
 * target is outside the workspace, unless the outside-paths check is off;
 * returns the
 * note otherwise so the preview can carry it. `toolName` names the tool in
 * the refusal.
 */
export function checkWorkspaceWrite(
  toolName: string,
  resolvedPath: string,
): string | undefined {
  const note = outsideWorkspaceNote(resolvedPath);
  if (note && services.toolPermissions.isHeadless() && !editsAreIdgaf()) {
    throw new ContinueError(
      ContinueErrorReason.FileWriteError,
      `${toolName} was not run: ${note} A headless run writes only inside the working directory (or under the Continuous home folder, ${env.continueHome}) unless the outside-paths check is off (--policy idgaf, --auto, or ask-outside-paths: off under builtin: in permissions.yaml). Use a path inside ${process.cwd()}.`,
    );
  }
  return note;
}
