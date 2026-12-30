/**
 * What happens to the session you leave when you open another one
 * (`ui.sessionsOnSwitch`, plans/design/session-runtime.md section 4.1):
 * - `keep`: it goes on in the background;
 * - `pause`: what runs now finishes, and nothing new is sent until Resume;
 * - `stop` (default): its work is stopped, after a question on most paths
 *   (`stopsUnasked` in the GUI's `sessions/switch.ts` names the others);
 * - `ask`: a question each time, with the three choices above.
 */
export type SessionSwitch = "keep" | "pause" | "stop" | "ask";

export const SESSION_SWITCH_DEFAULT: SessionSwitch = "stop";

export const SESSION_SWITCH_OPTIONS: readonly {
  value: SessionSwitch;
  label: string;
  /** One plain sentence for Settings */
  description: string;
}[] = [
  {
    value: "keep",
    label: "Keep running",
    description:
      "The chat you leave goes on in the background; two chats working at once can edit the same files.",
  },
  {
    value: "pause",
    label: "Pause",
    description:
      "The chat you leave finishes the reply or tool that is running, then waits until you press Resume in it.",
  },
  {
    value: "stop",
    label: "Stop",
    description:
      "The chat you leave is stopped, and Resume carries on from there. Most ways to leave a chat that is working ask first.",
  },
  {
    value: "ask",
    label: "Ask each time",
    description:
      "When the chat you leave is working, you choose to keep it running, pause it, stop it or stay.",
  },
];

export function isSessionSwitch(value: unknown): value is SessionSwitch {
  return SESSION_SWITCH_OPTIONS.some((option) => option.value === value);
}

/** The value in effect; one that is not known counts as not set */
export function resolveSessionSwitch(
  ui: { sessionsOnSwitch?: unknown } | undefined,
): SessionSwitch {
  return isSessionSwitch(ui?.sessionsOnSwitch)
    ? ui.sessionsOnSwitch
    : SESSION_SWITCH_DEFAULT;
}
