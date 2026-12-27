import { actionKind, actionLabel } from "core/tools/actionText";
import { useEffect, useState } from "react";
import { useAppDispatch, useAppSelector } from "../../../redux/hooks";
import { selectCurrentToolCalls } from "../../../redux/selectors/selectToolCalls";
import {
  keepWaiting,
  type PendingWait,
} from "../../../redux/slices/sessionSlice";
import { askToStopResponse } from "../../../redux/thunks/interruptConfirm";
import { stopResponseThunk } from "../../../redux/thunks/paletteCommands";
import { boundText, OTHER_BOUND_MS } from "../../../redux/thunks/toolCheck";
import { toolCallProgress } from "../../../util/streamActivity";

const TICK_MS = 500;

/**
 * A request to the extension that has not answered within its bound: what is
 * waiting, and the person's choice. Nothing is ended without it: Keep waiting
 * asks again after another bound, Stop is the toolbar's Stop.
 */
export function OverdueWaits() {
  const waits = useAppSelector((state) => state.session.pendingWaits);
  const calls = useAppSelector(selectCurrentToolCalls);
  const dispatch = useAppDispatch();
  const [now, setNow] = useState(() => Date.now());
  const waiting = !!waits?.length;

  useEffect(() => {
    if (!waiting) return;
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), TICK_MS);
    return () => clearInterval(id);
  }, [waiting]);

  /** The sentence, or nothing for a call that is over (stopped) */
  const sentence = ({ id, kind }: PendingWait): string | undefined => {
    if (kind === "compile") {
      return `The extension has not finished preparing the request after ${boundText("compile")}. It has not been sent to the model.`;
    }
    const call = calls.find((c) => c.toolCallId === id);
    if (call?.status !== "calling") return undefined;
    const { target } = toolCallProgress(call);
    const action = [actionLabel(call, actionKind(call)), target]
      .filter(Boolean)
      .join(" · ");
    return `${action} has not returned after ${boundText("call")}. It may still be running.`;
  };

  return (
    <>
      {waits?.map((wait) => {
        const text = now >= wait.askAt ? sentence(wait) : undefined;
        if (!text) return null;
        return (
          <div
            key={wait.id}
            role="status"
            data-testid="overdue-wait"
            className="order-5 flex basis-full flex-wrap items-center gap-x-2 text-xs"
          >
            <span className="min-w-0 grow basis-48 text-description">
              {text}
            </span>
            <button
              type="button"
              onClick={() =>
                dispatch(
                  keepWaiting({
                    id: wait.id,
                    askAt: Date.now() + OTHER_BOUND_MS[wait.kind],
                  }),
                )
              }
              className="min-h-6 cursor-pointer border-none bg-transparent px-1.5 text-2xs hover:brightness-125"
            >
              <span className="text-description">Keep waiting</span>
            </button>
            <button
              type="button"
              data-testid="overdue-wait-stop"
              // As the toolbar's Stop: it asks first only while a tool runs
              onClick={() =>
                void dispatch(
                  calls.some((c) => c.status === "calling")
                    ? askToStopResponse()
                    : stopResponseThunk(),
                )
              }
              className="min-h-6 cursor-pointer border-none bg-transparent px-1.5 text-2xs hover:brightness-125"
            >
              <span className="text-description">Stop</span>
            </button>
          </div>
        );
      })}
    </>
  );
}
