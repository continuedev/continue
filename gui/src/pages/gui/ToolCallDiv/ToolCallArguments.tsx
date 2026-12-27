import { ChevronDownIcon, ChevronRightIcon } from "@heroicons/react/24/outline";
import { ToolCallState } from "core";
import { memo, useEffect, useId, useMemo, useState } from "react";
import { useKeptOpenState } from "../../../hooks/useKeptOpenState";
import {
  ArgumentEntry,
  ARGUMENTS_TEXT,
  argumentsCopyText,
  capText,
  describeArguments,
} from "../../../util/toolCallArguments";
import { RecoveryList } from "./RecoveredBadge";

const linkButton =
  "min-h-6 min-w-6 cursor-pointer border-none bg-transparent px-1 py-0 text-2xs text-description underline [font-family:inherit] hover:brightness-125";

/**
 * One value in a box that scrolls. A long value shows its start and a count
 * of the rest, so a file body of thousands of lines costs the same to draw as
 * a short one until the person asks for all of it.
 */
function ValueBlock({ text, label }: { text: string; label: string }) {
  const [all, setAll] = useState(false);
  const id = useId();
  const capped = useMemo(() => capText(text), [text]);
  const isLong = capped.hiddenChars > 0;
  return (
    <>
      <pre
        id={id}
        tabIndex={0}
        aria-label={label}
        data-testid="tool-call-argument-value"
        className="m-0 max-h-48 min-w-0 overflow-x-hidden overflow-y-auto rounded-sm border border-solid border-command-border bg-editor p-1 font-mono text-xs break-words whitespace-pre-wrap text-foreground"
      >
        {all ? text : capped.shown}
      </pre>
      {isLong && (
        <button
          type="button"
          className={`${linkButton} self-start`}
          aria-expanded={all}
          aria-controls={id}
          onClick={() => setAll(!all)}
          data-testid="tool-call-argument-show-all"
        >
          {all ? ARGUMENTS_TEXT.showLess : ARGUMENTS_TEXT.showAll(capped)}
        </button>
      )}
    </>
  );
}

function Entries({ entries }: { entries: ArgumentEntry[] }) {
  return (
    <dl className="m-0 flex min-w-0 flex-col gap-1">
      {entries.map((e) => {
        const name = e.name || ARGUMENTS_TEXT.noName;
        // A short value sits beside its name; a long one or one with line
        // breaks gets the scrolling box
        const inline = !e.text.includes("\n") && e.text.length <= 80;
        return (
          <div
            key={e.name}
            className={`flex min-w-0 ${inline ? "flex-wrap gap-x-1" : "flex-col gap-0.5"}`}
            data-testid={`tool-call-argument-${e.name}`}
            data-arriving={e.arriving || undefined}
          >
            <dt className="text-description">
              {name}:
              {e.arriving && (
                <span
                  className="ml-1 text-2xs text-description-muted italic"
                  data-testid="tool-call-argument-arriving"
                >
                  {ARGUMENTS_TEXT.arriving}
                </span>
              )}
            </dt>
            <dd className="m-0 flex min-w-0 flex-col gap-0.5">
              {inline ? (
                <span className="font-mono break-all whitespace-pre-wrap text-foreground">
                  {e.text}
                </span>
              ) : (
                <ValueBlock text={e.text} label={name} />
              )}
            </dd>
          </div>
        );
      })}
    </dl>
  );
}

/**
 * The arguments of one call: each with its name and value, or (Raw) the text
 * exactly as the model sent it. While the call streams it shows what has
 * arrived. It draws from the state it is given and keeps no clock of its
 * own, so it updates as often as its card does. Not a live region.
 */
