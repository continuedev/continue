/**
 * The turn signal that was live when an apply started. Stop replaces
 * `streamAborter`, so a later read of the store would see a live signal and
 * start the turn again after the apply finished.
 */
const signals = new Map<string, AbortSignal>();

export function captureApplyTurnSignal(
  toolCallId: string,
  signal: AbortSignal,
): void {
  signals.set(toolCallId, signal);
}

export function applyTurnSignal(toolCallId: string): AbortSignal | undefined {
  return signals.get(toolCallId);
}

export function clearApplyTurnSignal(toolCallId: string): void {
  signals.delete(toolCallId);
}
