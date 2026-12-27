import { Toolbox } from "../Toolbox/Toolbox";
import { CurrentActions } from "./CurrentActions";
import {
  isInlineToolbarKind,
  LumpToolbar,
  useLumpToolbarKind,
} from "./LumpToolbar/LumpToolbar";
import { OverdueWaits } from "./OverdueWaits";
import { SessionControls } from "./SessionControls";

/**
 * The row above the input: the session controls (mode, permission policy), the
 * state toolbar and the toolbox glyph. A one-line toolbar shares the row with
 * the session controls and drops below them only when the panel is too narrow;
 * a block toolbar (pending tool calls, edits) always takes the full width.
 * Under them, while a turn runs, the actions line has a row of its own.
 */
export function Lump() {
  const kind = useLumpToolbarKind();
  const inline = isInlineToolbarKind(kind);
  // The activity line beside Stop needs room to say what is going on. Its
  // width is fixed, not taken from its text, so a longer line truncates
  // instead of moving Stop to another row mid-turn.
  const basis = kind === "idle" ? "basis-32" : "basis-64";

  return (
    <div className="relative mx-1.5 rounded-t-default bg-input">
      <div className="flex flex-wrap items-center gap-x-1 gap-y-0.5 px-1 py-0.5 xs:px-2">
        <SessionControls />
        <div
          className={`flex min-w-0 flex-col ${inline ? `order-2 grow ${basis}` : "order-4 basis-full"}`}
        >
          <LumpToolbar />
        </div>
        <div className="order-3 ml-auto shrink-0">
          <Toolbox />
        </div>
        {/* What the agent is doing now, one entry for each action */}
        <CurrentActions />
        {/* A request that has not answered, with what can be done */}
        <OverdueWaits />
      </div>
    </div>
  );
}
