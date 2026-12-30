import { Menu, MenuButton, MenuItem, MenuItems } from "@headlessui/react";
import {
  EllipsisHorizontalIcon,
  PencilSquareIcon,
  Square2StackIcon,
} from "@heroicons/react/24/outline";
import { useId } from "react";
import { useForkCostLine } from "../../hooks/useForkCostLine";
import { useAppDispatch, useAppSelector } from "../../redux/hooks";
import { forkSessionThunk } from "../../redux/thunks/forkSession";
import {
  MENU_CLASS,
  MENU_ITEM_CLASS as ITEM_CLASS,
  SessionControlItems,
} from "../sessions/SessionControlItems";

/** The menu's items, mounted only while it is open. */
function TabActionsItems({
  sessionId,
  isActive,
  onRename,
  onOpen,
}: {
  sessionId?: string;
  isActive: boolean;
  onRename?: () => void;
  onOpen?: () => void;
}) {
  const dispatch = useAppDispatch();
  const isStreaming = useAppSelector((s) => s.session.isStreaming);
  const openHasHistory = useAppSelector((s) => s.session.history.length > 0);
  // The cost line needs the session's ledger, which only the open one has
  const line = useForkCostLine(undefined, isActive);
  const descriptionId = useId();
  const canFork = isActive ? openHasHistory && !isStreaming : !!sessionId;

  return (
    <MenuItems
      anchor="bottom start"
      data-testid="tab-actions-menu"
      className={MENU_CLASS}
    >
      {sessionId && (
        <SessionControlItems
          sessionId={sessionId}
          onOpen={isActive ? undefined : onOpen}
        />
      )}
      <MenuItem disabled={!canFork}>
        <button
          type="button"
          data-testid="fork-session-item"
          className={ITEM_CLASS}
          aria-label="Fork session"
          aria-describedby={line ? descriptionId : undefined}
          onClick={() =>
            void dispatch(
              forkSessionThunk(isActive ? {} : { sessionId: sessionId! }),
            )
          }
        >
          <span className="flex items-center gap-2">
            <Square2StackIcon className="h-4 w-4 shrink-0" aria-hidden="true" />
            Fork session
          </span>
          {line && (
            <span
              id={descriptionId}
              className="pl-6 text-[10px] whitespace-normal text-description-muted"
            >
              {line}
            </span>
          )}
        </button>
      </MenuItem>
      {onRename && (
        <MenuItem disabled={!sessionId}>
          <button
            type="button"
            data-testid="rename-session-item"
            className={ITEM_CLASS}
            aria-label="Rename session"
            onClick={onRename}
          >
            <span className="flex items-center gap-2">
              <PencilSquareIcon
                className="h-4 w-4 shrink-0"
                aria-hidden="true"
              />
              Rename session
            </span>
          </button>
        </MenuItem>
      )}
    </MenuItems>
  );
}

/**
 * The "..." menu on a session tab: Open, and for a live session Pause, Resume
 * and Stop (each when it would do something); Fork session, which copies the tab's
 * session into a new one and opens it in a new tab. For the open session the
 * item says what the fork's first message re-reads and costs.
 */
export function TabActionsMenu({
  title,
  sessionId,
  isActive,
  onRename,
  onOpen,
}: {
  title: string;
  sessionId?: string;
  isActive: boolean;
  onRename?: () => void;
  onOpen?: () => void;
}) {
  return (
    <Menu>
      {({ open }) => (
        <>
          <MenuButton
            aria-label={`Actions for ${title}`}
            data-testid="tab-actions-button"
            onClick={(e: React.MouseEvent) => e.stopPropagation()}
            className="ml-1 flex h-4 w-4 shrink-0 cursor-pointer items-center justify-center rounded border-none bg-transparent p-0.5 text-inherit opacity-70 hover:opacity-100 focus-visible:outline focus-visible:outline-1 focus-visible:outline-border-focus"
          >
            <EllipsisHorizontalIcon width={12} height={12} aria-hidden="true" />
          </MenuButton>
          {open && (
            <TabActionsItems
              sessionId={sessionId}
              isActive={isActive}
              onRename={onRename}
              onOpen={onOpen}
            />
          )}
        </>
      )}
    </Menu>
  );
}
