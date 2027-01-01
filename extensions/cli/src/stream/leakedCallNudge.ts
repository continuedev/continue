import { LEAKED_CALL_NUDGE_SESSION_LIMIT } from "core/util/turnEnd.js";

/**
 * The setting and the session budget for the nudge sent when a reply is a
 * tool call written as text (H13). On by default: it is at most one extra
 * request per turn, at most LEAKED_CALL_NUDGE_SESSION_LIMIT per session, and
 * it runs nothing. `CONTINUE_NUDGE_LEAKED_CALLS=0` (or off, false, no) turns
 * it off.
 */
export const NUDGE_LEAKED_CALLS_ENV = "CONTINUE_NUDGE_LEAKED_CALLS";

let sent = 0;

export function leakedCallNudgeEnabled(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  const v = env[NUDGE_LEAKED_CALLS_ENV]?.trim().toLowerCase();
  return !(v === "0" || v === "off" || v === "false" || v === "no");
}

/** Whether another nudge may go out in this session. */
export function leakedCallNudgeAllowed(): boolean {
  return leakedCallNudgeEnabled() && sent < LEAKED_CALL_NUDGE_SESSION_LIMIT;
}

export function noteLeakedCallNudge(): void {
  sent++;
  turn.asked = true;
}

/** What the current turn did about calls written as text. */
let turn = { asked: false, unrun: false };

export function startTextCallTurn(): void {
  turn = { asked: false, unrun: false };
}

/** The turn ended on a call written as text, which did not run. */
export function noteUnrunTextCall(): void {
  turn.unrun = true;
}

export function textCallTurn(): Readonly<{ asked: boolean; unrun: boolean }> {
  return turn;
}

/**
 * What the person is told when the turn ends with the call still in text. It
 * speaks of the last reply only: earlier calls of the turn may have run.
 */
export function unrunTextCallMessage(): string {
  const asked = turn.asked
    ? " It was asked once to call the tool through the API and did not."
    : "";
  return `The model's last reply wrote a tool call as text, which did not run, so the task may be unfinished.${asked} Check what the run changed, then, before asking again, use a model that makes tool calls, or set \`toolDialect\` on the model in config.yaml to run replies that are only the call.`;
}

/** Said after a run whose model needed the nudge and then went on. */
export const TEXT_CALL_ASKED_MESSAGE =
  "The model wrote a tool call as text, which did not run. It was asked once to call the tool through the API.";

/** For tests. */
export function resetLeakedCallNudges(): void {
  sent = 0;
  startTextCallTurn();
}
