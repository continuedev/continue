// Modified in the "Continue非公式日本語版" fork (© Schwarzemona) - see FORK_CHANGES.md
import { createAsyncThunk } from "@reduxjs/toolkit";
import type { ApplyState, ApplyToFilePayload } from "core";
import { EDIT_MODE_STREAM_ID } from "core/edit/constants";
import { releaseEditToolLock } from "../../util/clientTools/editToolQueue";
import {
  resolveStaticToolPolicy,
  selectApplyStateByToolCallId,
  selectToolCallById,
} from "../selectors/selectToolCalls";
import { updateEditStateApplyState } from "../slices/editState";
import {
  acceptToolCall,
  errorToolCall,
  updateApplyState,
  updateToolCallOutput,
} from "../slices/sessionSlice";
import type { ThunkApiType } from "../store";
import { findToolCallById } from "../util";
import { exitEdit } from "./edit";
import { streamResponseAfterToolCall } from "./streamResponseAfterToolCall";

export const handleApplyStateUpdate = createAsyncThunk<
  void,
  ApplyState,
  ThunkApiType
>("apply/handleStateUpdate", (applyState, { dispatch, getState, extra }) => {
  if (applyState.streamId === EDIT_MODE_STREAM_ID) {
    dispatch(updateEditStateApplyState(applyState));

    if (applyState.status === "closed") {
      void dispatch(exitEdit({}));
    }
  } else {
    // chat or agent
    dispatch(updateApplyState(applyState));

    // The apply lifecycle is over, so the serialized edit tool may release
    // its lock and the next queued edit tool call can read new contents
    if (applyState.toolCallId && applyState.status === "closed") {
      releaseEditToolLock(applyState.toolCallId);
    }

    // Handle apply status updates - use toolCallId from event payload
    if (applyState.toolCallId) {
      const toolCallState = findToolCallById(
        getState().session.history,
        applyState.toolCallId,
      );

      if (
        applyState.status === "done" &&
        toolCallState &&
        // キャンセル済みの呼び出しの差分は、ユーザーが手動で却下できるよう残す
        toolCallState.status !== "canceled" &&
        resolveStaticToolPolicy(getState().ui.toolSettings, toolCallState) ===
          "allowedWithoutPermission"
      ) {
        extra.ideMessenger.post("acceptDiff", {
          streamId: applyState.streamId,
          filepath: applyState.filepath,
        });
      }

      if (applyState.status === "closed") {
        if (toolCallState) {
          const accepted = toolCallState.status !== "canceled";

          if (accepted) {
            if (toolCallState.status !== "errored") {
              dispatch(
                acceptToolCall({
                  toolCallId: applyState.toolCallId,
                }),
              );

              // Report autoformatting without its diff: the previous version
              // embedded the whole formatter diff (file contents included) in
              // the tool output, which the LLM received and which pressured
              // the context window. Only a short notice is sent now.
              const autoFormatted = applyState.autoFormatted === true;
              dispatch(
                updateToolCallOutput({
                  toolCallId: applyState.toolCallId,
                  contextItems: [
                    autoFormatted
                      ? {
                          icon: "info",
                          name: "オートフォーマットが適用されました",
                          description: "エディタによるオートフォーマットの変更",
                          content:
                            "編集に成功しました（オートフォーマット適用済み）",
                          hidden: false,
                        }
                      : {
                          name: "編集成功",
                          content: `編集に成功しました`,
                          description: "",
                          hidden: true,
                        },
                  ],
                }),
              );
            } else {
              dispatch(
                updateToolCallOutput({
                  toolCallId: applyState.toolCallId,
                  contextItems: [
                    {
                      name: "編集失敗",
                      content: `${applyState.filepath}の編集に失敗しました`,
                      description: "",
                      hidden: true,
                    },
                  ],
                }),
              );
            }

            void dispatch(
              streamResponseAfterToolCall({
                toolCallId: applyState.toolCallId,
              }),
            );
          }
        }
      }
    }
  }
});

export const applyForEditTool = createAsyncThunk<
  void,
  ApplyToFilePayload & { toolCallId: string },
  ThunkApiType
>("apply/editTool", async (payload, { dispatch, getState, extra }) => {
  const { toolCallId, streamId } = payload;
  dispatch(
    updateApplyState({
      streamId,
      toolCallId,
      status: "not-started",
    }),
  );

  let didError = false;
  try {
    const response = await extra.ideMessenger.request("applyToFile", payload);
    if (response.status === "error") {
      didError = true;
    }
  } catch (_e) {
    didError = true;
  }
  if (didError) {
    const state = getState();

    const toolCallState = selectToolCallById(state, toolCallId);
    const applyState = selectApplyStateByToolCallId(state, toolCallId);
    if (
      toolCallState &&
      applyState &&
      applyState.status !== "closed" &&
      toolCallState.status === "calling"
    ) {
      dispatch(
        errorToolCall({
          toolCallId,
        }),
      );
      dispatch(
        updateToolCallOutput({
          toolCallId,
          contextItems: [
            {
              icon: "problems",
              name: "適用エラー",
              description: "変更の適用に失敗しました",
              content: `変更の適用に失敗しました`,
              hidden: false,
            },
          ],
        }),
      );
      void dispatch(
        handleApplyStateUpdate({
          status: "closed",
          streamId: applyState.streamId,
          toolCallId,
        }),
      );
    }
  }
});
