import { ContinueErrorReason } from "../util/errors";
import { REGION_HEADING } from "./searchAndReplace/recoverMatch";

/**
 * What the model is told when an edit tool did not change the file. "Failed
 * to edit <file>" named no cause: of 27 such results followed by another edit
 * of the file, 9 re-read it first, and 13 files were rewritten whole
 * (plans/research/agent-guidance-review-2026-11-21.md, 4.3). Each result
 * here says the cause, then what the file holds, then the next step.
 */

/** Why an edit did not change the file. */
export type EditFailureCause =
  /** old_string is not in the file. */
  | "not-found"
  /** old_string is in the file more than once, and replace_all was not set. */
  | "not-unique"
  /** The file was typed in, or changed on disk, after the edit read it. */
  | "file-changed"
  /** No file at the path. */
  | "file-missing"
  /** The person rejected the diff, or cancelled the call. */
  | "rejected"
  /** The arguments are not a valid edit (same old and new text, no edits). */
  | "invalid-arguments"
  /** The step that writes the edit into the editor failed. */
  | "apply-failed"
  /** Stopped before anything was written, for a reason that has no cause of its own. */
  | "other";

/**
 * Why an apply stopped without writing, as the IDE reports it. The IDE
 * returns the reason from `applyToFile`, so the cause is not read back out of
 * an error message.
 */
export enum EditNotAppliedReason {
  /** The document was typed in, or changed on disk, after the edit read it. */
  FileChanged = "file-changed",
  /** No editor could be opened or found for the file. */
  NoEditor = "no-editor",
  /** The diff view for the file could not be created. */
  NoDiffView = "no-diff-view",
  /** The config, or a model for the apply role, was not available. */
  NoApplyModel = "no-apply-model",
}

const NOT_APPLIED_DETAIL: Record<EditNotAppliedReason, string | undefined> = {
  [EditNotAppliedReason.FileChanged]: undefined,
  [EditNotAppliedReason.NoEditor]: "No editor could be opened for the file.",
  [EditNotAppliedReason.NoDiffView]: "The edit could not be shown as a diff.",
  [EditNotAppliedReason.NoApplyModel]:
    "No model is available to apply the edit: none has the apply or chat role, or the config did not load.",
};

/** The edit tools of the IDE, by the name the model calls. */
export const IDE_EDIT_TOOL_NAMES: readonly string[] = [
  "edit_existing_file",
  "single_find_and_replace",
  "multi_edit",
];

export function isIdeEditTool(toolName: string | undefined): boolean {
  return !!toolName && IDE_EDIT_TOOL_NAMES.includes(toolName);
}

/**
 * The cause an error's reason names, for an error raised before the apply
 * (argument checks, the search for old_string). Nothing has been written at
 * that point, so a reason with no cause of its own is "other".
 */
export function editFailureCauseOf(
  reason: ContinueErrorReason | undefined,
): EditFailureCause {
  switch (reason) {
    case ContinueErrorReason.FindAndReplaceOldStringNotFound:
      return "not-found";
    case ContinueErrorReason.FindAndReplaceMultipleOccurrences:
      return "not-unique";
    case ContinueErrorReason.FileNotFound:
      return "file-missing";
    case ContinueErrorReason.FindAndReplaceIdenticalOldAndNewStrings:
    case ContinueErrorReason.FindAndReplaceMissingOldString:
    case ContinueErrorReason.FindAndReplaceNonFirstEmptyOldString:
    case ContinueErrorReason.FindAndReplaceWhitespaceOnlyOldString:
    case ContinueErrorReason.FindAndReplaceMissingNewString:
    case ContinueErrorReason.FindAndReplaceInvalidReplaceAll:
    case ContinueErrorReason.FindAndReplaceMissingFilepath:
    case ContinueErrorReason.MultiEditEditsArrayRequired:
    case ContinueErrorReason.MultiEditEditsArrayEmpty:
    case ContinueErrorReason.MultiEditSubsequentEditsOnCreation:
    case ContinueErrorReason.MultiEditEmptyOldStringNotFirst:
      return "invalid-arguments";
    default:
      return "other";
  }
}

