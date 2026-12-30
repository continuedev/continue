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
  '[data-testid="editor-input-main"] [contenteditable="true"]';

/** The chat has rendered by then */
const FOCUS_DELAY_MS = 50;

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
      setTimeout(() => {
        const waiting = focus && document.querySelector<HTMLElement>(focus);
        if (waiting) focusWaiting(waiting);
        else document.querySelector<HTMLElement>(PROMPT_SELECTOR)?.focus();
      }, FOCUS_DELAY_MS);
      return true;
    },
    [dispatch, store, navigate],
  );
}
