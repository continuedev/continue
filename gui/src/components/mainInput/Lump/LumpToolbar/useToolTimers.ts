import { useEffect, useState } from "react";
import { useStore } from "react-redux";
import { isPaused, timerClock } from "../../../../redux/sessions/runControl";

import { useAppDispatch, useAppSelector } from "../../../../redux/hooks";
import { selectPendingToolCalls } from "../../../../redux/selectors/selectToolCalls";
import {
  selectScopedRoot,
  withSession,
} from "../../../../redux/sessions/scope";
import type { RootState } from "../../../../redux/store";
import { lapseToolCallThunk } from "../../../../redux/thunks/lapseToolCall";
import { pinToShown } from "../../../../redux/thunks/sendSessionInput";
import { startToolTimersThunk } from "../../../../redux/thunks/startToolTimers";
import { findAllCurToolCallsByStatus } from "../../../../redux/util";

/** How often a running countdown redraws and checks for the end of its window. */
const TICK_MS = 250;

/**
 * Runs the decision timers (core decisionTimer.ts) for the waiting asks: starts
 * a window on each one that should have it, redraws once a quarter second
 * while any is running, and refuses the ones whose window has ended. The time
 * is returned so a row can show how much is left.
 *
 * Nothing here runs while no ask is waiting or no window is set, and a
 * countdown the person stopped (Keep waiting) is never touched again. While the
 * session is paused the countdowns stand still, and the time returned is the
 * time the pause began.
 */
export function useToolTimers(): number {
  const dispatch = useAppDispatch();
  const pending = useAppSelector(selectPendingToolCalls);
  const configured = useAppSelector((s) => {
    const t = s.ui.policyExtras?.timer;
    return !!t && Object.keys(t).length > 0;
  });
  const paused = useAppSelector((s) => isPaused(s.session));
  const [now, setNow] = useState(() => Date.now());

  const ids = pending.map((p) => p.toolCallId).join(",");
  useEffect(() => {
    if (configured && ids && !paused) {
      void dispatch(pinToShown(startToolTimersThunk()));
    }
  }, [configured, ids, paused, dispatch]);

  const running =
    !paused && pending.some((p) => p.askTimer && !p.askTimer.kept);
  useEffect(() => {
    if (!running) return;
    setNow(Date.now());
    const handle = setInterval(() => setNow(Date.now()), TICK_MS);
    return () => clearInterval(handle);
  }, [running]);

  useEffect(() => {
    if (paused) return;
    for (const p of pending) {
      const t = p.askTimer;
      if (!t || t.kept) continue;
      if (t.startedAt + t.seconds * 1000 <= now) {
        // A lapse can approve a call and start the turn after it: that turn
        // belongs to the session whose call it is
        void dispatch(
          pinToShown(lapseToolCallThunk({ toolCallId: p.toolCallId })),
        );
      }
    }
  }, [now, pending, paused, dispatch]);

  return useAppSelector((s) => timerClock(s.session, now));
}

/** The asks waiting in a session, read from its own runtime */
function waitingAsks(root: RootState, sessionId: string) {
  return findAllCurToolCallsByStatus(
    selectScopedRoot(root, sessionId).session.history,
    "generated",
  );
}

/**
 * The decision timers of a session that is not on screen. The toolbar runs
 * them for the session that is shown (`useToolTimers`, which also redraws the
 * countdown); a parked session has no toolbar, so a window on its waiting asks
 * would never start, and an ask that should lapse would wait for a person who
 * is looking elsewhere. Runs under that session's scope.
 */
export function useParkedToolTimers(sessionId: string, enabled: boolean) {
  const dispatch = useAppDispatch();
  const store = useStore<RootState>();
  const configured = useAppSelector((s) => {
    const t = s.ui.policyExtras?.timer;
    return !!t && Object.keys(t).length > 0;
  });
  // Paused: no window starts or ends until Resume
  const paused = useAppSelector((s) =>
    isPaused(selectScopedRoot(s, sessionId).session),
  );
  const running = enabled && !paused;
  // Primitives only: a selector that built an array would be a new value on
  // every change of the store
  const ids = useAppSelector((s) =>
    waitingAsks(s, sessionId)
      .map((p) => p.toolCallId)
      .join(","),
  );
  // When the first running window ends, if one is running
  const deadline = useAppSelector((s) => {
    let first: number | undefined;
    for (const p of waitingAsks(s, sessionId)) {
      const t = p.askTimer;
      if (!t || t.kept) continue;
      const end = t.startedAt + t.seconds * 1000;
      if (first === undefined || end < first) first = end;
    }
    return first;
  });

  useEffect(() => {
    if (running && configured && ids) {
      void dispatch(withSession(sessionId, startToolTimersThunk()));
    }
  }, [running, configured, ids, sessionId, dispatch]);

  // A timer that fires a hair early finds nothing due: look again
  const [again, setAgain] = useState(0);
  useEffect(() => {
    if (!running || deadline === undefined) return;
    const timer = setTimeout(
      () => {
        const now = Date.now();
        let lapsed = false;
        for (const p of waitingAsks(store.getState(), sessionId)) {
          const t = p.askTimer;
          if (!t || t.kept || t.startedAt + t.seconds * 1000 > now) continue;
          lapsed = true;
          void dispatch(
            withSession(
              sessionId,
              lapseToolCallThunk({ toolCallId: p.toolCallId }),
            ),
          );
        }
        if (!lapsed) setAgain((n) => n + 1);
      },
      Math.max(0, deadline - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [running, deadline, again, sessionId, dispatch, store]);
}