/**
 * A required argument is missing: what arrived is a fragment (a path cut at
 * "{", no old_string), not an edit the model meant. Such a call's arguments
 * are not worth sending back: the next call copies what is in front of it.
 */
export function editArgumentsMissing(
  reason: ContinueErrorReason | undefined,
): boolean {
  return (
    reason === ContinueErrorReason.FindAndReplaceMissingFilepath ||
    reason === ContinueErrorReason.FindAndReplaceMissingOldString ||
    reason === ContinueErrorReason.FindAndReplaceMissingNewString ||
    reason === ContinueErrorReason.MultiEditEditsArrayRequired
  );
}

/**
 * The arguments are a fragment, not an edit with a mistake in it: they do
 * not parse as a JSON object (the lenient parser filled in the rest), or the
 * path carries JSON (`src/a.ts{`, `"old_string": ...`). An edit whose JSON is
 * whole but misses a field, a multi_edit with one bad entry, or edits sent as
 * a string are what the model meant, and stay in the conversation.
 */
export function editArgumentsAreFragment(
  rawArguments: string | undefined,
  parsedArgs: unknown,
): boolean {
  try {
    const parsed = JSON.parse(rawArguments ?? "");
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return true;
    }
  } catch {
    return true;
  }
  const filepath = (parsedArgs as { filepath?: unknown } | undefined)?.filepath;
  return typeof filepath === "string" && /[{}"\n\r]/.test(filepath);
}

export interface EditFailure {
  /** The tool as the model called it. */
  tool: string;
  /** The path as the model gave it; "the file" when it gave none. */
  file?: string;
  cause: EditFailureCause;
  /**
   * What the failing step said: the closest region for a text that was not
   * found, the argument that is wrong, the apply step's own message.
   */
  detail?: string;
  /** For "apply-failed": the IDE's reason, when it gave one. */
  notApplied?: EditNotAppliedReason;
  /**
   * For "apply-failed" without `notApplied`: what the file holds after a diff
   * that stopped with an error, when the editor said. Omit when it did not.
   */
  fileState?: "unchanged" | "partly-changed";
  /**
   * For "invalid-arguments": the tool's parameters and one example
   * (core/tools/callUsage.ts), so the next call has a correct one to copy.
   */
  usage?: string;
}

/**
 * Every result here ends in a next step that differs from the call that
 * failed: never "send it again". A model told to resend sends the same call,
 * and the same call meets the same file (the owner's sessions: 25 of 394
 * failed edits were followed by the identical call, and it failed again each
 * time). So each step is one of:
 *  (a) build the next call from what this result attaches (the file's lines
 *      nearest old_string, the places it occurs, the tool's shape), which the
 *      failed call did not have;
 *  (c) change the tool or the approach (single_find_and_replace in place of
 *      a model merge, create_new_file in place of the editor, ls for a path);
 *  (d) stop and tell the person.
 * A file that changed (file-changed, an apply that stopped part-way) is the
 * one case where reading it again is new information. editRepeat.ts catches
 * the identical call anyway, and says so.
 */

/** Whether the failing step attached the file's lines nearest old_string. */
function hasRegion(detail: string | undefined): boolean {
  return !!detail?.includes(REGION_HEADING);
}

