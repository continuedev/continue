import { useEffect, useMemo, useState } from "react";
import { useShowSession } from "../../hooks/useShowSession";
import { useAppSelector } from "../../redux/hooks";
import {
  selectHiddenWaits,
  type HiddenWait,
} from "../../redux/sessions/sessionView";
import { announce } from "../a11y/announcer";
import { ATTENTION_KIND_OF, TARGETS } from "../a11y/waitingTargets";
import { NoticeAction, NoticeBar } from "../mainInput/NoticeBar";

/** The words for each kind of wait. The title is all that comes from the chat. */
export function hiddenWaitText({ kind, title }: HiddenWait): string {
  switch (kind) {
    case "approval":
      return `“${title}” is waiting for your approval.`;
    case "question":
      return `“${title}” has a question for you.`;
    case "plan":
      return `“${title}” has a plan for you to look at.`;
    case "loop":
      return `The loop in “${title}” is waiting for you.`;
    case "hold":
      return `“${title}” holds a message until you decide about compaction.`;
  }
}

const keyOf = (w: HiddenWait) => `${w.sessionId}:${w.kind}:${w.id}`;

/** Dismissed waits, kept while the person moves between pages */
const dismissed = new Set<string>();
/** The wait a screen reader was last told about, likewise */
let announced: string | undefined;

/**
 * Says that a chat which is not on screen waits for the person, and opens it:
 * an approval is given with the call in view. One line whatever waits; the
 * others are counted, and come up when the first is answered or dismissed.
 */
export function HiddenSessionsNotice() {
  // As text, so that only a change of what waits renders this
  const json = useAppSelector((s) => JSON.stringify(selectHiddenWaits(s)));
  const [, setDismissals] = useState(0);
  const all = useMemo(() => JSON.parse(json) as HiddenWait[], [json]);
  const waits = all.filter((w) => !dismissed.has(keyOf(w)));
  const showSession = useShowSession();
  const first = waits[0];
  const text = first && hiddenWaitText(first);
  const key = first && keyOf(first);

  useEffect(() => {
    if (key === announced) return;
    announced = key;
    if (text) announce(text, "assertive");
  }, [key, text]);

  if (!first) return null;
  const kind = ATTENTION_KIND_OF[first.kind];
  return (
    <NoticeBar
      testId="hidden-session-waiting"
      onDismiss={() => {
        dismissed.add(keyOf(first));
        setDismissals((n) => n + 1);
      }}
    >
      <span className="min-w-0 break-words">
        {text}
        {waits.length > 1 && ` And ${waits.length - 1} more.`}
      </span>
      <NoticeAction
        testId="hidden-session-open"
        title={`Opens “${first.title}”`}
        onClick={() => void showSession(first.sessionId, kind && TARGETS[kind])}
      >
        Open
      </NoticeAction>
    </NoticeBar>
  );
}
