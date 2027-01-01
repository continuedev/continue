import { useContext, useEffect, useState } from "react";

import {
  contextNotches,
  formatNotch,
  nearestNotchIndex,
} from "core/llm/contextNotches";
import { IdeMessengerContext } from "../../context/IdeMessenger";
import { Button } from "../ui";

/**
 * The selected model's configured context window, adjustable from the
 * context details: a slider that moves between notches. Apply saves
 * `contextLength` on the model's entry through the same preview-then-save
 * the model dialog uses, and clears a remembered capacity limit so the
 * window just configured is the one compaction plans for. A model whose
 * settings cannot be written here (a hub assistant, a block) says why
 * instead.
 */
export function ContextWindowSlider({
  title,
  window,
  unknown,
  capacity,
  inUse,
}: {
  title: string;
  /** The configured window, before any capacity limit. */
  window: number;
  /** No window is known: the value shown is a stand-in. */
  unknown?: boolean;
  /** A capacity limit is lowering the window in use. */
  capacity?: boolean;
  /** The window compaction currently plans for, when a capacity limit holds. */
  inUse?: number;
}) {
  const ideMessenger = useContext(IdeMessengerContext);
  const [draft, setDraft] = useState(window);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  // Follow the config when it reloads with the new value
  useEffect(() => setDraft(window), [window]);

  const notches = contextNotches({ current: window });
  const index = nearestNotchIndex(notches, draft);
  const dirty = notches[index] !== window;
  const canApply = dirty || !!capacity;

  const commit = async () => {
    const tokens = notches[index];
    const changed = tokens !== window;
    const clear = !!capacity;
    if (!changed && !clear) return;
    setBusy(true);
    setError(undefined);
    try {
      if (changed) {
        const ops = [{ path: ["contextLength"], value: tokens }];
        const preview = await ideMessenger.request("config/previewModelEdit", {
          title,
          ops,
        });
        if (preview.status !== "success") {
          throw new Error(
            String(preview.error ?? "Could not check the change."),
          );
        }
        const p = preview.content;
        if (p.error || p.errors.length > 0 || !p.baseHash) {
          throw new Error(
            p.error ?? p.errors[0]?.message ?? "This change cannot be saved.",
          );
        }
        const saved = await ideMessenger.request("config/saveModelEdit", {
          title,
          ops,
          baseHash: p.baseHash,
        });
        if (saved.status !== "success") {
          throw new Error(String(saved.error ?? "Could not save."));
        }
        if (saved.content.error) throw new Error(saved.content.error);
      }
      if (clear) {
        const cleared = await ideMessenger.request("llm/clearCapacityLimit", {
          title,
        });
        if (cleared.status !== "success") {
          throw new Error(
            String(cleared.error ?? "Could not clear the capacity limit."),
          );
        }
      }
    } catch (e) {
      setDraft(window);
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-0.5" data-testid="context-window-slider">
      <label
        htmlFor="context-window-range"
        className="flex justify-between gap-2"
      >
        <span className="font-semibold">Window</span>
        <span className="tabular-nums" data-testid="context-window-value">
          {formatNotch(notches[index])} tokens{unknown ? " (assumed)" : ""}
        </span>
      </label>
      <input
        id="context-window-range"
        type="range"
        className="h-4 w-full cursor-pointer accent-blue-400"
        min={0}
        max={notches.length - 1}
        step={1}
        value={index}
        disabled={busy}
        aria-valuetext={`${formatNotch(notches[index])} tokens`}
        onChange={(e) => setDraft(notches[Number(e.target.value)])}
      />
      {capacity && inUse !== undefined && (
        <span
          className="text-description-muted"
          data-testid="context-window-in-use"
        >
          {`In use: ${formatNotch(inUse)} tokens until Apply clears the capacity limit.`}
        </span>
      )}
      <div className="flex justify-end">
        <Button
          type="button"
          size="sm"
          data-testid="context-window-apply"
          disabled={busy || !canApply}
          onClick={() => void commit()}
        >
          Apply
        </Button>
      </div>
      {error && (
        <span className="text-error" role="alert">
          {error}
        </span>
      )}
    </div>
  );
}
