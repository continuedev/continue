import type { AttentionEvent, AttentionKind } from "core/util/attention";
import type { SessionWait } from "../../redux/sessions/status";

/** Where "Show" and "Open" put the keyboard, by what is waiting. */
export const TARGETS: Partial<Record<AttentionKind, string>> = {
  approval: '[data-testid^="accept-tool-call-button-"]',
  question:
    '[data-testid="mcp-elicitation"] :is(input, select, textarea, button), [data-testid="needs-you-question"] button',
  plan: '[data-testid="plan-card-build"]',
  "loop-waiting":
    '[data-testid="needs-you-accept-plan"], [data-testid="needs-you-tray"] :is(input, textarea, button)',
  "loop-stopped": '[data-testid="needs-you-tray"] button',
};

/** What a session's wait is called in the editor's notifications */
export const ATTENTION_KIND_OF: Record<
  SessionWait["kind"],
  AttentionEvent["kind"] | undefined
> = {
  approval: "approval",
  question: "question",
  plan: "plan",
  loop: "loop-waiting",
  // Known to this panel only: the notice in the chat names it
  hold: undefined,
};
