import { createAsyncThunk } from "@reduxjs/toolkit";
import { selectSelectedChatModel } from "../slices/configSlice";
import { startReportTurn } from "../slices/sessionSlice";
import type { ThunkApiType } from "../store";
import { deliverBackgroundReports } from "./backgroundReports";
import { streamNormalInput } from "./streamNormalInput";
import { streamThunkWrapper } from "./streamThunkWrapper";

/**
 * The agent is idle and a background command ended: tell it now, which starts
 * a turn (the person pressed "Tell the agent", or the setting "wake the agent
 * when a background command ends" is on). Does nothing while a turn runs: the
 * report then goes with that turn's next request.
 */
export const tellAgentOfCommands = createAsyncThunk<
  boolean,
  void,
  ThunkApiType
>("chat/tellAgentOfCommands", async (_, { dispatch, getState, extra }) => {
  let started = false;
  await dispatch(
    streamThunkWrapper(async () => {
      if (getState().session.isStreaming) return;
      if (!selectSelectedChatModel(getState())) return;
      const added = await deliverBackgroundReports(
        getState,
        dispatch,
        extra.ideMessenger,
        { idle: true },
      );
      if (!added) return;
      dispatch(startReportTurn());
      started = true;
      await dispatch(streamNormalInput({}));
    }),
  );
  return started;
});
