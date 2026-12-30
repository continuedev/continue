/** A key pressed this soon after something took the keyboard does not answer it */
export const KEY_ARM_MS = 300;

/**
 * Puts the keyboard on what a session waits for. The key that opened the session
 * may still be down, or be pressed again: it must not answer something the person
 * has not seen, such as Accept on a command. So Enter, and Space on a button, do
 * nothing there while the key repeats and for the first moment.
 */
export function focusWaiting(target: HTMLElement): void {
  target.focus();
  const openedAt = Date.now();
  let ignored = false;
  const onKeyDown = (event: KeyboardEvent) => {
    // An element that is taken off the page tells nobody that it lost focus
    if (document.activeElement !== target) {
      release();
      return;
    }
    const presses =
      event.key === "Enter" ||
      (event.key === " " && target instanceof HTMLButtonElement);
    if (!presses) return;
    if (event.repeat || Date.now() - openedAt < KEY_ARM_MS) {
      ignored = true;
      event.preventDefault();
      event.stopImmediatePropagation();
    } else {
      release();
    }
  };
  // Space presses a button when it comes up
  const onKeyUp = (event: KeyboardEvent) => {
    if (ignored) event.preventDefault();
    ignored = false;
  };
  const release = () => {
    document.removeEventListener("keydown", onKeyDown, true);
    document.removeEventListener("keyup", onKeyUp, true);
    target.removeEventListener("blur", release);
  };
  document.addEventListener("keydown", onKeyDown, true);
  document.addEventListener("keyup", onKeyUp, true);
  target.addEventListener("blur", release);
}
