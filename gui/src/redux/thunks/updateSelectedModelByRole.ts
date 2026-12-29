import { ModelRole } from "@continuedev/config-yaml";
import { createAsyncThunk } from "@reduxjs/toolkit";
import { ProfileDescription } from "core/config/ProfileLifecycleManager";
import { updateConfig } from "../slices/configSlice";
import { ThunkApiType } from "../store";

export type UpdateSelectedModelArgs = {
  role: ModelRole;
  /** null: no model for this role. */
  modelTitle: string | null;
  selectedProfile: ProfileDescription | null;
};

export const updateSelectedModelByRole = createAsyncThunk<
  void,
  UpdateSelectedModelArgs,
  ThunkApiType
>(
  "config/updateSelectedModel",
  async (
    { role, modelTitle, selectedProfile },
    { dispatch, extra, getState },
  ) => {
    if (!selectedProfile) {
      return;
    }

    const state = getState();

    const {
      config: { config },
    } = state;

    const model =
      modelTitle === null
        ? null
        : state.config.config.modelsByRole[role]?.find(
            (m) => m.title === modelTitle,
          );

    if (model === undefined) {
      console.error(
        `Model with title "${modelTitle}" not found for role "${role}"`,
      );
      return;
    }

    dispatch(
      updateConfig({
        ...config,
        selectedModelByRole: {
          ...config.selectedModelByRole,
          [role]: model,
        },
      }),
    );

    extra.ideMessenger.post("config/updateSelectedModel", {
      role,
      profileId: selectedProfile.id,
      title: modelTitle,
    });
  },
);
