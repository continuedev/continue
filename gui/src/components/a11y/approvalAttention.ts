export interface PendingApproval {
  toolCallId: string;
  toolName: string;
}

export interface ApprovalAttentionInput {
  /** `ui.notifyOnApproval`, already defaulted. */
  enabled: boolean;
  /** The person can see the panel (util/panelVisibility). */
  visible: boolean;
  /** Calls waiting for approval right now. */
  pending: readonly PendingApproval[];
  /** Calls this session already raised a notice for. */
  notifiedCalls: ReadonlySet<string>;
  /** This turn (since the last user message) already raised a notice. */
  turnNotified: boolean;
}

/**
 * The text of the notice. Names the tool only: arguments, paths and command
 * text can hold secrets.
 */
export function approvalNoticeText(toolName: string): string {
  const name = toolName.replace(/[^\w.:-]/g, "").slice(0, 60) || "a tool";
  return `Continuous is waiting for your approval: ${name}`;
}

/**
 * The one decision: which pending call, if any, earns a notice now. The first
 * pending approval of a turn, while the panel is hidden, once per call; later
 * calls in the same turn, answered calls and a visible panel earn none.
 */
export function decideApprovalAttention(
  input: ApprovalAttentionInput,
): PendingApproval | null {
  if (!input.enabled || input.visible || input.turnNotified) return null;
  return (
    input.pending.find((c) => !input.notifiedCalls.has(c.toolCallId)) ?? null
  );
}
