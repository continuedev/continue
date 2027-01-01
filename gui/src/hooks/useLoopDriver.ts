import { loopAutonomy } from "core/util/loopMode";
import { useEffect, useRef, useState } from "react";
import { useStore } from "react-redux";
import { useAppDispatch, useAppSelector } from "../redux/hooks";
import { RootState } from "../redux/store";
import { selectCurrentToolCalls } from "../redux/selectors/selectToolCalls";
import { selectTurnBusy } from "../redux/thunks/turnWaits";
import { selectLoopPolicy } from "../redux/selectors/selectAutoApproval";
import {
  selectRuntime,
  selectScopedRoot,
  withSession,
} from "../redux/sessions/scope";
import { mayStartRequest } from "../redux/sessions/runControl";
import { advanceLoop, syncLoopPolicy } from "../redux/thunks/loop";

/**
 * The step each session's loop is taking, by store. A step outlives the page
 * that started it: the driver of the next page must not take a second one
 * beside it.
 */
const steps = new WeakMap<object, Map<string, Promise<unknown>>>();

function stepsOf(store: object): Map<string, Promise<unknown>> {
  let of = steps.get(store);
  if (!of) steps.set(store, (of = new Map()));
  return of;
}

/**
 * Runs Loop mode for one session: whenever its loop is active and nothing is
 * going on (no stream, no tool call being generated, run or waiting, no
 * message of the person's about to be sent), take the next step. One step at
 * a time: a step resolves when the turn it started ends, and the next check
 * follows.
 *
 * It reads and drives the session `sessionId`, shown or parked: every step
 * runs under that session's scope, so a step started for a session that is
 * then switched away from goes on in that session.
 */
export function useLoopDriver(sessionId: string) {
  const dispatch = useAppDispatch();
  const store = useStore<RootState>();
  const loopOf = (state: RootState) => selectRuntime(state, sessionId)?.loop;
  const loopStatus = useAppSelector((s) => loopOf(s)?.status);
  const loopCurrent = useAppSelector((s) => loopOf(s)?.current);
  // A wave's workers finish by themselves; the step after the last one
  // starts what is next
  const loopParallel = useAppSelector((s) => loopOf(s)?.parallel);
  // A turn that waits to send again is not over
  const isBusy = useAppSelector((s) =>
    selectTurnBusy(selectScopedRoot(s, sessionId)),
  );
  const toolBusy = useAppSelector((s) =>
    selectCurrentToolCalls(selectScopedRoot(s, sessionId)).some(
      (tc) =>
        tc.status === "generating" ||
        tc.status === "generated" ||
        tc.status === "calling",
    ),
  );
  // The person's own queued messages go first, as at any turn end
  const personQueued = useAppSelector((s) => {
    const runtime = selectRuntime(s, sessionId);
    return (
      !!runtime &&
      !runtime.isQueuePaused &&
      runtime.queuedMessages.some((m) => !m.loopAnswerId)
    );
  });
  // Unattended: when the wait for answers runs out, take a step anyway
  const waitingSince = useAppSelector((s) => loopOf(s)?.waitingSince);
  const hasLoop = useAppSelector((s) => !!loopOf(s));
  // The Plan edits and Questions levels the loop follows
  const policyKey = useAppSelector((s) =>
    JSON.stringify(selectLoopPolicy(selectScopedRoot(s, sessionId))),
  );
  // Paused (runControl.ts): the step in flight finishes, the next one waits
  // for Resume
  const paused = useAppSelector((s) => {
    const runtime = selectRuntime(s, sessionId);
    return !!runtime && !mayStartRequest(runtime);
  });
  const busy = useRef(false);
  const [tick, setTick] = useState(0);

  const takeStep = () => {
    const under = stepsOf(store);
    const step = dispatch(withSession(sessionId, advanceLoop())).finally(() => {
      if (under.get(sessionId) === step) under.delete(sessionId);
    });
    under.set(sessionId, step);
    return step;
  };

  const active = loopStatus === "running" || loopStatus === "replanning";
  const ready = active && !isBusy && !toolBusy && !personQueued && !paused;

  useEffect(() => {
    if (!ready || busy.current) return;
    const underWay = stepsOf(store).get(sessionId);
    if (underWay) {
      // Started by a driver that is gone: look again once it has ended
      let here = true;
      void underWay.finally(() => here && setTick((t) => t + 1));
      return () => {
        here = false;
      };
    }
    busy.current = true;
    const before = loopOf(store.getState());
    void takeStep().finally(() => {
      busy.current = false;
      // Check again only if the step changed something, so a step that has
      // nothing to do cannot spin
      if (loopOf(store.getState()) !== before) setTick((t) => t + 1);
    });
  }, [ready, loopCurrent, loopParallel, tick, sessionId, dispatch, store]);

  useEffect(() => {
    if (loopStatus !== "waiting" || !waitingSince || paused) return;
    const loop = loopOf(store.getState());
    if (!loop) return;
    const wait = loopAutonomy(loop).waitTimeoutMs;
    if (wait <= 0) return;
    const due = new Date(waitingSince).getTime() + wait - Date.now();
    const timer = setTimeout(
      () => {
        if (busy.current || stepsOf(store).has(sessionId)) return;
        busy.current = true;
        void takeStep().finally(() => {
          busy.current = false;
          setTick((t) => t + 1);
        });
      },
      Math.max(0, due),
    );
    return () => clearTimeout(timer);
  }, [loopStatus, waitingSince, policyKey, paused, sessionId, dispatch, store]);

  // Moving Plan edits or Questions in the toolbar changes the running loop
  useEffect(() => {
    if (hasLoop) void dispatch(withSession(sessionId, syncLoopPolicy()));
  }, [hasLoop, policyKey, sessionId, dispatch]);
}
