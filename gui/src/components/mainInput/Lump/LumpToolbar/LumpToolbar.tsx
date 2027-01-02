import { pinToShown } from "../../../../redux/thunks/sendSessionInput";
import { useEffect } from "react";
import { useAppDispatch, useAppSelector } from "../../../../redux/hooks";
import {
  selectFirstPendingToolCall,
  selectPendingToolCalls,
  selectToolCallsByStatus,
} from "../../../../redux/selectors/selectToolCalls";
import { callToolById } from "../../../../redux/thunks/callToolById";
import { askToStopResponse } from "../../../../redux/thunks/interruptConfirm";
import { stopResponseThunk } from "../../../../redux/thunks/paletteCommands";
import {
  isTerminalToolCall,
  useLiveBackgroundedTerminalIds,
} from "../../../../util/backgroundedTerminals";
import { BlockSettingsTopToolbar } from "./BlockSettingsTopToolbar";
import { EditOutcomeToolbar } from "./EditOutcomeToolbar";
import { EditToolbar } from "./EditToolbar";
import { IsApplyingToolbar } from "./IsApplyingToolbar";
import { PendingApplyStatesToolbar } from "./PendingApplyStatesToolbar";
import { PendingToolCallToolbar } from "./PendingToolCallToolbar";
import { StreamingToolbar } from "./StreamingToolbar";
import { TtsActiveToolbar } from "./TtsActiveToolbar";

// Keyboard shortcut detection utilities
const isExecuteToolCallShortcut = (event: KeyboardEvent) => {
  const metaKey = event.metaKey || event.ctrlKey;
  return metaKey && event.key === "Enter";
};

export type LumpToolbarKind =
  | "applying"
  | "edit-outcome"
  | "edit"
  | "tts"
  | "terminal"
  | "streaming"
  | "pending-tool-calls"
  | "pending-apply"
  | "idle";

/**
 * Which toolbar the row above the input shows. One place decides, in priority
 * order, so the row's neighbours (the session controls) can tell whether the
 * toolbar is a single line that sits beside them or a block that needs the
 * full width.
 */
export function useLumpToolbarKind(): LumpToolbarKind {
  const ttsActive = useAppSelector((state) => state.ui.ttsActive);
  // Not while a pause holds a retry: the paused notice stands for that
  const isBusy = useAppSelector((state) => {
    const { isStreaming, preparing, retryNotice } = state.session;
    return (
      (isStreaming || !!preparing || !!retryNotice?.local) &&
      state.session.run?.resumeAs !== "retry"
    );
  });
  const isInEdit = useAppSelector((state) => state.session.isInEdit);
  const pendingToolCalls = useAppSelector(selectPendingToolCalls);
  const editApplyStatus = useAppSelector(
    (state) => state.editModeState.applyState.status,
  );
  const applyStates = useAppSelector(
    (state) => state.session.codeBlockApplyStates.states,
  );
  const callingTerminalCount = useAppSelector(
    (state) =>
      selectToolCallsByStatus(state, "calling").filter(isTerminalToolCall)
        .length,
  );
  const liveBackgroundedIds = useLiveBackgroundedTerminalIds();
  const hasRunningTerminalCommand =
    callingTerminalCount > 0 || liveBackgroundedIds.length > 0;

  if (applyStates.some((state) => state.status === "streaming")) {
    return "applying";
  }
  if (isInEdit) return editApplyStatus === "done" ? "edit-outcome" : "edit";
  if (ttsActive) return "tts";
  if (hasRunningTerminalCommand) return "terminal";
  if (isBusy) return "streaming";
  if (pendingToolCalls.length > 0) return "pending-tool-calls";
  if (applyStates.some((state) => state.status === "done")) {
    return "pending-apply";
  }
  return "idle";
}

/** Kinds that are one line and can share the row with the session controls. */
export function isInlineToolbarKind(kind: LumpToolbarKind): boolean {
  return kind === "idle" || kind === "streaming" || kind === "terminal";
}

export function LumpToolbar() {
  const kind = useLumpToolbarKind();
  const dispatch = useAppDispatch();
  const firstPendingToolCall = useAppSelector(selectFirstPendingToolCall);
  const applyStates = useAppSelector(
    (state) => state.session.codeBlockApplyStates.states,
  );
  const pendingApplyStates = applyStates.filter(
    (state) => state.status === "done",
  );

  // Get ALL running terminal commands
  const runningToolCalls = useAppSelector((state) =>
    selectToolCallsByStatus(state, "calling"),
  );
  const runningTerminalCalls = runningToolCalls.filter(isTerminalToolCall);
  const liveBackgroundedIds = useLiveBackgroundedTerminalIds();
  const stoppableTerminalCount =
    runningTerminalCalls.length + liveBackgroundedIds.length;
  const hasRunningTerminalCommand = stoppableTerminalCount > 0;

  // The same Stop as the Command Palette's "Stop Response": running tools
  // are ended and the reply is cancelled. From the keyboard it asks first
  // (NI8), and so does a click while a tool runs, which can be left to
  // finish; a click with only a reply streaming stops at once.
  const handleStopAction = (fromKeyboard: boolean) => {
    // The session on screen at the click, also when the question is answered
    // after a switch
    void dispatch(
      pinToShown(
        fromKeyboard ||
          runningToolCalls.length > 0 ||
          liveBackgroundedIds.length > 0
          ? askToStopResponse()
          : stopResponseThunk(),
      ),
    );
  };

  useEffect(() => {
    if (!firstPendingToolCall && !hasRunningTerminalCommand) {
      return;
    }

    const handleToolCallKeyboardShortcuts = (event: KeyboardEvent) => {
      if (isExecuteToolCallShortcut(event) && firstPendingToolCall) {
        event.preventDefault();
        event.stopPropagation();

        void dispatch(
          pinToShown(
            callToolById({ toolCallId: firstPendingToolCall.toolCallId }),
          ),
        );
      }
    };

    document.addEventListener("keydown", handleToolCallKeyboardShortcuts);
    return () => {
      document.removeEventListener("keydown", handleToolCallKeyboardShortcuts);
    };
  }, [firstPendingToolCall, hasRunningTerminalCommand, runningTerminalCalls]);

  switch (kind) {
    case "applying":
      return <IsApplyingToolbar />;
    case "edit-outcome":
      return <EditOutcomeToolbar />;
    case "edit":
      return <EditToolbar />;
    case "tts":
      return <TtsActiveToolbar />;
    case "terminal": {
      const count = stoppableTerminalCount;
      const stopText = `Stop Terminal${count > 1 ? ` (${count})` : ""}`;
      return (
        <StreamingToolbar onStop={handleStopAction} displayText={stopText} />
      );
    }
    case "streaming":
      return <StreamingToolbar onStop={handleStopAction} />;
    case "pending-tool-calls":
      return <PendingToolCallToolbar />;
    case "pending-apply":
      return (
        <PendingApplyStatesToolbar pendingApplyStates={pendingApplyStates} />
      );
    default:
      return <BlockSettingsTopToolbar />;
  }
}
