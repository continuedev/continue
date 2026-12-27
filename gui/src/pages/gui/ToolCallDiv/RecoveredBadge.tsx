import { ToolCallRecovery } from "core";
import { describeRecovery } from "core/tools/callRecovery";
import { useId } from "react";
import { useKeptOpenState } from "../../../hooks/useKeptOpenState";

export const RECOVERED_TEXT = {
  badge: "Recovered",
  title: "This call was changed before it was checked",
};

/** What was changed, one sentence for each. */
export function RecoveryList({
  recoveries,
  id,
}: {
  recoveries: ToolCallRecovery[];
  id?: string;
}) {
  return (
    <ul
      id={id}
      aria-label={RECOVERED_TEXT.title}
      data-testid="recovery-list"
      className="m-0 flex min-w-0 list-none flex-col gap-0.5 p-0 text-2xs break-words text-description"
    >
      {recoveries.map((r, i) => (
        <li key={i}>{describeRecovery(r)}</li>
      ))}
    </ul>
  );
}

/**
 * On a call that was repaired or reinterpreted: a small "Recovered" badge.
 * The tooltip says what changed, and pressing it shows the same in the card.
 */
export function RecoveredBadge({
  recoveries,
}: {
  recoveries: ToolCallRecovery[] | undefined;
}) {
  const [open, setOpen] = useKeptOpenState("recovery", false);
  const id = useId();
  if (!recoveries?.length) return null;
  return (
    <div className="flex min-w-0 flex-col gap-0.5 px-4">
      <button
        type="button"
        data-testid="recovered-badge"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        title={recoveries.map(describeRecovery).join("\n")}
        className="min-h-6 cursor-pointer self-start rounded-full border-none bg-warning/20 px-1.5 py-0 [font-family:inherit] text-2xs whitespace-nowrap text-foreground hover:brightness-125"
        onClick={() => setOpen(!open)}
      >
        {RECOVERED_TEXT.badge}
      </button>
      {open && <RecoveryList recoveries={recoveries} id={id} />}
    </div>
  );
}
