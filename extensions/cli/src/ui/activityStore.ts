import type { StepInfo } from "./activityStatus.js";

type DataKind = "thinking" | "writing" | "tool-call";

/**
 * What the model's request in flight has delivered, for the spinner row. The
 * stream feeds it on every chunk, so it keeps plain numbers and tells its
 * listeners only when the step changes: the row reads the numbers on its own
 * one second clock and does not draw once per chunk.
 */
export class ActivityStore {
  private step: StepInfo;
  private listeners = new Set<() => void>();
  private arriveWhole = false;

  constructor(now: number = Date.now()) {
    this.step = { kind: "between", since: now, chars: 0 };
  }

  /** A model request starts (or the turn does): waiting for its first data. */
  begin(now: number = Date.now(), toolCallsArriveWhole = this.arriveWhole) {
    this.arriveWhole = toolCallsArriveWhole;
    this.step = {
      kind: "waiting",
      since: now,
      chars: 0,
      ...(toolCallsArriveWhole ? { toolCallsArriveWhole } : {}),
    };
    this.notify();
  }

  /** The model's reply has ended: its tool calls are checked and run next. */
  end(now: number = Date.now()) {
    this.step = {
      kind: "between",
      since: now,
      chars: 0,
      ...(this.arriveWhole ? { toolCallsArriveWhole: true } : {}),
    };
    this.notify();
  }

  /** `chars` more characters of `kind` arrived. */
  data(
    kind: DataKind,
    chars: number,
    now: number = Date.now(),
    callName?: string,
  ) {
    const s = this.step;
    const changed =
      s.kind !== kind ||
      (kind === "tool-call" && !!callName && s.callName !== callName);
    if (changed) {
      this.step = {
        kind,
        since: now,
        chars,
        lastDataAt: now,
        ...(callName ? { callName } : {}),
        ...(this.arriveWhole ? { toolCallsArriveWhole: true } : {}),
      };
      this.notify();
      return;
    }
    s.chars += chars;
    s.lastDataAt = now;
    if (callName) s.callName = callName;
  }

  /**
   * A chunk of the request arrived, whatever it carried: a prompt-reading
   * update, a signature, a usage count. The server is sending, so the silence
   * starts over; the step and its count stay as they are.
   */
  heard(now: number = Date.now()) {
    if (this.step.kind !== "between") this.step.lastDataAt = now;
  }

  /** A copy of the step as it is now. */
  snapshot(): StepInfo {
    return { ...this.step };
  }

  /** Called when the step changes; returns the way to stop listening. */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private notify() {
    for (const l of this.listeners) l();
  }
}
