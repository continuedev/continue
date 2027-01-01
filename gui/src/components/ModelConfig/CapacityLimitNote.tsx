import type { CapacityEntry } from "core/util/measuredCapacity";
import { useContext, useState } from "react";
import { IdeMessengerContext } from "../../context/IdeMessenger";

/**
 * The size this model's server ran out of room at (core/util/measuredCapacity.ts),
 * under the context length. The lower window is used only after it is
 * accepted. Clear forgets the measurement here or with
 * `continuous facts --model <model> --clear-capacity`.
 */
export function CapacityLimitNote({
  entry,
  title,
}: {
  entry: CapacityEntry;
  /** The model's title, to accept or clear its limit. */
  title?: string;
}) {
  const ideMessenger = useContext(IdeMessengerContext);
  const [cleared, setCleared] = useState(false);
  const [accepted, setAccepted] = useState(entry.accepted === true);
  if (cleared) {
    return (
      <span className="text-2xs text-description-muted">
        Capacity limit cleared: compaction plans for the window above again.
      </span>
    );
  }
  const size = `The server had no room for a conversation at ${entry.failedAt.toLocaleString()} tokens (${entry.readOn})`;
  return (
    <span
      className="text-2xs text-description-muted"
      data-testid="capacity-limit-note"
    >
      {accepted
        ? `${size}, so compaction plans for ${entry.limit.toLocaleString()} until ${entry.expires}. `
        : `${size}. The configured window is still in use. Accept to plan for ${entry.limit.toLocaleString()} until ${entry.expires}. `}
      {!accepted && (
        <button
          type="button"
          className="cursor-pointer border-none bg-transparent p-0 text-2xs text-link underline"
          onClick={() => {
            void ideMessenger
              .request("llm/acceptCapacityLimit", { title })
              .then(() => setAccepted(true));
          }}
        >
          Accept
        </button>
      )}
      {!accepted && " "}
      <button
        type="button"
        className="cursor-pointer border-none bg-transparent p-0 text-2xs text-link underline"
        onClick={() => {
          void ideMessenger
            .request("llm/clearCapacityLimit", { title })
            .then(() => setCleared(true));
        }}
      >
        Clear
      </button>
    </span>
  );
}
