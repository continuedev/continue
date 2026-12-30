import { createAsyncThunk } from "@reduxjs/toolkit";
import { pinChatModel, shouldPinChatModel } from "../sessions/modelPin";
import { ThunkApiType } from "../store";
import {
  updateSelectedModelByRole,
  type UpdateSelectedModelArgs,
} from "./updateSelectedModelByRole";

/**
 * Chooses the chat model for the session this runs for. With one session
 * that is today's behaviour: the window's selection changes (and is told to
 * core). Once another session is alive, or this one is already pinned, the
 * choice is this session's own pin and the window's selection, which the
 * other sessions follow, is left alone (see `sessions/modelPin.ts`).
 */
export const chooseChatModel = createAsyncThunk<
  void,
  {
    modelTitle: string;
    selectedProfile: UpdateSelectedModelArgs["selectedProfile"];
  },
  ThunkApiType
>(
  "config/chooseChatModel",
  async ({ modelTitle, selectedProfile }, { dispatch, getState }) => {
    const state = getState();
    if (!shouldPinChatModel(state)) {
      await dispatch(
        updateSelectedModelByRole({
          role: "chat",
          modelTitle,
          selectedProfile,
        }),
      );
      return;
    }
    if (
      !state.config.config.modelsByRole.chat.some((m) => m.title === modelTitle)
    ) {
      console.error(
        `Model with title "${modelTitle}" not found for role "chat"`,
      );
      return;
    }
    dispatch(pinChatModel({ title: modelTitle }));
  },
);
