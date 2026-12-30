import { shortChatTitle, type AttentionEvent } from "core/util/attention";
import { isBoundaryReport } from "core/util/boundaryReports";
import { NOTIFY_WHEN_WAITING_DEFAULT } from "core/util/constants";
import {
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useSyncExternalStore,
} from "react";
import { useStore } from "react-redux";
import { useNavigate } from "react-router-dom";
import { IdeMessengerContext } from "../../context/IdeMessenger";
import { PROMPT_SELECTOR, useShowSession } from "../../hooks/useShowSession";
import { useWebviewListener } from "../../hooks/useWebviewListener";
import { useAppSelector } from "../../redux/hooks";
import { selectPlanCallToDecide } from "../../redux/selectors/selectPlanDecisions";
import {
  selectCurrentToolCalls,
  selectPendingToolCalls,
} from "../../redux/selectors/selectToolCalls";
import { selectRuntime, selectScopedRoot } from "../../redux/sessions/scope";
import { shownTitle } from "../../redux/sessions/sessionView";
import { waitOf } from "../../redux/sessions/status";
import type { RootState } from "../../redux/store";
import { mcpElicitationQueue } from "../../util/mcpElicitationQueue";
import { ROUTES } from "../../util/navigation";
import { useOpenQuestions } from "../QuestionPanel/useOpenQuestions";
import {
  LONG_TURN_MS,
  loopStoppedByItself,
  waitingItems,
} from "./hostAttention";
import { focusWaiting } from "./focusWaiting";
import { TARGETS } from "./waitingTargets";

/** A turn is over only when nothing has gone on for this long. */
const SETTLE_MS = 500;

function useEnabled(): boolean {
  return useAppSelector(
    (s) => s.config.config.ui?.notifyWhenWaiting ?? NOTIFY_WHEN_WAITING_DEFAULT,
  );
}

/**
 * Tells the editor what is waiting on the person and what has ended, when
 * `ui.notifyWhenWaiting` is on; the editor decides whether and when to notify
 * (core/util/attention.ts). Mounted once, by <ChatAnnouncer/>: this is the
 * window's part, and `useSessionHostAttention` each live session's.
 */
export function useHostAttention() {
  const ideMessenger = useContext(IdeMessengerContext);
  const navigate = useNavigate();
  const store = useStore<RootState>();
  const showSession = useShowSession();
  const enabled = useEnabled();
  const forms = useSyncExternalStore(
    mcpElicitationQueue.subscribe,
    mcpElicitationQueue.getSnapshot,
  );

  // Before the first report (a layout effect runs before every session's own
  // effects): this chat may have replaced one that reported
  useLayoutEffect(() => {
    ideMessenger.post("attention/notify", { state: "reset" });
  }, [ideMessenger]);

  // An MCP server's form is the window's: whichever chat is on screen shows it.
  // It is reported once, under the session it came up in.
  const reported = useRef(new Map<string, AttentionEvent>());
  useEffect(() => {
    const now = new Set(enabled ? forms.map((f) => f.requestId) : []);
    for (const [id, event] of reported.current) {
      if (now.has(id)) continue;
      ideMessenger.post("attention/notify", { ...event, state: "over" });
      reported.current.delete(id);
    }
    for (const id of now) {
      if (reported.current.has(id)) continue;
      const event: AttentionEvent = {
        kind: "question",
        state: "waiting",
        sessionId: store.getState().session.id,
        id,
      };
      reported.current.set(id, event);
      ideMessenger.post("attention/notify", event);
    }
  }, [forms, enabled, store, ideMessenger]);

  useWebviewListener(
    "focusWaitingPrompt",
    async ({ sessionId: wanted, kind }) => {
      const state = store.getState();
      const runtime = selectRuntime(state, wanted);
      // A form is on screen in any chat: no need to leave this one for it
      const isForm =
        kind === "question" &&
        mcpElicitationQueue.getSnapshot().length > 0 &&
        !["question", "plan"].includes(
          (runtime && waitOf(runtime)?.kind) ?? "",
        );
      if (runtime && wanted !== state.session.id && !isForm) {
        await showSession(wanted, TARGETS[kind]);
        return;
      }
      navigate(ROUTES.HOME);
      // After the chat has rendered; a closed session's prompt is not shown
      setTimeout(() => {
        const selector = TARGETS[kind];
        const target =
          selector && (wanted === state.session.id || isForm)
            ? document.querySelector<HTMLElement>(selector)
            : null;
        if (target) focusWaiting(target);
        else document.querySelector<HTMLElement>(PROMPT_SELECTOR)?.focus();
      }, 50);
    },
    [store, navigate, showSession],
  );
}