export function ToolCallArgumentsPanel({
  toolCallState,
  id,
  inset = "px-4",
}: {
  toolCallState: ToolCallState;
  id?: string;
  /** The side padding: the card's by default */
  inset?: string;
}) {
  const [raw, setRaw] = useState(false);
  const [copied, setCopied] = useState(false);
  const view = useMemo(() => describeArguments(toolCallState), [toolCallState]);
  // "Copied" is said of what is on the clipboard, not of what came after
  useEffect(() => setCopied(false), [view, raw]);
  const note = ARGUMENTS_TEXT.state[view.state];
  const hasValues = view.state !== "waiting" && view.state !== "none";

  return (
    <div
      id={id}
      role="group"
      aria-label={ARGUMENTS_TEXT.toggle}
      data-testid="tool-call-arguments"
      data-state={view.state}
      className={`flex min-w-0 flex-col gap-1 pb-1 text-xs ${inset}`}
    >
      {hasValues && (
        <div className="flex flex-wrap items-center gap-x-2">
          <button
            type="button"
            role="switch"
            aria-checked={raw}
            title={ARGUMENTS_TEXT.rawHint}
            className={linkButton}
            onClick={() => setRaw(!raw)}
            data-testid="tool-call-arguments-raw"
          >
            {ARGUMENTS_TEXT.raw}
          </button>
          <button
            type="button"
            title={ARGUMENTS_TEXT.copyHint}
            className={linkButton}
            onClick={() => {
              void navigator.clipboard
                ?.writeText(argumentsCopyText(view, raw))
                .then(() => setCopied(true))
                .catch(() => {});
            }}
            data-testid="tool-call-arguments-copy"
          >
            {copied ? ARGUMENTS_TEXT.copied : ARGUMENTS_TEXT.copy}
          </button>
        </div>
      )}
      {!!toolCallState.recoveries?.length && (
        <RecoveryList recoveries={toolCallState.recoveries} />
      )}
      {note && (
        <p
          className="m-0 text-2xs text-description-muted"
          data-testid="tool-call-arguments-note"
        >
          {note}
        </p>
      )}
      {hasValues &&
        (raw ? (
          <ValueBlock text={view.raw} label={ARGUMENTS_TEXT.raw} />
        ) : view.used ? (
          <>
            <span className="font-medium text-foreground">
              {ARGUMENTS_TEXT.sent}
            </span>
            <Entries entries={view.sent} />
            <span className="font-medium text-foreground">
              {ARGUMENTS_TEXT.used}
            </span>
            <div data-testid="tool-call-arguments-used">
              <Entries entries={view.used} />
            </div>
            <p className="m-0 text-2xs text-description-muted">
              {ARGUMENTS_TEXT.usedNote}
            </p>
          </>
        ) : (
          <Entries entries={view.sent} />
        ))}
    </div>
  );
}

/**
 * "Arguments" under a tool call's card, in every state of the call: closed
 * until the person opens it, and remembered per call while the chat is open
 * (useKeptOpenState). Closed, it reads nothing of the arguments.
 */
function ToolCallArgumentsDisclosure({
  toolCallState,
  inset = "px-4",
}: {
  toolCallState: ToolCallState;
  inset?: string;
}) {
  const [open, setOpen] = useKeptOpenState("arguments", false);
  const id = useId();
  const Chevron = open ? ChevronDownIcon : ChevronRightIcon;
  return (
    <div className="flex min-w-0 flex-col">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        className={`flex min-h-6 cursor-pointer items-center gap-1 self-start border-none bg-transparent py-0 [font-family:inherit] text-xs text-description-muted hover:brightness-125 ${inset}`}
        onClick={() => setOpen(!open)}
        data-testid="tool-call-arguments-toggle"
      >
        <Chevron className="h-3 w-3 shrink-0" aria-hidden="true" />
        {ARGUMENTS_TEXT.toggle}
      </button>
      {open && (
        <ToolCallArgumentsPanel
          toolCallState={toolCallState}
          id={id}
          inset={inset}
        />
      )}
    </div>
  );
}

// The card's state is throttled while it streams (ToolCallDiv): between two
// updates the same state comes back, and nothing here is drawn again
export const ToolCallArguments = memo(ToolCallArgumentsDisclosure);
