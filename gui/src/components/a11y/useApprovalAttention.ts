import { NOTIFY_ON_APPROVAL_DEFAULT } from "core/util/constants";
import { useContext, useEffect, useRef, useState } from "react";
import { IdeMessengerContext } from "../../context/IdeMessenger";
import { useAppSelector } from "../../redux/hooks";
import { selectPendingToolCalls } from "../../redux/selectors/selectToolCalls";
import {
  approvalNoticeText,
  decideApprovalAttention,
} from "./approvalAttention";

function isPanelVisible(): boolean {
  return typeof document === "undefined"
    ? true
    : document.visibilityState !== "hidden";
}

/**
 * Tells the IDE to show a notice when a tool call waits for approval and the
 * chat panel is hidden, using the existing `showToast` message. The notice
 * names the tool only. Mounted once, by <ChatAnnouncer/>.
 *
 * Visibility is `document.visibilityState` alone: it is `hidden` when the
 * panel is on another tab, and a window blur is not used because a webview
 * reports no reliable blur when the person switches to another application.
 */
export function useApprovalAttention() {
  const ideMessenger = useContext(IdeMessengerContext);
  // `ui.notifyWhenWaiting` takes this notice's place: one notice per call
  const enabled = useAppSelector(
    (s) =>
      (s.config.config.ui?.notifyOnApproval ?? NOTIFY_ON_APPROVAL_DEFAULT) &&
      !s.config.config.ui?.notifyWhenWaiting,
  );
  const pending = useAppSelector(selectPendingToolCalls);
  const sessionId = useAppSelector((s) => s.session.id);
  const turn = useAppSelector((s) =>
    s.session.history.findLastIndex((h) => h.message.role === "user"),
  );
  const [visible, setVisible] = useState(isPanelVisible);
  const notifiedCalls = useRef(new Set<string>());
  const notifiedTurn = useRef<string | null>(null);
  const lastSession = useRef(sessionId);

  useEffect(() => {
    const update = () => setVisible(isPanelVisible());
    document.addEventListener("visibilitychange", update);
    return () => document.removeEventListener("visibilitychange", update);
  }, []);

  useEffect(() => {
    if (lastSession.current !== sessionId) {
      lastSession.current = sessionId;
      notifiedCalls.current.clear();
      notifiedTurn.current = null;
    }
    const turnKey = `${sessionId}:${turn}`;
    const call = decideApprovalAttention({
      enabled,
      visible,
      pending: pending.map((c) => ({
        toolCallId: c.toolCallId,
        toolName: c.toolCall.function.name,
      })),
      notifiedCalls: notifiedCalls.current,
      turnNotified: notifiedTurn.current === turnKey,
    });
    if (!call) return;
    notifiedCalls.current.add(call.toolCallId);
    notifiedTurn.current = turnKey;
    ideMessenger.post("showToast", ["info", approvalNoticeText(call.toolName)]);
  }, [enabled, visible, pending, sessionId, turn, ideMessenger]);
}
