import { levelOfCall } from "core/tools/permissions/approval";
import {
  POLICY_PRESET_ORDER,
  POLICY_PRESETS,
} from "core/tools/permissions/policy";
import {
  isWebCallName,
  presetRemovals,
  removalLines,
  removalNote,
  removedProtections,
  SANDBOX_SKIP_TEXT,
  type RemovalArea,
} from "core/tools/permissions/removals";
import { levelsInForce } from "core/tools/permissions/webLevel";
import { useAppSelector } from "../../redux/hooks";
import { selectApprovalSettings } from "../../redux/selectors/selectAutoApproval";
import type { RootState } from "../../redux/store";

const lineList = (lines: string[]) => (
  <ul className="m-0 pl-4">
    {lines.map((line) => (
      <li key={line}>{line}</li>
    ))}
  </ul>
);

/**
 * Settings > Permissions > Levels: what the levels and switches in force
 * remove, and what each preset would (ROADMAP B88). The words are core's
 * (removals.ts), the same ones `permissions list` prints.
 */
export function RemovedProtections() {
  const approval = useAppSelector(selectApprovalSettings);
  const web = useAppSelector((s) => s.config.config.webLevel);
  const levels = levelsInForce(approval.levels, web);
  return (
    <section
      aria-label="What your settings remove"
      className="mt-2 text-2xs text-description"
      data-testid="removed-protections"
    >
      <h5 className="my-1 text-xs font-semibold text-foreground">
        What your settings remove
      </h5>
      <div data-testid="removed-now">
        {lineList(removalLines(removedProtections(levels, approval.builtin)))}
      </div>
      <details className="mt-1">
        <summary className="cursor-pointer">What each preset removes</summary>
        {POLICY_PRESET_ORDER.map((name) => (
          <div key={name} data-testid={`removed-preset-${name}`}>
            <strong>{POLICY_PRESETS[name].label}</strong>
            {lineList(
              removalLines(presetRemovals(name, web)).filter(
                (line) => line !== SANDBOX_SKIP_TEXT,
              ),
            )}
          </div>
        ))}
      </details>
    </section>
  );
}

/**
 * The line above a waiting call: the unread rules and switched-off checks that
 * apply to it, with the whole list behind it. Nothing while none are.
 */
export function RemovedNote({
  calls,
}: {
  calls: {
    toolCall: { function: { name: string } };
    tool?: any;
    parsedArgs?: any;
  }[];
}) {
  const approval = useAppSelector((s: RootState) => selectApprovalSettings(s));
  const web = useAppSelector((s) => s.config.config.webLevel);
  const levels = levelsInForce(approval.levels, web);
  const areas = calls.flatMap((c): RemovalArea[] => {
    const found = levelOfCall(
      { ...approval, levels },
      c.toolCall.function.name,
      c.tool,
      { parsedArgs: c.parsedArgs },
    );
    return found ? [found.area as RemovalArea] : [];
  });
  const removals = removedProtections(
    levels,
    approval.builtin,
    [...new Set(areas)],
    calls.some((c) => c.tool?.uri?.startsWith("mcp:")),
    calls.some((c) => isWebCallName(c.toolCall.function.name)),
  );
  const note = removalNote(removals);
  if (!note) return null;
  return (
    <details
      className="px-1 pb-0.5 text-2xs text-warning"
      data-testid="removed-note"
    >
      <summary className="cursor-pointer">{note}</summary>
      <div className="max-h-24 overflow-y-auto">
        {lineList(removalLines(removals))}
      </div>
    </details>
  );
}