function sentence(text: string | undefined): string | undefined {
  const trimmed = text?.trim();
  if (!trimmed) return undefined;
  // A detail that ends in quoted file text (a fence) keeps it as it is
  return /[.!?:]$|`{3,}$/.test(trimmed) ? trimmed : `${trimmed}.`;
}

/** The step after an edit failed, by what failed and which tool it was. */
export function editNextStep(
  tool: string,
  cause: EditFailureCause,
  file: string,
  options: {
    detail?: string;
    notApplied?: EditNotAppliedReason;
    usage?: string;
  } = {},
): string {
  const multi = tool === "multi_edit";
  switch (cause) {
    case "not-found": {
      const copy = hasRegion(options.detail)
        ? `The lines of ${file} nearest to old_string are shown above as they are now: build old_string from them, copied exactly (a few lines, enough to occur once).`
        : `Read the part of ${file} you mean with read_file and copy old_string from that output. If the text is not there, it may be in another file (grep_search for a distinctive word of it) or already changed.`;
      return multi
        ? `${copy} The edits before the failing one apply first, so its old_string must match the text they leave.`
        : copy;
    }
    case "not-unique":
      return "Add a line from just before or after the place you mean, so old_string occurs once (the places are listed above), or set replace_all to true to change every one.";
    case "file-changed":
      return `${file} changed after this edit read it, so the edit was built from text that is no longer there. Read ${file} with read_file and build the edit from what it holds now.`;
    case "file-missing":
      return "No file is at this path. Find the real path with ls or file_glob_search and edit that path; to make a new file, use create_new_file.";
    case "invalid-arguments":
      if (!options.usage) return "Change the argument named above.";
      return multi
        ? "Build the next call from the shape and example below, with your own values: edits is a JSON array of objects, each with old_string and new_string."
        : "Build the next call from the shape and example below, with your own values.";
    case "apply-failed":
      switch (options.notApplied) {
        case EditNotAppliedReason.NoApplyModel:
          return tool === "edit_existing_file"
            ? `edit_existing_file needs a model to merge the change, and none is available. If single_find_and_replace is among your tools, make the change with it, as it needs no model: old_string a few exact lines from ${file}, new_string their replacement; otherwise tell the person that the edit could not be applied.`
            : "Do not send this call again. Say that the edit could not be applied and why.";
        case EditNotAppliedReason.NoEditor:
        case EditNotAppliedReason.NoDiffView:
          return `This does not depend on the edit's text: the editor could not open ${file} for it, so another edit of ${file} is likely to fail the same way. If you have read all of ${file}, write its full new contents with create_new_file and overwrite set to true, which does not go through the editor; otherwise tell the person that ${file} could not be opened for editing.`;
        default:
          // An apply that threw may have stopped part-way
          return `An apply that fails can stop part-way, so ${file} may hold part of this edit. Read ${file} with read_file, then make only what is still missing, as a new edit built from that output.`;
      }
    default:
      return "";
  }
}

/** The step after a diff stopped with an error and left the file as it was. */
function stoppedDiffNextStep(tool: string, file: string): string {
  return tool === "edit_existing_file"
    ? `If single_find_and_replace is among your tools, make the change with it, as it needs no model to merge it: old_string a few exact lines from ${file}, new_string their replacement; otherwise tell the person that the edit could not be applied.`
    : `If you have read all of ${file}, write its full new contents with create_new_file and overwrite set to true, which does not go through the diff; otherwise tell the person that the editor could not apply the edit.`;
}

/** The IDE's reason named in a result this file wrote, if one is. */
export function notAppliedReasonIn(
  text: string,
): EditNotAppliedReason | undefined {
  return (Object.keys(NOT_APPLIED_DETAIL) as EditNotAppliedReason[]).find(
    (r) => {
      const said = NOT_APPLIED_DETAIL[r];
      return !!said && text.includes(said);
    },
  );
}

