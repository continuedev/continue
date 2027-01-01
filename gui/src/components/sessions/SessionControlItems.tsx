import { Menu, MenuButton, MenuItem, MenuItems } from "@headlessui/react";
import {
  ArrowTopRightOnSquareIcon,
  EllipsisHorizontalIcon,
  PauseIcon,
  PlayIcon,
  StopIcon,
} from "@heroicons/react/24/outline";
import type { ComponentType, SVGProps } from "react";
import { shallowEqual } from "react-redux";
import { useAppDispatch, useAppSelector } from "../../redux/hooks";
import { pauseSession, resumeSession } from "../../redux/sessions/runControl";
import { withSession } from "../../redux/sessions/scope";
import { selectSessionControls } from "../../redux/sessions/sessionView";
import { stopSession } from "../../redux/sessions/stopSession";

export const MENU_CLASS =
  "z-[200000] flex w-max max-w-80 min-w-40 flex-col rounded border border-solid border-border bg-vsc-input-background py-1 shadow-md outline-none";

export const MENU_ITEM_CLASS =
  "flex w-full cursor-pointer flex-col items-start gap-0.5 border-none bg-transparent px-2 py-1 text-left text-xs text-foreground data-[focus]:bg-list-active data-[focus]:text-list-active-foreground data-[disabled]:cursor-default data-[disabled]:opacity-50";

function Item(props: {
  testId: string;
  label: string;
  detail: string;
  Icon: ComponentType<SVGProps<SVGSVGElement>>;
  onClick: () => void;
}) {
  return (
    <MenuItem>
      <button
        type="button"
        data-testid={props.testId}
        className={MENU_ITEM_CLASS}
        title={props.detail}
        onClick={props.onClick}
      >
        <span className="flex items-center gap-2">
          <props.Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
          {props.label}
        </span>
      </button>
    </MenuItem>
  );
}

/**
 * The menu items that control one live session, on screen or not: Open, Pause,
 * Resume and Stop, each shown only when it would do something. Each acts on
 * `sessionId`. Stop is never the first item, so a held Enter that opened the
 * menu cannot stop the agent.
 */
export function SessionControlItems({
  sessionId,
  onOpen,
}: {
  sessionId: string;
  /** Absent: the session is the one on screen */
  onOpen?: () => void;
}) {
  const dispatch = useAppDispatch();
  const can = useAppSelector(
    (s) => selectSessionControls(s, sessionId),
    shallowEqual,
  );
  return (
    <>
      {onOpen && (
        <Item
          testId="session-open"
          label="Open"
          detail="Shows this chat"
          Icon={ArrowTopRightOnSquareIcon}
          onClick={onOpen}
        />
      )}
      {can.pause && (
        <Item
          testId="session-pause"
          label="Pause"
          detail="What is running finishes, then the chat waits for Resume"
          Icon={PauseIcon}
          onClick={() =>
            dispatch(withSession(sessionId, (d) => void d(pauseSession())))
          }
        />
      )}
      {can.resume && (
        <Item
          testId="session-resume"
          label="Resume"
          detail="Carries on from where the chat paused"
          Icon={PlayIcon}
          onClick={() =>
            void dispatch(withSession(sessionId, (d) => d(resumeSession())))
          }
        />
      )}
      {can.stop && (
        <Item
          testId="session-stop"
          label="Stop"
          detail="Ends what is running or waiting in this chat now. What it wrote is kept"
          Icon={StopIcon}
          onClick={() => void dispatch(withSession(sessionId, stopSession()))}
        />
      )}
    </>
  );
}

/** The "..." button on a row of the session list, for a live session */
export function SessionControlMenu({
  sessionId,
  title,
  onOpen,
}: {
  sessionId: string;
  title: string;
  onOpen: () => void;
}) {
  return (
    <Menu>
      {({ open }) => (
        <>
          <MenuButton
            aria-label={`Control ${title}`}
            title="Open, pause, resume or stop"
            data-testid="session-controls"
            className="flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded border-none bg-transparent p-0.5 text-inherit opacity-70 hover:opacity-100 focus-visible:outline focus-visible:outline-1 focus-visible:outline-border-focus"
          >
            <EllipsisHorizontalIcon width={16} height={16} aria-hidden="true" />
          </MenuButton>
          {open && (
            <MenuItems
              anchor="bottom end"
              data-testid="session-controls-menu"
              className={MENU_CLASS}
            >
              <SessionControlItems sessionId={sessionId} onOpen={onOpen} />
            </MenuItems>
          )}
        </>
      )}
    </Menu>
  );
}
