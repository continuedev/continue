/**
 * A session's own chat model (plans/design/session-runtime.md, 3.3).
 *
 * `SessionState.modelTitle` is the title of the model a session was pinned
 * to. A session with no pin uses the window's selection
 * (`config.selectedModelByRole.chat`), exactly as before. The pin is set only
 * by `chooseChatModel` (thunks/chooseChatModel.ts), and only when it matters:
 * while another session is alive in the window, or when this one is already
 * pinned. A person with one session never gets a pin, so changes made to the
 * window's selection (the settings page, a mode's model, onboarding) keep
 * reaching their only session.
 *
 * The pin is saved with the session through `Session.chatModelTitle`, which
 * `sessionToSave` already fills from the model in force, and is restored on
 * load by `selectChatModelForProfile`.
 *
 * This module is imported by `configSlice.ts` (which owns the selector), so
 * it takes only the session slice and the types of the rest.
 */
import { createAction, type Action } from "@reduxjs/toolkit";
import type { BrowserSerializedContinueConfig } from "core";
import { registerRuntimeCase } from "./runtime";

/** Pins the session the action reaches to `title`; `undefined` removes the pin. */
export const pinChatModel = createAction<{ title: string | undefined }>(
  "session/pinChatModel",
);

registerRuntimeCase(pinChatModel, (state, action) => {
  state.modelTitle = action.payload.title;
});

// `newSession` replaces the conversation in the same slot (a new chat, a
// loaded one, a compacted one): the pin belonged to the one that left. A
// loaded session's own model is restored afterwards from its saved
// `chatModelTitle`. The creator is not imported: `sessionSlice` reaches this
// module through `configSlice`, and importing it back would be a cycle (the
// test checks the type string against `newSession.type`).
export const NEW_SESSION_TYPE = "session/newSession";
registerRuntimeCase(
  {
    type: NEW_SESSION_TYPE,
    match: (action: unknown): action is Action =>
      (action as Action | undefined)?.type === NEW_SESSION_TYPE,
  },
  (state) => {
    state.modelTitle = undefined;
  },
);

type ChatModel = NonNullable<
  BrowserSerializedContinueConfig["selectedModelByRole"]["chat"]
>;

/**
 * The chat model a session uses: its pinned one when that is still among the
 * configured chat models, else the window's selection. A pin whose model was
 * removed from the config does not fail the request: the window's model
 * answers, and the picker shows it.
 */
export function chatModelFor(
  config: BrowserSerializedContinueConfig,
  pinnedTitle: string | undefined,
): ChatModel | null {
  if (pinnedTitle) {
    const pinned = config.modelsByRole?.chat?.find(
      (m) => m.title === pinnedTitle,
    );
    if (pinned) return pinned;
  }
  return config.selectedModelByRole.chat;
}

/** True when the pin names a model the config no longer lists. */
export function isPinMissing(
  config: BrowserSerializedContinueConfig,
  pinnedTitle: string | undefined,
): boolean {
  return (
    !!pinnedTitle &&
    !config.modelsByRole?.chat?.some((m) => m.title === pinnedTitle)
  );
}

/**
 * Whether choosing a chat model should pin the session (true) or change the
 * window's selection (false, today's behaviour). Pins when the session
 * already has one, or when another session is alive: changing the window's
 * selection would then change that session's next request.
 */
export function shouldPinChatModel(state: {
  session: { modelTitle?: string };
  runtimes: { parked: Record<string, unknown> };
}): boolean {
  return (
    state.session.modelTitle !== undefined ||
    Object.keys(state.runtimes.parked).length > 0
  );
}