/** The tool result for an edit that did not change the file. */
export function editFailureResult(failure: EditFailure): string {
  const { tool, cause } = failure;
  const named = failure.file?.trim();
  const file = named || "the file";
  // At the start of a sentence
  const File = named || "The file";
  const detail = sentence(failure.detail);
  const lead = `${tool} did not change ${file}`;
  // multi_edit computes every edit before it writes any
  const unchanged =
    tool === "multi_edit"
      ? `${File} is unchanged: multi_edit writes all of its edits or none.`
      : `${File} is unchanged.`;
  const lines = (...parts: (string | undefined)[]) =>
    parts.filter((p): p is string => !!p).join("\n");

  const next = editNextStep(tool, cause, file, {
    detail: failure.detail,
    notApplied: failure.notApplied,
    usage: failure.usage,
  });

  switch (cause) {
    case "not-found":
      return lines(
        `${lead}: the old text was not found in the file.`,
        detail,
        `${unchanged} ${next}`,
      );
    case "not-unique":
      return lines(
        `${lead}: the old text was found more than once.`,
        detail,
        `${unchanged} ${next}`,
      );
    // The first line says what failed, and the step follows on its own line:
    // a repeat of the call quotes that first line (editRepeat.ts)
    case "file-changed":
      return lines(
        `${lead}: the file changed since it was read (it was typed in, or changed on disk). Nothing from this call was written.`,
        next,
      );
    case "file-missing":
      return lines(
        `${lead}: the file does not exist. Nothing was written.`,
        next,
      );
    case "rejected":
      return `The person rejected this ${tool} edit of ${file}. ${File} is unchanged. Do not send the same edit again.`;
    case "invalid-arguments":
      return lines(
        `${lead}: the arguments are not a valid edit.`,
        detail,
        `${unchanged} ${next}`,
        failure.usage,
      );
    case "apply-failed": {
      const reason = failure.notApplied
        ? NOT_APPLIED_DETAIL[failure.notApplied]
        : detail;
      if (failure.notApplied === EditNotAppliedReason.FileChanged) {
        return editFailureResult({ ...failure, cause: "file-changed" });
      }
      if (failure.notApplied) {
        return lines(
          `${lead}: the apply step failed. ${reason} Nothing was written.`,
          next,
        );
      }
      if (failure.fileState === "unchanged") {
        return lines(
          `${lead}: the apply step failed${reason ? "." : " and gave no reason."}`,
          reason,
          `${File} is as it was before this call. ${stoppedDiffNextStep(tool, file)}`,
        );
      }
      if (failure.fileState === "partly-changed") {
        return lines(
          `${tool} did not finish editing ${file}: the apply step failed part-way${reason ? "." : " and gave no reason."}`,
          reason,
          `${File} is not as it was before this call: it may hold part of this edit and be missing lines it had. Read ${file} with read_file, then restore what was lost and make what is still missing, as a new edit built from that output.`,
        );
      }
      return lines(
        `${lead}: the apply step failed${reason ? "." : " and gave no reason."}`,
        reason,
        next,
      );
    }
    default:
      return lines(`${lead}.`, detail, unchanged);
  }
}

function ordinal(n: number): string {
  const suffix =
    n % 100 >= 11 && n % 100 <= 13
      ? "th"
      : (({ 1: "st", 2: "nd", 3: "rd" } as Record<number, string>)[n % 10] ??
        "th");
  return `${n}${suffix}`;
}

/** From this many identical failed calls in a row, the result says to stop. */
export const REPEATED_EDIT_STOP_AT = 3;

export interface RepeatedEdit extends EditFailure {
  /** Identical calls in a row, this one included (2 or more). */
  count: number;
  /** The first line of the first of them to fail: what failed. */
  firstFailure: string;
}

/**
 * The result of an edit call identical to the failed one just before it
 * (editRepeat.ts finds it). It was not applied: it says what failed the
 * first time and that nothing changed since. It does not tell the model to
 * send a rewrite. From the third in a row it says to stop and tell the person.
 */
export function repeatedEditResult(repeat: RepeatedEdit): string {
  const named = repeat.file?.trim();
  const file = named || "the file";
  const lead = `${repeat.tool} did not change ${file}`;
  const was = JSON.stringify(repeat.firstFailure);
  const stop =
    "Do not send this call again, or a small rewrite of it. Tell the person which change you were trying to make, and that the edit does not apply, if the work cannot continue.";
  if (repeat.count >= REPEATED_EDIT_STOP_AT) {
    return `${lead}: this is the ${ordinal(repeat.count)} identical ${repeat.tool} call in a row, and each one failed the same way: ${was}. It was not applied. Stop sending this edit. ${stop}`;
  }
  const lines = [
    `${lead}: this call is identical to the one just before it, which failed: ${was}.`,
    `${named ?? "The file"} is as it was then, so this call fails the same way, and it was not applied.`,
    sentence(repeat.detail),
    stop,
  ];
  return lines.filter((l): l is string => !!l).join("\n");
}

/**
 * The result of a cancelled call to an edit tool, or undefined for any other
 * tool. A cancelled edit is a diff the person rejected or a call they
 * declined; either way the file is as it was.
 */
export function cancelledEditResult(
  toolName: string | undefined,
  args: unknown,
): string | undefined {
  if (!toolName || !isIdeEditTool(toolName)) return undefined;
  const filepath = (args as { filepath?: unknown } | undefined)?.filepath;
  return editFailureResult({
    tool: toolName,
    file: typeof filepath === "string" ? filepath : undefined,
    cause: "rejected",
  });
}
