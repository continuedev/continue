import {
  ArrowPathIcon,
  CheckIcon,
  ClockIcon,
  ExclamationTriangleIcon,
  HandRaisedIcon,
  PauseIcon,
  StopIcon,
} from "@heroicons/react/24/outline";
import type { SessionStatus as StoredStatus } from "core";
import type { ComponentType, SVGProps } from "react";
import { useAppSelector } from "../../redux/hooks";
import {
  selectLiveStatus,
  selectQueuedAhead,
  type ShownStatus,
} from "../../redux/sessions/sessionView";

interface Look {
  /** Alive in this window: what it does now */
  label: string;
  /**
   * Not alive in this window: another window may be running it, or the one that
   * did was closed. Only for a status that can no longer be vouched for.
   */
  last?: string;
  /** One shape for each status, so the colour is never the only signal */
  Icon: ComponentType<SVGProps<SVGSVGElement>>;
  color: string;
}

const LOOKS: Record<Exclude<ShownStatus, "new">, Look> = {
  working: {
    label: "Working",
    last: "Was working",
    Icon: ArrowPathIcon,
    color: "text-link",
  },
  pausing: { label: "Pausing", Icon: PauseIcon, color: "text-link" },
  "needs-you": {
    label: "Needs you",
    last: "Was waiting for you",
    Icon: HandRaisedIcon,
    color: "text-warning",
  },
  queued: {
    label: "Queued",
    last: "Had queued messages",
    Icon: ClockIcon,
    color: "text-description",
  },
  paused: {
    label: "Paused",
    last: "Was paused",
    Icon: PauseIcon,
    color: "text-description",
  },
  failed: {
    label: "Failed",
    Icon: ExclamationTriangleIcon,
    color: "text-error",
  },
  stopped: { label: "Stopped", Icon: StopIcon, color: "text-description" },
  done: { label: "Done", Icon: CheckIcon, color: "text-success" },
};

export interface SessionStatusView {
  status: ShownStatus;
  live: boolean;
  /** Undefined for a chat with nothing in it, which has no badge */
  label: string | undefined;
  /** What the tooltip adds to the label */
  detail?: string;
}

/**
 * A session's status as a tab or a row shows it: derived when it is alive in
 * this window, else the one last saved with it.
 */
export function useSessionStatus(
  sessionId: string | undefined,
  stored?: StoredStatus,
): SessionStatusView | undefined {
  const liveStatus = useAppSelector((s) => selectLiveStatus(s, sessionId));
  const ahead = useAppSelector((s) => selectQueuedAhead(s, sessionId));
  const status = liveStatus ?? stored;
  if (!status) return undefined;
  const live = liveStatus !== undefined;
  const look = status === "new" ? undefined : LOOKS[status];
  if (status === "queued" && ahead !== undefined) {
    return {
      status,
      live,
      label: ahead > 0 ? `Queued, ${ahead} ahead` : "Queued, next",
      detail: "It sends its next request when another one ends, or when opened",
    };
  }
  return {
    status,
    live,
    label: live ? look?.label : (look?.last ?? look?.label),
  };
}

/** `compact` shows the icon alone; its name is in the tooltip and read aloud */
export function SessionStatusBadge({
  view,
  compact = false,
}: {
  view: SessionStatusView | undefined;
  compact?: boolean;
}) {
  if (!view?.label || view.status === "new") return null;
  const { Icon, color } = LOOKS[view.status];
  const icon = (
    <Icon
      aria-hidden="true"
      className={`h-3 w-3 shrink-0 ${color} ${
        view.live && view.status === "working"
          ? "animate-spin-slow motion-reduce:animate-none"
          : ""
      }`}
    />
  );
  const shared = {
    "data-testid": "session-status",
    "data-status": view.status,
    title: view.live
      ? [view.label, view.detail].filter(Boolean).join(". ")
      : `${view.label} when it was last saved. It is not open in this window.`,
  };
  return compact ? (
    <span
      {...shared}
      role="img"
      aria-label={view.label}
      className="mr-1 flex shrink-0 items-center"
    >
      {icon}
    </span>
  ) : (
    <span
      {...shared}
      className="flex shrink-0 items-center gap-1 text-xs whitespace-nowrap text-description"
    >
      {icon}
      {view.label}
    </span>
  );
}
