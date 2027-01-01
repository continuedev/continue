import { XMarkIcon } from "@heroicons/react/24/outline";
import { useEffect, useId, useState } from "react";
import { useStore } from "react-redux";
import { getIconByName } from "../../../pages/gui/ToolCallDiv/utils";
import { ToolCallArgumentsPanel } from "../../../pages/gui/ToolCallDiv/ToolCallArguments";
import { useAppSelector } from "../../../redux/hooks";
import type { RootState } from "../../../redux/store";
import { ACTION_TEXT } from "core/tools/actionText";
import {
  type ActionEntry,
  type CurrentActions as CurrentActionsState,
  currentActionsKey,
  MAX_ACTIONS_SHOWN,
  selectCurrentActions,
  selectToolCallById,
} from "../../../util/currentActions";
import { ACTIVITY_TICK_MS } from "./LumpToolbar/useStreamActivity";

/**
 * The current turn's actions, read on the activity line's tick and at once
 * when a call joins the line or changes state. Between those it is not read:
 * a long call grows the history twenty times a second.
 */
export function useCurrentActions(): CurrentActionsState {
  const store = useStore<RootState>();
  const key = useAppSelector(currentActionsKey);
  const active = key !== "";
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), ACTIVITY_TICK_MS);
    return () => clearInterval(id);
  }, [active]);
  return selectCurrentActions(store.getState(), now);
}

const STATE_CLASS: Partial<Record<ActionEntry["state"], string>> = {
  exited: "text-warning",
  failed: "text-error",
  refused: "text-error",
  waiting: "text-foreground",
};

/**
 * The actions line: a row of its own under the toolbar, in the same place for
 * the whole turn. It keeps its height while a turn runs, with or without an
 * entry, so nothing below or above it moves as actions come and go. Each
 * entry is a button that opens that call's arguments here, above the line:
 * the conversation keeps its place, and the call's row need not be on screen
 * (the transcript draws only the rows in sight). Not a live region: phase
 * changes are announced by the activity line.
 */
export function CurrentActions() {
  const { active, entries } = useCurrentActions();
  const store = useStore<RootState>();
  const [openId, setOpenId] = useState<string | undefined>(undefined);
  const [listOpen, setListOpen] = useState(false);
  const listId = useId();
  const panelId = useId();
  const openCall =
    openId === undefined
      ? undefined
      : selectToolCallById(store.getState(), openId);

  if (!active && !openCall) return null;

  const shown = entries.slice(0, MAX_ACTIONS_SHOWN);
  const rest = entries.slice(MAX_ACTIONS_SHOWN);

  const renderEntry = (entry: ActionEntry) => {
    const Icon = getIconByName(entry.icon);
    const isOpen = entry.id === openCall?.toolCallId;
    return (
      <button
        key={entry.id}
        type="button"
        aria-expanded={isOpen}
        aria-controls={isOpen ? panelId : undefined}
        title={`${entry.text}. ${ACTION_TEXT.entryHint}`}
        className={`flex h-6 min-w-0 cursor-pointer items-center gap-1 border-none bg-transparent p-0 [font-family:inherit] text-xs hover:brightness-125 ${STATE_CLASS[entry.state] ?? "text-description"}`}
        onClick={() => {
          setOpenId(isOpen ? undefined : entry.id);
          setListOpen(false);
        }}
        data-testid={`current-action-${entry.id}`}
        data-kind={entry.kind}
        data-state={entry.state}
      >
        {Icon && <Icon className="h-3 w-3 shrink-0" aria-hidden="true" />}
        <span className="min-w-0 truncate">{entry.text}</span>
      </button>
    );
  };

  return (
    <div className="order-5 flex min-w-0 basis-full flex-col">
      {openCall && (
        <div
          className="flex max-h-[40vh] min-w-0 items-start overflow-y-auto rounded-sm border border-solid border-input"
          data-testid="current-action-arguments"
        >
          <div className="min-w-0 flex-1">
            <ToolCallArgumentsPanel
              toolCallState={openCall}
              id={panelId}
              inset="px-1"
            />
          </div>
          <button
            type="button"
            aria-label={ACTION_TEXT.close}
            title={ACTION_TEXT.close}
            className="sticky top-0 flex min-h-6 min-w-6 shrink-0 cursor-pointer items-center justify-center border-none bg-transparent p-0 text-description hover:brightness-125"
            onClick={() => setOpenId(undefined)}
            data-testid="current-action-arguments-close"
          >
            <XMarkIcon className="h-3 w-3" aria-hidden="true" />
          </button>
        </div>
      )}
      {active && listOpen && rest.length > 0 && (
        <div
          id={listId}
          role="group"
          aria-label={ACTION_TEXT.moreLabel(rest.length)}
          className="flex max-h-[40vh] min-w-0 flex-col overflow-y-auto"
          data-testid="current-actions-rest"
          onKeyDown={(e) => {
            if (e.key === "Escape") setListOpen(false);
          }}
        >
          {rest.map(renderEntry)}
        </div>
      )}
      {active && (
        <div
          role="group"
          aria-label={ACTION_TEXT.rowLabel}
          // The height is the row's own, not its entries': it is reserved
          className="flex h-6 min-w-0 items-center gap-2 overflow-hidden"
          data-testid="current-actions"
        >
          {shown.map(renderEntry)}
          {rest.length > 0 && (
            <button
              type="button"
              aria-label={ACTION_TEXT.moreLabel(rest.length)}
              aria-expanded={listOpen}
              aria-controls={listOpen ? listId : undefined}
              title={rest.map((e) => e.text).join("\n")}
              className="min-h-6 shrink-0 cursor-pointer border-none bg-transparent p-0 [font-family:inherit] text-xs text-description hover:brightness-125"
              onClick={() => setListOpen(!listOpen)}
              data-testid="current-actions-more"
            >
              {ACTION_TEXT.more(rest.length)}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