/**
 * One live session's part, on screen or not, keyed by the session: what it
 * reported stays reported when the person switches, and its turn goes on being
 * timed. When the session closes, what it waited for is over.
 */
export function useSessionHostAttention(sessionId: string) {
  const ideMessenger = useContext(IdeMessengerContext);
  const enabled = useEnabled();
  const root = (s: RootState) => selectScopedRoot(s, sessionId);
  const shown = useAppSelector((s) => s.session.id === sessionId);
  const chatTitle = useAppSelector((s) =>
    shortChatTitle(shownTitle(root(s).session)),
  );
  const title = shown ? undefined : chatTitle;
  const isStreaming = useAppSelector((s) => root(s).session.isStreaming);
  const loop = useAppSelector((s) => root(s).session.loop);
  const calls = useAppSelector((s) => selectCurrentToolCalls(root(s)));
  const pending = useAppSelector((s) => selectPendingToolCalls(root(s)));
  const planCall = useAppSelector((s) => selectPlanCallToDecide(root(s)));
  const { decisions } = useOpenQuestions(sessionId);
  const forms = useSyncExternalStore(
    mcpElicitationQueue.subscribe,
    mcpElicitationQueue.getSnapshot,
  );

  const reported = useRef(new Map<string, AttentionEvent>());
  const waitingPlan = !loop && !isStreaming ? planCall?.toolCallId : undefined;
  const waiting = enabled
    ? waitingItems({
        sessionId,
        isStreaming,
        pending,
        ...(decisions.length > 0
          ? { planCallId: waitingPlan }
          : !shown && { hiddenPlanCallId: waitingPlan }),
        loop,
        title,
      })
    : [];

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
      const before = reported.current.get(key);
      // Said again when the chat leaves the screen or comes back: the editor
      // keeps the item and its clock, and changes what the notice calls it
      if (!before || before.title !== event.title) {
        ideMessenger.post("attention/notify", event);
      }
    }
    reported.current = now;
  });
  useEffect(
    () => () => {
      for (const event of reported.current.values()) {
        ideMessenger.post("attention/notify", { ...event, state: "over" });
      }
      reported.current = new Map();
    },
    [ideMessenger],
  );

  // The turn in progress: whose it is, when it began, whether a loop drove it
  const turn = useRef<
    { key: string; at: number; inLoop: boolean; heldSince?: number } | undefined
  >(undefined);
  // Paused (redux/sessions/runControl.ts): the turn has not ended, it waits for Resume
  const paused = useAppSelector(
    (s) => root(s).session.run?.pausedAt !== undefined,
  );
  // What the person last asked. A boundary report is a user message too, but not a new turn
  const asked = useAppSelector((s) => {
    const typed = root(s).session.history.filter(
      (h) => h.message.role === "user" && !isBoundaryReport(h.message),
    );
    // A loaded session's messages may have no id: then count the messages
    return typed.at(-1)?.message.id ?? `#${typed.length}`;
  });
  const busy = isStreaming || calls.some((c) => c.status === "calling");
  const looping = !!loop && loop.status !== "stopped";
  const onHold =
    waiting.length > 0 || pending.length > 0 || (shown && forms.length > 0);

  useEffect(() => {
    // A new message is another turn
    if (turn.current?.key !== asked) turn.current = undefined;
    if (busy) {
      turn.current ??= { key: asked, at: Date.now(), inLoop: false };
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
          ...(title !== undefined && { title }),
        });
      }
    }, SETTLE_MS);
    return () => clearTimeout(settle);
  }, [
    busy,
    onHold,
    paused,
    looping,
    asked,
    sessionId,
    title,
    enabled,
    ideMessenger,
  ]);

  const lastLoop = useRef(loop?.status);
  useEffect(() => {
    const before = lastLoop.current;
    lastLoop.current = loop?.status;
    if (enabled && loopStoppedByItself(before, loop)) {
      ideMessenger.post("attention/notify", {
        kind: "loop-stopped",
        state: "done",
        sessionId,
        ...(title !== undefined && { title }),
      });
    }
  }, [loop, sessionId, title, enabled, ideMessenger]);
}
