import type { AttentionEvent } from "core/util/attention";
import { isBoundaryReport } from "core/util/boundaryReports";
import { NOTIFY_WHEN_WAITING_DEFAULT } from "core/util/constants";
import { useContext, useEffect, useRef, useSyncExternalStore } from "react";
import { useNavigate } from "react-router-dom";
import { IdeMessengerContext } from "../../context/IdeMessenger";
import { useWebviewListener } from "../../hooks/useWebviewListener";
import { useAppSelector } from "../../redux/hooks";
import { selectPlanCallToDecide } from "../../redux/selectors/selectPlanDecisions";
import {
  selectCurrentToolCalls,
  selectPendingToolCalls,
} from "../../redux/selectors/selectToolCalls";
import { mcpElicitationQueue } from "../../util/mcpElicitationQueue";
import { ROUTES } from "../../util/navigation";
import { useOpenQuestions } from "../QuestionPanel/useOpenQuestions";
import {
  LONG_TURN_MS,
  loopStoppedByItself,
  waitingItems,
} from "./hostAttention";

/** A turn is over only when nothing has gone on for this long. */
const SETTLE_MS = 500;

const PROMPT = '[data-testid="editor-input-main"] [contenteditable="true"]';

/** Where "Show" puts the keyboard, by what is waiting. */
const TARGETS: Partial<Record<AttentionEvent["kind"], string>> = {
  approval: '[data-testid^="accept-tool-call-button-"]',
  question:
    '[data-testid="mcp-elicitation"] :is(input, select, textarea, button), [data-testid="needs-you-question"] button',
  "loop-waiting":
    '[data-testid="needs-you-accept-plan"], [data-testid="needs-you-tray"] :is(input, textarea, button)',
  "loop-stopped": '[data-testid="needs-you-tray"] button',
};

/**
 * Tells the editor what is waiting on the person and what has ended, when
 * `ui.notifyWhenWaiting` is on; the editor decides whether and when to notify
 * (core/util/attention.ts). Mounted once, by <ChatAnnouncer/>.
 */
export function useHostAttention() {
  const ideMessenger = useContext(IdeMessengerContext);
  const navigate = useNavigate();
  const enabled = useAppSelector(
    (s) => s.config.config.ui?.notifyWhenWaiting ?? NOTIFY_WHEN_WAITING_DEFAULT,
  );
  const sessionId = useAppSelector((s) => s.session.id);
  const isStreaming = useAppSelector((s) => s.session.isStreaming);
  const loop = useAppSelector((s) => s.session.loop);
  const calls = useAppSelector(selectCurrentToolCalls);
  const pending = useAppSelector(selectPendingToolCalls);
  const planCall = useAppSelector(selectPlanCallToDecide);
  const { decisions } = useOpenQuestions();
  const forms = useSyncExternalStore(
    mcpElicitationQueue.subscribe,
    mcpElicitationQueue.getSnapshot,
  );

  const reported = useRef(new Map<string, AttentionEvent>());
  const waiting = enabled
    ? waitingItems({
        sessionId,
        isStreaming,
        pending,
        questionIds: forms.map((f) => f.requestId),
        planCallId:
          !loop && !isStreaming && decisions.length > 0
            ? planCall?.toolCallId
            : undefined,
        loop,
      })
    : [];

  // Before the first report: this chat may have replaced one that reported
  useEffect(() => {
    reported.current = new Map();
    ideMessenger.post("attention/notify", { state: "reset" });
  }, [ideMessenger]);

  useEffect(() => {
    const now = new Map(
      waiting.map((e) => [`${e.sessionId}:${e.kind}:${e.id}`, e]),
    );
    for (const [key, event] of reported.current) {
      if (!now.has(key)) {
        ideMessenger.post("attention/notify", { ...event, state: "over" });
      }
    }
    for (const [key, event] of now) {
      if (!reported.current.has(key)) {
        ideMessenger.post("attention/notify", event);
      }
    }
    reported.current = now;
  });

  // The turn in progress: whose it is, when it began, whether a loop drove it
  const turn = useRef<
    { key: string; at: number; inLoop: boolean; heldSince?: number } | undefined
  >(undefined);
  // Paused (redux/sessions/runControl.ts): the turn has not ended, it waits for Resume
  const paused = useAppSelector((s) => s.session.run?.pausedAt !== undefined);
  // What the person last asked. A boundary report is a user message too, but not a new turn
  const asked = useAppSelector((s) => {
    const typed = s.session.history.filter(
      (h) => h.message.role === "user" && !isBoundaryReport(h.message),
    );
    // A loaded session's messages may have no id: then count the messages
    return typed.at(-1)?.message.id ?? `#${typed.length}`;
  });
  const turnKey = `${sessionId}:${asked}`;
  const busy = isStreaming || calls.some((c) => c.status === "calling");
  const looping = !!loop && loop.status !== "stopped";
  const onHold = waiting.length > 0 || pending.length > 0;

  useEffect(() => {
    // A new message, or another session, is another turn
    if (turn.current?.key !== turnKey) turn.current = undefined;
    if (busy) {
      turn.current ??= { key: turnKey, at: Date.now(), inLoop: false };
    }
    if (turn.current && looping) turn.current.inLoop = true;
    // The time spent paused is not time the turn took
    if (turn.current && paused) turn.current.heldSince ??= Date.now();
    if (turn.current && !paused && turn.current.heldSince !== undefined) {
      turn.current.at += Date.now() - turn.current.heldSince;
      turn.current.heldSince = undefined;
    }
    if (busy || onHold || paused || !turn.current) return;
    const settle = setTimeout(() => {
      const ended = turn.current;
      turn.current = undefined;
      if (
        enabled &&
        ended &&
        !ended.inLoop &&
        Date.now() - SETTLE_MS - ended.at >= LONG_TURN_MS
      ) {
        ideMessenger.post("attention/notify", {
          kind: "turn-ended",
          state: "done",
          sessionId,
        });
      }
    }, SETTLE_MS);
    return () => clearTimeout(settle);
  }, [
    busy,
    onHold,
    paused,
    looping,
    turnKey,
    sessionId,
    enabled,
    ideMessenger,
  ]);

  const lastLoop = useRef({ sessionId, status: loop?.status });
  useEffect(() => {
    const before = lastLoop.current;
    lastLoop.current = { sessionId, status: loop?.status };
    if (
      enabled &&
      before.sessionId === sessionId &&
      loopStoppedByItself(before.status, loop)
    ) {
      ideMessenger.post("attention/notify", {
        kind: "loop-stopped",
        state: "done",
        sessionId,
      });
    }
  }, [loop, sessionId, enabled, ideMessenger]);

  useWebviewListener(
    "focusWaitingPrompt",
    async ({ sessionId: wanted, kind }) => {
      navigate(ROUTES.HOME);
      // After the chat has rendered; another session's prompt is not shown
      setTimeout(() => {
        const target =
          wanted === sessionId
            ? document.querySelector<HTMLElement>(TARGETS[kind] ?? PROMPT)
            : null;
        (target ?? document.querySelector<HTMLElement>(PROMPT))?.focus();
      }, 50);
    },
    [sessionId, navigate],
  );
}
