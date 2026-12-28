import { useEffect, useRef, useState } from "react";

/**
 * Time the person kept the agent waiting in this turn. A prompt for an
 * approval or an answer is not agent time: the spinner row stops the turn's
 * timer while one is open, and shows the wait on its own.
 *
 * Returns when the open prompt appeared (null when none is open) and the
 * time of the prompts already closed in this turn. A new turn starts over.
 */
export function useApprovalClock(
  open: boolean,
  turnStart: number | null,
): { since: number | null; closedMs: number } {
  const [since, setSince] = useState<number | null>(null);
  const [closedMs, setClosedMs] = useState(0);
  const sinceRef = useRef<number | null>(null);
  const turnRef = useRef<number | null>(turnStart);

  useEffect(() => {
    if (turnRef.current !== turnStart) {
      turnRef.current = turnStart;
      sinceRef.current = null;
      setSince(null);
      setClosedMs(0);
    }
    if (open && sinceRef.current === null) {
      sinceRef.current = Date.now();
      setSince(sinceRef.current);
    } else if (!open && sinceRef.current !== null) {
      const waited = Date.now() - sinceRef.current;
      sinceRef.current = null;
      setSince(null);
      setClosedMs((ms) => ms + waited);
    }
  }, [open, turnStart]);

  return { since, closedMs };
}
