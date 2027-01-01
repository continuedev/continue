import { useCallback } from "react";
import { useStore } from "react-redux";
import { useNavigate } from "react-router-dom";
import { focusWaiting } from "../components/a11y/focusWaiting";
import { useAppDispatch } from "../redux/hooks";
import { switchTo } from "../redux/sessions/switch";
import type { RootState } from "../redux/store";
import { exitEdit } from "../redux/thunks/edit";
import { ROUTES } from "../util/navigation";

/** The chat's input */
export const PROMPT_SELECTOR =
  '[data-testid="editor-input-main"][contenteditable="true"]';

/** How often to look whether the chat has rendered */
const FOCUS_DELAY_MS = 50;
/** A slow computer can need this long; after it the input gets the keyboard */
export const FOCUS_WAIT_MS = 1000;

/** The chat's input has the keyboard and nothing is written in it */
function onEmptyInput(): boolean {
  const now = document.activeElement;
  return !!now?.matches(PROMPT_SELECTOR) && !now.textContent?.trim();
}

/**
 * Puts the keyboard on `target` and keeps it there while the page settles. The
 * input's editor asks for the keyboard one frame after it renders, which on a
 * slow computer is after this. A key or a click by the person ends it.
 */
function holdFocus(target: HTMLElement, shown: () => boolean) {
  focusWaiting(target);
  const until = Date.now() + FOCUS_WAIT_MS;
  let acted = false;
  const act = (event: Event) => {
    // A key still held down from before is not a new choice
    if (!(event instanceof KeyboardEvent && event.repeat)) acted = true;
  };
  document.addEventListener("keydown", act, true);
  document.addEventListener("pointerdown", act, true);
  const look = () => {
    if (acted || !shown() || !target.isConnected || Date.now() >= until) {
      document.removeEventListener("keydown", act, true);
      document.removeEventListener("pointerdown", act, true);
      return;
    }
    if (onEmptyInput()) focusWaiting(target);
    setTimeout(look, FOCUS_DELAY_MS);
  };
  setTimeout(look, FOCUS_DELAY_MS);
}

/**
 * Puts the keyboard on `focus` once it is on the page, or on the input when it
 * is not asked for or does not come. Does nothing once `shown` is false or the
 * person has put the keyboard somewhere else.
 */
export function focusInChat(focus: string | undefined, shown: () => boolean) {
  const start = Date.now();
  const before = document.activeElement;
  const look = () => {
    const now = document.activeElement;
    // A chat that opens takes the keyboard to its empty input, or an approval that appears takes it, without the person doing anything
    const byItself =
      !now ||
      now === document.body ||
      onEmptyInput() ||
      (!!focus && now.matches(focus));
    const moved = now !== before && !byItself;
    if (!shown() || (moved && Date.now() - start > FOCUS_DELAY_MS * 1.5))
      return;
    const waiting = focus && document.querySelector<HTMLElement>(focus);
    if (waiting) holdFocus(waiting, shown);
    else if (focus && Date.now() - start < FOCUS_WAIT_MS)
      setTimeout(look, FOCUS_DELAY_MS);
    else document.querySelector<HTMLElement>(PROMPT_SELECTOR)?.focus();
  };
  setTimeout(look, FOCUS_DELAY_MS);
}

/**
 * Brings a session to the screen from anywhere: the chat page, with that
 * session in it and the keyboard on `focus` (or the input). The one on screen is
 * left as any switch leaves it. Resolves whether the session is shown: the
 * person can choose to stay.
 */
export function useShowSession() {
  const dispatch = useAppDispatch();
  const store = useStore<RootState>();
  const navigate = useNavigate();
  return useCallback(
    async (sessionId: string, focus?: string): Promise<boolean> => {
      const shown = () => store.getState().session.id === sessionId;
      if (!shown()) {
        await dispatch(
          switchTo({
            to: sessionId,
            action: "openSession",
            beforeSwitch: async () => {
              await dispatch(exitEdit({}));
            },
          }),
        );
        if (!shown()) return false;
      }
      void navigate(ROUTES.HOME);
      focusInChat(focus, shown);
      return true;
    },
    [dispatch, store, navigate],
  );
}
