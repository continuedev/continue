import { NOTIFY_ON_APPROVAL_DEFAULT } from "core/util/constants";
import { shortChatTitle, type AttentionEvent } from "core/util/attention";
import { useContext, useEffect, useRef, useState } from "react";
import { shallowEqual } from "react-redux";
import { IdeMessengerContext } from "../../context/IdeMessenger";
import { useAppSelector } from "../../redux/hooks";
import { selectPendingToolCalls } from "../../redux/selectors/selectToolCalls";
import { selectRuntime, selectScopedRoot } from "../../redux/sessions/scope";
import { noticeOf } from "../../redux/sessions/sessionView";
import {
  approvalNoticeText,
  decideApprovalAttention,
} from "./approvalAttention";
import { actionOf } from "./hostAttention";
import { ATTENTION_KIND_OF } from "./waitingTargets";

function isPanelVisible(): boolean {
  return typeof document === "undefined"
    ? true
    : document.visibilityState !== "hidden";
}

/** Tells the editor that what `event` said is answered or withdrawn */
function over({ kind, id, sessionId }: AttentionEvent): AttentionEvent {
  return { kind, id, sessionId, state: "over" };
}

/**
 * Tells the IDE to show a notice when one session waits for the person and the
 * chat panel is hidden. Mounted once for each live session, by <ChatAnnouncer/>.
 *
 * For the session on screen the notice is about an approval, names the tool
 * only and uses the `showToast` message. For one that is not, it is about
 * whatever that session waits for and names the session, and its "Show" opens
 * it: one notice from when the session starts waiting until it no longer does.
 * While the panel is visible the chat itself says so (HiddenSessionsNotice).
 *
 * Visibility is `document.visibilityState` alone: it is `hidden` when the
 * panel is on another tab, and a window blur is not used because a webview
 * reports no reliable blur when the person switches to another application.
 */
export function useApprovalAttention(sessionId: string) {
  const ideMessenger = useContext(IdeMessengerContext);
  // `ui.notifyWhenWaiting` takes this notice's place: one notice per call
  const enabled = useAppSelector(
    (s) =>
      (s.config.config.ui?.notifyOnApproval ?? NOTIFY_ON_APPROVAL_DEFAULT) &&
      !s.config.config.ui?.notifyWhenWaiting,
  );
  const shown = useAppSelector((s) => s.session.id === sessionId);
  const pending = useAppSelector((s) =>
    selectPendingToolCalls(selectScopedRoot(s, sessionId)),
  );
  const turn = useAppSelector((s) =>
    selectScopedRoot(s, sessionId).session.history.findLastIndex(
      (h) => h.message.role === "user",
    ),
  );
  const title = useAppSelector((s) =>
    shortChatTitle(selectRuntime(s, sessionId)?.title ?? ""),
  );
  const wait = useAppSelector((s) => {
    const runtime = selectRuntime(s, sessionId);
    return runtime && noticeOf(runtime);
  }, shallowEqual);
  const [visible, setVisible] = useState(isPanelVisible);
  const notifiedCalls = useRef(new Set<string>());
  const notifiedTurn = useRef<number | null>(null);

  useEffect(() => {
    const update = () => setVisible(isPanelVisible());
    document.addEventListener("visibilitychange", update);
    return () => document.removeEventListener("visibilitychange", update);
  }, []);

  useEffect(() => {
    if (!shown) return;
    const call = decideApprovalAttention({
      enabled,
      visible,
      pending: pending.map((c) => ({
        toolCallId: c.toolCallId,
        toolName: c.toolCall.function.name,
      })),
      notifiedCalls: notifiedCalls.current,
      turnNotified: notifiedTurn.current === turn,
    });
    if (!call) return;
    notifiedCalls.current.add(call.toolCallId);
    notifiedTurn.current = turn;
    ideMessenger.post("showToast", ["info", approvalNoticeText(call.toolName)]);
  }, [shown, enabled, visible, pending, turn, ideMessenger]);

  // Off screen: what the last notice said, and whether this wait had one
  const posted = useRef<AttentionEvent | undefined>(undefined);
  const noticed = useRef(false);
  useEffect(() => {
    if (!wait) noticed.current = false;
    if ((!wait || shown) && posted.current) {
      ideMessenger.post("attention/notify", over(posted.current));
      posted.current = undefined;
    }
    const kind = wait && ATTENTION_KIND_OF[wait.kind];
    if (!wait || !kind || shown || !enabled || visible || noticed.current) {
      return;
    }
    noticed.current = true;
    // The IDE was told about this call while the session was on screen
    if (notifiedCalls.current.has(wait.id)) return;
    notifiedCalls.current.add(wait.id);
    const call = pending.find((c) => c.toolCallId === wait.id);
    posted.current = {
      kind,
      state: "waiting",
      sessionId,
      id: wait.id,
      ...(call && { action: actionOf(call.toolCall.function.name) }),
      title,
      atOnce: true,
    };
    ideMessenger.post("attention/notify", posted.current);
  }, [wait, shown, enabled, visible, pending, title, sessionId, ideMessenger]);

  // A session that closes no longer waits
  useEffect(
    () => () => {
      if (posted.current) {
        ideMessenger.post("attention/notify", over(posted.current));
      }
    },
    [ideMessenger],
  );
}
