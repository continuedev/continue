import {
  maskUrlForDisplay,
  secretLookingArgs,
} from "core/config/mcpWizard/valueHints";
import { maskCommandForDisplay } from "core/tools/permissions/displayMask";
import { displayArg, draftFromForm, type McpForm } from "./mcpDialogForm";

/*
  MCPW16: what Save approves. The tools the last test listed and the command
  line or address it used, with a box the person can clear. Core records the
  approval only for the definition it tested.
*/

export interface TestedDefinition {
  signature: string;
  tools: string[];
  /** Read like instructions to the model: left for the person to approve. */
  flagged: string[];
}

/** Changes with anything that is tested; not with the name or time limits. */
export function testedSignature(form: McpForm): string {
  const { name, connectionTimeoutMs, toolTimeoutMs, ...rest } =
    draftFromForm(form);
  return JSON.stringify(rest);
}

/** The command line or address, with credentials hidden. */
function shownLaunch(form: McpForm): string {
  const draft = draftFromForm(form);
  if (form.kind !== "command") return maskUrlForDisplay(draft.url ?? "");
  const args = (draft.args ?? []).map(displayArg);
  for (const i of secretLookingArgs(args)) args[i] = "(hidden value)";
  return maskCommandForDisplay([draft.command ?? "", ...args].join(" "));
}

const count = (n: number) => `${n} tool${n === 1 ? "" : "s"}`;

export function McpApproveAtAdd({
  form,
  tested,
  approve,
  onApprove,
}: {
  form: McpForm;
  tested: TestedDefinition;
  approve: boolean;
  onApprove: (approve: boolean) => void;
}) {
  const current = tested.signature === testedSignature(form);
  const tools = tested.tools.filter((t) => !tested.flagged.includes(t));
  return (
    <fieldset
      className="m-0 flex min-w-0 flex-col gap-1 rounded-sm border border-solid border-border p-2 text-xs"
      data-testid="mcp-approve-at-add"
    >
      <legend className="px-1 font-medium">Approval</legend>
      {!current ? (
        <span className="text-warning">
          The definition changed since the test, so Save approves nothing. Press
          Test again to approve its tools here.
        </span>
      ) : (
        <>
          <label className="flex items-start gap-2">
            <input
              type="checkbox"
              checked={approve}
              onChange={(e) => onApprove(e.target.checked)}
            />
            <span>Approve {count(tools.length)} when saving</span>
          </label>
          <code className="text-2xs break-all">{shownLaunch(form)}</code>
          {tools.length > 0 && (
            <span className="break-words text-description">
              Tools: {tools.join(", ")}
            </span>
          )}
          {tested.flagged.length > 0 && (
            <span className="break-words text-warning">
              Left waiting: {tested.flagged.join(", ")}. The text reads like
              instructions; read it on the server's card before approving.
            </span>
          )}
          <span className="text-description">
            {approve
              ? "A tool the server adds or changes later waits for your approval."
              : "Every tool waits for your approval after the server connects."}
          </span>
        </>
      )}
    </fieldset>
  );
}
