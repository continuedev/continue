/**
 * How the chat shows the model's thinking (`ui.thinkingDisplay`):
 * - `live` (default): open while the model thinks, with the newest lines in
 *   view, and for as long as it is the latest thought; folded to one line,
 *   "Thought for 4.2s", once the next thought or the person's next message
 *   replaces it;
 * - `collapsed`: folded from the start, "Thinking..." while it streams;
 * - `expanded`: open, and it stays open after the answer.
 *
 * Opening or closing a block by hand wins over every mode for that block.
 */
export type ThinkingDisplay = "live" | "collapsed" | "expanded";

export const THINKING_DISPLAY_DEFAULT: ThinkingDisplay = "live";

export const THINKING_DISPLAY_OPTIONS: readonly {
  value: ThinkingDisplay;
  label: string;
}[] = [
  { value: "live", label: "Live, then fold" },
  { value: "collapsed", label: "Always folded" },
  { value: "expanded", label: "Always expanded" },
];

export function isThinkingDisplay(value: unknown): value is ThinkingDisplay {
  return THINKING_DISPLAY_OPTIONS.some((option) => option.value === value);
}

/**
 * The mode in effect. `ui.thinkingDisplay` wins; without it, the older
 * `ui.keepThinkingExpanded: true` (2.16.3 and later) means `expanded`.
 */
export function resolveThinkingDisplay(
  ui: { thinkingDisplay?: unknown; keepThinkingExpanded?: boolean } | undefined,
): ThinkingDisplay {
  if (isThinkingDisplay(ui?.thinkingDisplay)) return ui.thinkingDisplay;
  return ui?.keepThinkingExpanded === true
    ? "expanded"
    : THINKING_DISPLAY_DEFAULT;
}

/**
 * Whether a block is open, before the person opens or closes it. `isLatest`
 * is the newest thought with no message from the person after it.
 */
export function thinkingDefaultOpen(
  mode: ThinkingDisplay,
  inProgress: boolean,
  isLatest: boolean = false,
): boolean {
  switch (mode) {
    case "expanded":
      return true;
    case "collapsed":
      return false;
    case "live":
      return inProgress || isLatest;
  }
}
