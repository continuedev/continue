import { useContext, useEffect } from "react";
import { useStore } from "react-redux";
import { useNavigate } from "react-router-dom";
import { announce } from "../components/a11y/announcer";
import { useModelConfigDialog } from "../components/ModelConfig/useModelConfigDialog";
import { IdeMessengerContext } from "../context/IdeMessenger";
import { useAppDispatch } from "../redux/hooks";
import { selectAgentsSnapshot } from "../redux/selectors/selectAgents";
import { selectSelectedChatModel } from "../redux/slices/configSlice";
import { setAgentsPanelFocusRequested } from "../redux/slices/uiSlice";
import type { RootState } from "../redux/store";
import {
  resumeResponseThunk,
  startLoopFromPaletteThunk,
  stopLoopFromPaletteThunk,
} from "../redux/thunks/paletteCommands";
import {
  askToStopResponse,
  selectCanStop,
} from "../redux/thunks/interruptConfirm";
import { pinToShown } from "../redux/thunks/sendSessionInput";
import { isJetBrains } from "../util";
import {
  beginCopy,
  findMessageToCopy,
  finishCopy,
  messageAsMarkdown,
  messageKeyForCommand,
  messageKeyFromFocus,
  writeClipboardText,
} from "../util/copyAsMarkdown";
import { ROUTES } from "../util/navigation";
import { useWebviewListener } from "./useWebviewListener";

/**
 * The Command Palette's chat actions (NI13), sent by the extension. Each runs
 * what its button runs and answers whether it applied, so the extension can
 * say "nothing to stop" instead of doing nothing. The page commands
 * (Permissions, the audit inbox, Stats) go through `navigateTo`.
 *
 * Each command acts on the session on screen when it arrives, and keeps to
 * it (`pinToShown`): a Stop whose question is still open, or a resumed turn,
 * does not move to another session if the person switches meanwhile.
 */
export function usePaletteCommandListeners() {
  const dispatch = useAppDispatch();
  const store = useStore<RootState>();
  const navigate = useNavigate();
  const openModelConfig = useModelConfigDialog();
  const ideMessenger = useContext(IdeMessengerContext);

  const copyByKey = async (key: string | undefined): Promise<boolean> => {
    if (!key) return false;
    const item = findMessageToCopy(store.getState().session.history, key);
    if (!item) return false;
    const markdown = messageAsMarkdown(item, {
      title: store.getState().session.title,
      date: new Date(),
    });
    if (!markdown.includes("\n## ")) return false;
    if (beginCopy() === "recent") return true;
    let wrote = false;
    try {
      wrote = await writeClipboardText(markdown, {
        jetBrains: isJetBrains(),
        post: (text) => ideMessenger.post("copyText", { text }),
      });
      announce(
        wrote
          ? "Copied as Markdown"
          : "Could not copy. The clipboard is blocked.",
      );
      return wrote;
    } finally {
      finishCopy(wrote);
    }
  };

  useWebviewListener(
    "copyMessageAsMarkdown",
    async () => copyByKey(messageKeyForCommand()),
    [store, ideMessenger],
  );

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.repeat || event.shiftKey || !event.altKey) return;
      if (!(event.ctrlKey || event.metaKey)) return;
      if (event.key.toLowerCase() !== "c") return;
      const key = messageKeyFromFocus();
      if (!key) return;
      event.preventDefault();
      void copyByKey(key);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [store, ideMessenger]);

  // A command can be bound to one key, so it asks first, as Esc does (NI8).
  // The answer is whether there was anything to stop, at once: the question
  // in the panel does the rest.
  useWebviewListener(
    "stopResponse",
    async () => {
      if (!selectCanStop(store.getState())) return false;
      void dispatch(pinToShown(askToStopResponse()));
      return true;
    },
    [dispatch, store],
  );

  useWebviewListener(
    "resumeResponse",
    async () => {
      const resumed = await dispatch(
        pinToShown(resumeResponseThunk()),
      ).unwrap();
      if (resumed) void navigate(ROUTES.HOME);
      return resumed;
    },
    [dispatch, navigate],
  );

  useWebviewListener(
    "startLoop",
    async () => {
      void navigate(ROUTES.HOME);
      return dispatch(pinToShown(startLoopFromPaletteThunk())).unwrap();
    },
    [dispatch, navigate],
  );

  useWebviewListener(
    "stopLoop",
    async () => dispatch(pinToShown(stopLoopFromPaletteThunk())).unwrap(),
    [dispatch],
  );

  // The agents panel is on the chat page, above the input
  useWebviewListener(
    "showAgents",
    async () => {
      if (selectAgentsSnapshot(store.getState()).nodes.length === 0) {
        return false;
      }
      void navigate(ROUTES.HOME);
      dispatch(setAgentsPanelFocusRequested(true));
      return true;
    },
    [dispatch, navigate, store],
  );

  // The selected chat model's settings open at Connection, where Test
  // connection is (the gear beside the model in the model picker)
  useWebviewListener(
    "testConnection",
    async () => {
      const model = selectSelectedChatModel(store.getState());
      if (!model) return false;
      openModelConfig(model);
      return true;
    },
    [openModelConfig, store],
  );
}

/** Mounts the listeners; inside AuthProvider, which the model dialog needs. */
export function PaletteCommandListeners() {
  usePaletteCommandListeners();
  return null;
}
