/**
 * How a terminal command's status line is drawn.
 *
 * `exited` is a command that ran and ended with a non-zero exit code: the tool
 * did its job and the program said no (a failing test, grep with no match), so
 * it is shown as a warning. `failed` is a command that could not run or was cut
 * short: it timed out, it was stopped as a runaway, or the call itself errored.
 */
export type TerminalStatusType =
  "running" | "completed" | "exited" | "failed" | "background";

/** The status core writes for a command that ended with a non-zero code. */
const EXIT_CODE_STATUS = /^Command failed with exit code (-?\d+)\b/;

/** The non-zero exit code a status line reports, or undefined when it has none. */
export function exitCodeOf(
  statusMessage: string | undefined,
): number | undefined {
  const m = EXIT_CODE_STATUS.exec(statusMessage ?? "");
  if (!m) return undefined;
  const code = Number(m[1]);
  return code === 0 ? undefined : code;
}

/**
 * The type to draw. A running command is running; a non-zero exit is `exited`
 * (whatever the tool call's own status says, since a throwing path reports the
 * same message); any other message with "failed" is `failed`; "background" is
 * `background`; otherwise the caller's own `fallback` stands.
 */
export function terminalStatusType(
  statusMessage: string | undefined,
  fallback: TerminalStatusType,
  isRunning = false,
): TerminalStatusType {
  if (isRunning) return "running";
  if (exitCodeOf(statusMessage) !== undefined) return "exited";
  if (statusMessage?.includes("failed")) return "failed";
  if (/timed out|^Command stopped/.test(statusMessage ?? "")) return "failed";
  if (/^Command finished/.test(statusMessage ?? "")) return "completed";
  if (statusMessage?.includes("background")) return "background";
  return fallback;
}
